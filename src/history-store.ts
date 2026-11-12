import { seal, unseal, type Snapshot } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_STORES } from "./vault-db";

export const MAX_HISTORY_PAGE_RECORDS = 500;
export const MAX_HISTORY_PAGE_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const conflict = () => new Error("The workspace or import checkpoint changed. Reopen it before continuing.");

/** Storage representation only. Import adapters must validate canonical records. */
export interface HistoryRecord {
  kind: "post" | "message" | "data";
  id: string;
  value: Record<string, unknown>;
}
export interface HistoryCheckpoint { runId: string; revision: string }
export interface HistoryManifest {
  version: 1;
  sourceSha256: string;
  pages: number;
  records: number;
  nextCursor: string | null;
  completed: boolean;
}
interface Box { iv: Uint8Array; ciphertext: ArrayBuffer }
interface Head extends HistoryCheckpoint { owner: string; epoch: string; box: Box }
interface Page { owner: string; epoch: string; runId: string; index: number; box: Box }

function cancelled(signal?: AbortSignal) { signal?.throwIfAborted(); }
function sameCheckpoint(head: Head | undefined, expected: HistoryCheckpoint | null) {
  return expected === null ? !head : head?.runId === expected.runId && head.revision === expected.revision;
}
function validRecords(records: unknown): records is HistoryRecord[] {
  return Array.isArray(records) && records.length <= MAX_HISTORY_PAGE_RECORDS && records.every(record =>
    record && ["post", "message", "data"].includes(record.kind) &&
    typeof record.id === "string" && record.id.length > 0 && record.id.length <= 4096 &&
    record.value && typeof record.value === "object" && !Array.isArray(record.value));
}
function validCursor(cursor: unknown): cursor is string | null {
  return cursor === null || typeof cursor === "string" && cursor.length > 0 && cursor.length <= 8192 &&
    encoder.encode(JSON.stringify(cursor)).byteLength <= 8192;
}
async function pageKey(hex: string) {
  const bytes = Uint8Array.from(hex.match(/../g)!, value => parseInt(value, 16));
  try { return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]); }
  finally { bytes.fill(0); }
}

/** A handle is created only after the supplied key authenticates the snapshot.
 * The caller must abort its signal on lock/unmount, and independently verify the
 * source digest before parsing. This module does not authenticate a selected ZIP.
 */
export class HistoryStore {
  private constructor(private owner: string, private snapshot: Snapshot,
    private key: CryptoKey, private signal?: AbortSignal) {}

