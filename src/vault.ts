import type { ImportedArchive } from "./social-model";
import { MAX_CIPHER_BYTES, MAX_STREAM_BYTES, MAX_HISTORY_BACKUP_PAGES } from "./storage-limits";
import { protectRestore, deleteOwnerHistory, keepListedReceipt, HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, VAULT_DATABASE, writeVault } from "./vault-db";

// Preserve the legacy AAD namespace; new envelopes also authenticate their epoch.
const DATABASE = VAULT_DATABASE;
const STORE = "snapshots";
const encoder = new TextEncoder();

export interface Snapshot {
  // New envelopes authenticate this archive generation. Legacy snapshots omit it.
  epoch?: string;
  credential?: "passphrase" | "pin";
  revision: string;
  salt: Uint8Array;
  iv: Uint8Array;
  ciphertext: ArrayBuffer;
}

export async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 600_000, hash: "SHA-256" },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

function parameters(owner: string, iv: Uint8Array, epoch?: string) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(DATABASE + "/" + owner +
    (epoch === undefined ? "" : "/epoch/" + epoch)) };
}

export async function seal(owner: string, archive: ImportedArchive, key: CryptoKey, salt: Uint8Array,
  epoch: string = crypto.randomUUID()): Promise<Snapshot> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = encoder.encode(JSON.stringify(archive));
  try {
    const ciphertext = await crypto.subtle.encrypt(parameters(owner, iv, epoch), key, bytes);
    return { epoch, revision: crypto.randomUUID(), salt, iv, ciphertext };
  } finally { bytes.fill(0); }
}

/** Release private scratch buffers promptly on WebView2 versions that support
 * transfer. Never transfer a caller's snapshot or a buffer needed for retry. */
export function releaseScratch(buffer: ArrayBuffer) {
  if (buffer.byteLength >= 128 * 1024) {
    (buffer as ArrayBuffer & {transfer?: (size: number) => ArrayBuffer}).transfer?.(0);
  }
}

export async function unseal(owner: string, snapshot: Snapshot, key: CryptoKey): Promise<ImportedArchive> {
  const bytes = new Uint8Array(await crypto.subtle.decrypt(parameters(owner, snapshot.iv, snapshot.epoch), key, snapshot.ciphertext));
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  finally { bytes.fill(0); releaseScratch(bytes.buffer); }
}

const openDatabase = openVaultDatabase;

export async function loadSnapshot(owner: string): Promise<Snapshot | null> {
  const db = await openDatabase();
  try {
    return await new Promise<Snapshot | null>((resolve, reject) => {
      const request = db.transaction(STORE).objectStore(STORE).get(owner);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

export async function saveSnapshot(owner: string, next: Snapshot, previousRevision: string | null,
  signal?: AbortSignal, options?: { indexWrite: true }): Promise<void> {
  signal?.throwIfAborted();
  const db = await openDatabase();
  try {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const tx = writeVault(db);
      let limitError: Error | undefined;
      const abort = () => { try { tx.abort(); } catch { /* A committed transaction cannot be undone. */ } };
      const clean = () => signal?.removeEventListener("abort", abort);
      tx.oncomplete = () => { clean(); resolve(); };
      tx.onabort = () => { clean(); reject(signal?.reason ?? limitError ?? tx.error ?? new Error("The saved preview changed. Reopen this profile and try again.")); };
      signal?.addEventListener("abort", abort, {once: true});
      if (signal?.aborted) { abort(); return; }
      const store = tx.objectStore(STORE);
      protectRestore(tx, owner);
      // The repair row commits or rolls back with the snapshot itself.
      const put = () => { store.put(next, owner); keepListedReceipt(tx, owner); };
      const existing = store.get(owner);
      existing.onsuccess = () => {
        if (signal?.aborted) return;
        if ((existing.result?.revision ?? null) !== previousRevision) { tx.abort(); return; }
        if (existing.result?.epoch && existing.result.epoch === next.epoch &&
          (existing.result.salt.length !== next.salt.length ||
          next.salt.some((value, index) => value !== existing.result.salt[index]))) {
          tx.abort(); return; // Credential changes must atomically rewrap the history key.
        }
        if (!existing.result || existing.result.epoch !== next.epoch) deleteOwnerHistory(tx, owner);
        const grows = existing.result?.epoch === next.epoch && existing.result &&
          next.ciphertext.byteLength > existing.result.ciphertext.byteLength;
        if (!options?.indexWrite && !grows) { put(); return; }
        // Hold the same transaction across the size check and revision write.
        // Another window cannot append a history page between them.
        const tooLarge = () => {
          limitError = new Error(options?.indexWrite
            ? "Saving this index would exceed the backup limit. Keep your current preview and use keyword search."
            : "This change would exceed the backup limit. Your saved workspace is unchanged.");
          tx.abort();
        };
        let bytes = next.ciphertext.byteLength;
        if (bytes > MAX_CIPHER_BYTES) { tooLarge(); return; }
        const head = tx.objectStore(HISTORY_HEADS).get(owner);
        head.onsuccess = () => {
          if (head.result === undefined) { put(); return; }
          const manifest = head.result.box?.ciphertext;
          if (!(manifest instanceof ArrayBuffer)) { tx.abort(); return; }
          bytes += manifest.byteLength;
          if (bytes > MAX_STREAM_BYTES) { tooLarge(); return; }
          let count = 0;
          const pages = tx.objectStore(HISTORY_PAGES).index("owner").openCursor(owner);
          pages.onsuccess = () => {
            const page = pages.result;
            if (!page) { put(); return; }
            const payload = page.value.box?.ciphertext;
            if (!(payload instanceof ArrayBuffer)) { tx.abort(); return; }
            bytes += payload.byteLength;
            if (++count > MAX_HISTORY_BACKUP_PAGES || bytes > MAX_STREAM_BYTES) { tooLarge(); return; }
            page.continue();
          };
        };
      };
    });
  } finally { db.close(); }
}


/** Delete exactly the expected encrypted preview revision. Never touch another owner.
 * The caller clears the profile catalog only after this transaction commits.
 */
export async function deleteSnapshot(owner: string, expectedRevision: string | null): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = writeVault(db);
      const store = transaction.objectStore(STORE);
      protectRestore(transaction, owner);
      const current = store.get(owner);
      current.onsuccess = () => {
        if ((current.result?.revision ?? null) !== expectedRevision) {
          transaction.abort();
          return;
        }
        store.delete(owner);
        deleteOwnerHistory(transaction, owner);
      };
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(
        transaction.error ?? new Error("Saved preview changed. Reopen family management before deleting."),
      );
      transaction.onerror = () => reject(transaction.error ?? new Error("Cannot delete this saved preview."));
    });
  } finally {
    db.close();
  }
}
