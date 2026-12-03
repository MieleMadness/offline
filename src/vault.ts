import type { ImportedArchive } from "./social-model";
import { deleteOwnerHistory, openVaultDatabase, VAULT_DATABASE, VAULT_STORES } from "./vault-db";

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

export async function unseal(owner: string, snapshot: Snapshot, key: CryptoKey): Promise<ImportedArchive> {
  const bytes = new Uint8Array(await crypto.subtle.decrypt(parameters(owner, snapshot.iv, snapshot.epoch), key, snapshot.ciphertext));
  try { return JSON.parse(new TextDecoder().decode(bytes)); }
  finally { bytes.fill(0); }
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

export async function saveSnapshot(owner: string, next: Snapshot, previousRevision: string | null, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  const db = await openDatabase();
  try {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(VAULT_STORES, "readwrite");
      const abort = () => { try { tx.abort(); } catch { /* A committed transaction cannot be undone. */ } };
      const clean = () => signal?.removeEventListener("abort", abort);
      tx.oncomplete = () => { clean(); resolve(); };
      tx.onabort = () => { clean(); reject(signal?.reason ?? tx.error ?? new Error("The saved preview changed. Reopen this profile and try again.")); };
      signal?.addEventListener("abort", abort, {once: true});
      if (signal?.aborted) { abort(); return; }
      const store = tx.objectStore(STORE);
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
        store.put(next, owner);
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
      const transaction = db.transaction(VAULT_STORES, "readwrite");
      const store = transaction.objectStore(STORE);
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