  static async open(owner: string, snapshot: Snapshot, key: CryptoKey, signal?: AbortSignal) {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(owner) || !snapshot.epoch || !uuid.test(snapshot.epoch)) {
      throw new Error("Save a new encrypted workspace before starting paginated history.");
    }
    cancelled(signal);
    await unseal(owner, snapshot, key);
    cancelled(signal);
    const store = new HistoryStore(owner, snapshot, key, signal);
    await store.readHead(); // Fail closed if this snapshot is already stale.
    return store;
  }

  private aad(runId: string, item: string) {
    return encoder.encode(JSON.stringify(["offline.history.v1", this.owner, this.snapshot.epoch, runId, item]));
  }

  private async encrypt(runId: string, item: string, bytes: Uint8Array, key = this.key): Promise<Box> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    try {
      const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv,
        additionalData: this.aad(runId, item) }, key, bytes);
      return { iv, ciphertext };
    } finally { bytes.fill(0); }
  }

  private async decrypt(runId: string, item: string, box: Box, maxBytes: number, key = this.key): Promise<unknown> {
    cancelled(this.signal);
    if (!(box?.iv instanceof Uint8Array) || box.iv.length !== 12 ||
      !(box.ciphertext instanceof ArrayBuffer) || box.ciphertext.byteLength > maxBytes + 16) {
      throw new Error("The encrypted history page is malformed.");
    }
    const bytes = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: box.iv,
      additionalData: this.aad(runId, item) }, key, box.ciphertext));
    try { cancelled(this.signal); return JSON.parse(new TextDecoder().decode(bytes)); }
    finally { bytes.fill(0); }
  }

  private async transaction<T>(mode: IDBTransactionMode, action: (
    tx: IDBTransaction, done: (result: T) => void, fail: (error: Error) => void,
  ) => void): Promise<T> {
    cancelled(this.signal);
    const db = await openVaultDatabase();
    try {
      cancelled(this.signal);
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(VAULT_STORES, mode);
        let result: T;
        let failure: Error | undefined;
        const abort = () => { try { tx.abort(); } catch { /* Already completed. */ } };
        const clean = () => this.signal?.removeEventListener("abort", abort);
        tx.oncomplete = () => { clean(); resolve(result); };
        tx.onabort = () => { clean(); reject(failure ?? this.signal?.reason ?? tx.error ?? conflict()); };
        this.signal?.addEventListener("abort", abort, { once: true });
        const fail = (error: Error) => { failure = error; abort(); };
        const vault = tx.objectStore(SNAPSHOTS).get(this.owner);
        vault.onsuccess = () => {
          if (vault.result?.epoch !== this.snapshot.epoch || vault.result?.revision !== this.snapshot.revision) {
            fail(conflict()); return;
          }
          try { action(tx, value => { result = value; }, fail); }
          catch (error) { fail(error instanceof Error ? error : conflict()); }
        };
      });
    } finally { db.close(); }
  }

  private async readHead(): Promise<{ head?: Head; manifest?: HistoryManifest; keyHex?: string }> {
    const head = await this.transaction<Head | undefined>("readonly", (tx, done) => {
      const request = tx.objectStore(HISTORY_HEADS).get(this.owner);
      request.onsuccess = () => done(request.result);
    });
    if (!head) return {};
    if (head.owner !== this.owner || head.epoch !== this.snapshot.epoch ||
      !uuid.test(head.runId) || !uuid.test(head.revision)) throw conflict();
    const value = await this.decrypt(head.runId, "manifest", head.box, 16 * 1024) as HistoryManifest & { keyHex: string };
    if (value?.version !== 1 || !/^[0-9a-f]{64}$/.test(value.sourceSha256) ||
      !Number.isSafeInteger(value.pages) || value.pages < 1 ||
      !Number.isSafeInteger(value.records) || value.records < 0 ||
      !validCursor(value.nextCursor) ||
      value.completed !== (value.nextCursor === null) || !/^[0-9a-f]{64}$/.test(value.keyHex)) {
      throw new Error("The history checkpoint is malformed.");
    }
    // Never expose the wrapped data key through the public checkpoint API.
    return { head, keyHex: value.keyHex, manifest: {version: 1, sourceSha256: value.sourceSha256,
      pages: value.pages, records: value.records, nextCursor: value.nextCursor, completed: value.completed} };
  }

  async checkpoint(): Promise<{ checkpoint: HistoryCheckpoint; manifest: HistoryManifest } | null> {
    const { head, manifest } = await this.readHead();
    return head && manifest ? { checkpoint: { runId: head.runId, revision: head.revision }, manifest } : null;
  }

  /** Encrypt one bounded page, then atomically commit it with its next cursor.
   * A retry using an old checkpoint fails instead of duplicating the page.
   */
  async append(sourceSha256: string, expected: HistoryCheckpoint | null,
    records: HistoryRecord[], nextCursor: string | null) {
    cancelled(this.signal);
    if (!/^[0-9a-f]{64}$/.test(sourceSha256) || !validRecords(records) ||
      !validCursor(nextCursor)) {
      throw new Error("The history page or source digest is invalid.");
    }
    const bytes = encoder.encode(JSON.stringify(records));
    if (bytes.byteLength > MAX_HISTORY_PAGE_BYTES) { bytes.fill(0); throw new Error("History pages must stay under 1 MiB."); }
    try {
      if (!validRecords(JSON.parse(new TextDecoder().decode(bytes)))) {
        throw new Error("History records must retain their shape when serialized.");
      }
      const { head, manifest, keyHex: existingKey } = await this.readHead();
      if (!sameCheckpoint(head, expected) || manifest && (manifest.sourceSha256 !== sourceSha256 ||
        manifest.completed || manifest.nextCursor === nextCursor)) throw conflict();
      const runId = head?.runId ?? crypto.randomUUID();
      const randomKey = existingKey ? null : crypto.getRandomValues(new Uint8Array(32));
      const keyHex = existingKey ?? Array.from(randomKey!, value => value.toString(16).padStart(2, "0")).join("");
      randomKey?.fill(0);
      const dataKey = await pageKey(keyHex);
      const index = manifest?.pages ?? 0;
      const next: HistoryManifest = { version: 1, sourceSha256, pages: index + 1,
        records: (manifest?.records ?? 0) + records.length, nextCursor, completed: nextCursor === null };
      if (!Number.isSafeInteger(next.records) || !Number.isSafeInteger(next.pages)) throw new Error("History counters exceeded their supported range.");
      const page: Page = { owner: this.owner, epoch: this.snapshot.epoch!, runId, index,
        box: await this.encrypt(runId, "page/" + index, bytes, dataKey) };
      const updated: Head = { owner: this.owner, epoch: this.snapshot.epoch!, runId,
        revision: crypto.randomUUID(), box: await this.encrypt(runId, "manifest", encoder.encode(JSON.stringify({...next, keyHex}))) };
      await this.transaction<void>("readwrite", (tx, done, fail) => {
        const request = tx.objectStore(HISTORY_HEADS).get(this.owner);
        request.onsuccess = () => {
          try {
            if (!sameCheckpoint(request.result, expected)) { fail(conflict()); return; }
            tx.objectStore(HISTORY_PAGES).add(page, [this.owner, runId, index]);
            tx.objectStore(HISTORY_HEADS).put(updated, this.owner);
            done(undefined);
          } catch (error) { fail(error instanceof Error ? error : conflict()); }
        };
      });
      return { checkpoint: { runId, revision: updated.revision }, manifest: next };
    } finally { bytes.fill(0); }
  }

  async page(index: number): Promise<HistoryRecord[]> {
    const { head, manifest, keyHex } = await this.readHead();
    if (!head || !manifest || !Number.isSafeInteger(index) || index < 0 || index >= manifest.pages) {
      throw new Error("This history page does not exist.");
    }
    const page = await this.transaction<Page>("readonly", (tx, done, fail) => {
      const current = tx.objectStore(HISTORY_HEADS).get(this.owner);
      current.onsuccess = () => {
        if (!sameCheckpoint(current.result, head)) { fail(conflict()); return; }
        const request = tx.objectStore(HISTORY_PAGES).get([this.owner, head.runId, index]);
        request.onsuccess = () => done(request.result);
      };
    });
    if (!page || page.owner !== this.owner || page.epoch !== this.snapshot.epoch ||
      page.runId !== head.runId || page.index !== index) throw new Error("The history page is missing or mismatched.");
    const records = await this.decrypt(head.runId, "page/" + index, page.box, MAX_HISTORY_PAGE_BYTES, await pageKey(keyHex!));
    if (!validRecords(records)) throw new Error("The history records are malformed.");
    return records;
  }

  /** Rewrap the data key and swap the snapshot atomically. Pages remain encrypted
   * with their original non-extractable data key and do not need bulk rewriting.
   */
  async rotateCredentials(newKey: CryptoKey, salt: Uint8Array, credential: "pin" | "passphrase"): Promise<Snapshot> {
    if (salt.byteLength !== 16 || !["pin", "passphrase"].includes(credential)) {
      throw new Error("The new credential parameters are invalid.");
    }
    const {head, manifest, keyHex} = await this.readHead();
    const archive = await unseal(this.owner, this.snapshot, this.key);
    const next: Snapshot = {...await seal(this.owner, archive, newKey, salt, this.snapshot.epoch), credential};
    const updated: Head | undefined = head ? {...head, revision: crypto.randomUUID(),
      box: await this.encrypt(head.runId, "manifest", encoder.encode(JSON.stringify({...manifest, keyHex})), newKey)} : undefined;
    await this.transaction<void>("readwrite", (tx, done, fail) => {
      const request = tx.objectStore(HISTORY_HEADS).get(this.owner);
      request.onsuccess = () => {
        try {
          if (!sameCheckpoint(request.result, head ?? null)) { fail(conflict()); return; }
          tx.objectStore(SNAPSHOTS).put(next, this.owner);
          if (updated) tx.objectStore(HISTORY_HEADS).put(updated, this.owner);
          done(undefined);
        } catch (error) { fail(error instanceof Error ? error : conflict()); }
      };
    });
    return next;
  }
}
