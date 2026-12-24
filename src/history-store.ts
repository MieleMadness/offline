import {validateRecoveredArchive} from "./backup";
import { releaseScratch, seal, unseal, type Snapshot } from "./vault";
import type {FamilyProfile} from "./profiles";
import { protectRestore, keepListedReceipt, HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_STORES, writeVault } from "./vault-db";
import { MAX_HISTORY_RECEIPT_BYTES, validateHistoryReceipt, type HistoryReceipt } from "./history-receipt";

export const MAX_HISTORY_PAGE_RECORDS = 500;
export const MAX_HISTORY_PAGE_BYTES = 1024 * 1024;
export const MAX_HISTORY_STORED_PAGE_BYTES = MAX_HISTORY_PAGE_BYTES + 32 * 1024;
// Reader-backed imports must remain within the portable recovery budget.
import { MAX_HISTORY_BACKUP_BYTES, MAX_HISTORY_BACKUP_PAGES, MAX_STREAM_BYTES, MAX_CIPHER_BYTES } from "./storage-limits";
import {withStagedPages, type PublishRestore} from "./recovery-stage";
export { MAX_HISTORY_BACKUP_BYTES, MAX_HISTORY_BACKUP_PAGES };
const encoder = new TextEncoder();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const conflict = () => new Error("The workspace or import checkpoint changed. Reopen it before continuing.");

/** Storage representation only. Import adapters must validate canonical records. */
export interface HistoryRecord {
  kind: "post" | "message" | "data";
  id: string;
  value: Record<string, unknown>;
  sourceOrdinal?: number;
}
export interface HistoryCheckpoint { runId: string; revision: string }
export interface HistoryTotals {
  pageBytes: number;
  candidates: number;
  skipped: number;
  unsupported: number;
}

function addReceipt(previous: HistoryTotals | undefined, receipt: HistoryReceipt, size: number): HistoryTotals {
  if (previous && previous.candidates !== receipt.candidateFiles) throw conflict();
  const warning = receipt.diagnostic;
  const unsupported = warning === "unsupported-html-encoding" || warning === "no-recognized-records";
  return {
    pageBytes: (previous?.pageBytes ?? 0) + size,
    candidates: receipt.candidateFiles,
    skipped: (previous?.skipped ?? 0) + Number(!!warning && !unsupported),
    unsupported: (previous?.unsupported ?? 0) + Number(unsupported),
  };
}

export interface HistoryManifest {
  totals?: HistoryTotals;
  version: 1;
  sourceSha256: string;
  pages: number;
  records: number;
  nextCursor: string | null;
  completed: boolean;
  readerRevision?: string;
}
export interface HistoryBatch {
  checkpoint: HistoryCheckpoint;
  manifest: HistoryManifest;
  records: HistoryRecord[];
  receipt: HistoryReceipt | null;
}
interface Box { iv: Uint8Array; ciphertext: ArrayBuffer }
interface Head extends HistoryCheckpoint { owner: string; epoch: string; box: Box }
interface Page { owner: string; epoch: string; runId: string; index: number; box: Box }
export interface HistoryBackup { head: Head; pages: Page[] }

function backupSize(snapshot: Snapshot, history: HistoryBackup): number {
  if (!(snapshot?.ciphertext instanceof ArrayBuffer) || !Array.isArray(history?.pages) ||
    history.pages.length < 1 || history.pages.length > MAX_HISTORY_BACKUP_PAGES) {
    throw new Error("The history recovery bundle is invalid or too large.");
  }
  let size = snapshot.ciphertext.byteLength;
  for (const item of [history.head, ...history.pages]) {
    if (!(item?.box?.iv instanceof Uint8Array) || item.box.iv.byteLength !== 12 ||
      !(item.box.ciphertext instanceof ArrayBuffer) || item.box.ciphertext.byteLength < 16) {
      throw new Error("The history recovery ciphertext is malformed.");
    }
    size += item.box.ciphertext.byteLength;
    if (size > MAX_HISTORY_BACKUP_BYTES) throw new Error("This history backup exceeds the 88 MiB encrypted-data limit. Nothing was omitted.");
  }
  return size;
}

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
function fitsPage(records: HistoryRecord[]) {
  const bytes = encoder.encode(JSON.stringify(records));
  try { return bytes.byteLength <= MAX_HISTORY_PAGE_BYTES; }
  finally { bytes.fill(0); releaseScratch(bytes.buffer); }
}
function decodedPage(value: unknown): {records: HistoryRecord[]; receipt: HistoryReceipt | null} {
  const records = Array.isArray(value) ? value : (value as {records?: unknown})?.records;
  if (!validRecords(records) || !fitsPage(records)) {
    throw new Error("The history records are malformed.");
  }
  if (Array.isArray(value)) return {records, receipt: null};
  const payload = value as {version?: unknown; receipt?: unknown};
  if (payload.version !== 2) throw new Error("The stored history page version is unsupported.");
  validateHistoryReceipt(payload.receipt);
  return {records, receipt: payload.receipt};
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
    return (await HistoryStore.openWithArchive(owner, snapshot, key, signal)).store;
  }

  static async openWithArchive(owner: string, snapshot: Snapshot, key: CryptoKey, signal?: AbortSignal) {
    if (!/^[a-zA-Z0-9-]{1,100}$/.test(owner) || !snapshot.epoch || !uuid.test(snapshot.epoch)) {
      throw new Error("Save a new encrypted workspace before starting paginated history.");
    }
    cancelled(signal);
    const archive = await unseal(owner, snapshot, key);
    cancelled(signal);
    const store = new HistoryStore(owner, snapshot, key, signal);
    await store.readHead(); // Fail closed if this snapshot is already stale.
    return {store, archive};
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
    finally { bytes.fill(0); releaseScratch(bytes.buffer); }
  }

  private async transaction<T>(mode: IDBTransactionMode, action: (
    tx: IDBTransaction, done: (result: T) => void, fail: (error: Error) => void, saved: Snapshot,
  ) => void, retainSnapshot = false): Promise<T> {
    cancelled(this.signal);
    const db = await openVaultDatabase();
    try {
      cancelled(this.signal);
      return await new Promise<T>((resolve, reject) => {
        const tx = mode === "readwrite" ? writeVault(db) : db.transaction(VAULT_STORES, mode);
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
          // Capture reuses this revision-checked clone. Other reads release
          // its backing store before accessing history pages.
          try {
            if (!retainSnapshot) releaseScratch(vault.result.ciphertext);
            action(tx, value => { result = value; }, fail, vault.result);
          }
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
    if (head === undefined) return {};
    return {head, ...await this.decodeHead(head)};
  }

  private async decodeHead(head: Head): Promise<{manifest: HistoryManifest; keyHex: string}> {
    if (!head) throw conflict();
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
    if (value.readerRevision !== undefined && (typeof value.readerRevision !== "string" || !value.readerRevision || value.readerRevision.length > 100)) {
      throw new Error("The history reader revision is malformed.");
    }
    const t = value.totals;
    if (t !== undefined && (!t || !value.readerRevision ||
        !Number.isSafeInteger(t.pageBytes) || t.pageBytes < 16 * value.pages ||
        !Number.isSafeInteger(t.candidates) || t.candidates < 0 || t.candidates > 250_000 ||
        !Number.isSafeInteger(t.skipped) || t.skipped < 0 ||
        !Number.isSafeInteger(t.unsupported) || t.unsupported < 0 ||
        t.skipped + t.unsupported > Math.min(t.candidates, value.pages))) throw conflict();
    // Never expose the wrapped data key through the public checkpoint API.
    return { keyHex: value.keyHex, manifest: {version: 1, sourceSha256: value.sourceSha256,
      pages: value.pages, records: value.records, nextCursor: value.nextCursor, completed: value.completed,
      ...(t ? {totals: {pageBytes: t.pageBytes, candidates: t.candidates, skipped: t.skipped, unsupported: t.unsupported}} : {}),
      ...(value.readerRevision ? {readerRevision: value.readerRevision} : {})} };
  }

  async checkpoint(): Promise<{ checkpoint: HistoryCheckpoint; manifest: HistoryManifest } | null> {
    const { head, manifest } = await this.readHead();
    return head && manifest ? { checkpoint: { runId: head.runId, revision: head.revision }, manifest } : null;
  }

  /** Capture ciphertext at one checkpoint, with bounded memory and no plaintext key export. */
  async captureBackup(): Promise<{snapshot: Snapshot; history: HistoryBackup | null; manifest?: HistoryManifest}> {
    const {head} = await this.readHead();
    const captured = await this.transaction<{snapshot: Snapshot; history: HistoryBackup | null}>("readonly", (tx, done, fail, saved) => {
      let count = 0;
      let bytes = saved.ciphertext.byteLength;
      const pages: Page[] = [];
      const current = tx.objectStore(HISTORY_HEADS).get(this.owner);
      current.onsuccess = () => {
        if (!sameCheckpoint(current.result, head ?? null)) { fail(conflict()); return; }
        const table = tx.objectStore(HISTORY_PAGES);
        const indexed = table.index("owner").count(this.owner);
        indexed.onsuccess = () => { count = indexed.result; };
        const request = table.openCursor(IDBKeyRange.bound([this.owner], [this.owner, []], false, true));
        request.onsuccess = () => {
          try {
            const cursor = request.result;
            if (!cursor) {
              if (count !== pages.length || !head && pages.length) throw new Error("History pages are missing or orphaned.");
              done({snapshot: saved, history: head ? {head: current.result, pages} : null}); return;
            }
            const page = cursor.value as Page;
            if (!head || page?.owner !== this.owner || page.epoch !== this.snapshot.epoch || page.runId !== head.runId ||
              page.index !== pages.length || JSON.stringify(cursor.primaryKey) !== JSON.stringify([this.owner, head.runId, page.index]) ||
              !(page.box?.ciphertext instanceof ArrayBuffer)) throw new Error("History pages are missing or mismatched.");
            bytes += page.box.ciphertext.byteLength;
            if (pages.length >= MAX_HISTORY_BACKUP_PAGES || bytes > MAX_HISTORY_BACKUP_BYTES) {
              throw new Error("This history backup exceeds its supported size. Nothing was omitted.");
            }
            pages.push(page); cursor.continue();
          } catch (cause) { fail(cause instanceof Error ? cause : conflict()); }
        };
      };
    }, true);
    const manifest = captured.history
      ? await HistoryStore.verifyBackup(this.owner, captured.snapshot, this.key, captured.history, this.signal) : undefined;
    cancelled(this.signal);
    return {...captured, manifest};
  }

  /** Pages are immutable within a run. Read four at a time, checking the
   * head in each transaction and the snapshot and both owner counts at the
   * boundaries. Never hold a transaction open across Web Crypto awaits. */
  async verifyCheckpoint(sink?: {
    begin: (snapshot: Snapshot, head: Head, pages: number) => Promise<void>;
    page: (page: Page) => Promise<void>;
  }) {
    const {head, manifest} = await this.readHead();
    const pages = manifest?.pages ?? 0;
    if (pages > MAX_HISTORY_BACKUP_PAGES) throw conflict();
    const boundary = (capture: boolean) => this.transaction<Snapshot | undefined>("readonly", (tx, done, fail, saved) => {
      const current = tx.objectStore(HISTORY_HEADS).get(this.owner);
      current.onsuccess = () => { if (!sameCheckpoint(current.result, head ?? null)) fail(conflict()); };
      const table = tx.objectStore(HISTORY_PAGES);
      for (const request of [table.index("owner").count(this.owner),
        table.count(IDBKeyRange.bound([this.owner], [this.owner, []], false, true))]) {
        request.onsuccess = () => { if (request.result !== pages) fail(new Error("History pages are missing or orphaned.")); };
      }
      done(capture ? saved : undefined);
    }, capture);
    const snapshot = await boundary(!!head);
    if (!head) return null;
    if (!snapshot) throw conflict();
    const db = await openVaultDatabase();
    try {
      const verified = await HistoryStore.verifyPages(this.owner, snapshot, this.key, head, pages,
        this.windows(db, head, pages), this.signal, sink?.page, sink?.begin);
      await boundary(false);
      return {checkpoint: {runId: head.runId, revision: head.revision}, manifest: verified};
    } finally { db.close(); releaseScratch(snapshot.ciphertext); }
  }

  private async *windows(db: IDBDatabase, head: Head, pages: number) {
    for (let first = 0; first < pages; first += 4) {
      cancelled(this.signal);
      const rows = await new Promise<Page[]>((resolve, reject) => {
        const tx = db.transaction([HISTORY_HEADS, HISTORY_PAGES]);
        const current = tx.objectStore(HISTORY_HEADS).get(this.owner);
        const table = tx.objectStore(HISTORY_PAGES);
        const requests = Array.from({length: Math.min(4, pages - first)}, (_, i) =>
          table.get([this.owner, head.runId, first + i]));
        tx.onabort = () => reject(tx.error ?? conflict());
        tx.oncomplete = () => {
          if (!sameCheckpoint(current.result, head)) { reject(conflict()); return; }
          resolve(requests.map(request => request.result));
        };
      });
      for (const row of rows) {
        try { yield row; }
        finally { if (row?.box?.ciphertext instanceof ArrayBuffer) releaseScratch(row.box.ciphertext); }
      }
    }
  }

  /** Authenticate every page and the complete manifest before persistence or export. */
  static async verifyBackup(owner: string, snapshot: Snapshot, key: CryptoKey, history: HistoryBackup, signal?: AbortSignal) {
    backupSize(snapshot, history);
    return HistoryStore.verifyPages(owner, snapshot, key, history.head, history.pages.length, history.pages, signal);
  }

  private static async previewSource(owner: string, snapshot: Snapshot, key: CryptoKey, validate: boolean) {
    const archive = await unseal(owner, snapshot, key);
    if (validate) validateRecoveredArchive(archive);
    return archive?.sourceSha256;
  }

  private static async verifyPages(owner: string, snapshot: Snapshot, key: CryptoKey, head: Head,
    count: number, pages: Page[] | AsyncIterable<Page>, signal?: AbortSignal, accept?: (page: Page) => Promise<void>,
    begin?: (snapshot: Snapshot, head: Head, pages: number) => Promise<void>) {
    if (!snapshot.epoch || !uuid.test(snapshot.epoch) || !/^[a-zA-Z0-9-]{1,100}$/.test(owner)) throw conflict();
    cancelled(signal);
    // Only retain the fingerprint while walking the history. Both stream
    // directions validate the preview on this same authenticated decode.
    const source = await HistoryStore.previewSource(owner, snapshot, key, !!accept);
    const store = new HistoryStore(owner, snapshot, key, signal);
    const {manifest, keyHex} = await store.decodeHead(head);
    if (source !== undefined && source !== manifest.sourceSha256) {
      throw new Error("The preview and history source fingerprints do not match.");
    }
    if (count !== manifest.pages) throw new Error("The history backup is incomplete.");
    await begin?.(snapshot, head, count);
    const dataKey = await pageKey(keyHex);
    let total = 0;
    let verified: HistoryTotals | undefined;
    let bytes = snapshot.ciphertext.byteLength + head.box.ciphertext.byteLength;
    let index = 0;
    for await (const page of pages) {
      if (!page || page.owner !== owner || page.epoch !== snapshot.epoch || page.runId !== head.runId || page.index !== index) {
        throw new Error("History recovery pages are mismatched.");
      }
      const decoded = decodedPage(await store.decrypt(head.runId, "page/" + index, page.box, MAX_HISTORY_STORED_PAGE_BYTES, dataKey));
      index++;
      bytes += page.box.ciphertext.byteLength;
      if (bytes > MAX_STREAM_BYTES) throw conflict();
      if (decoded.receipt?.parserRevision !== manifest.readerRevision) {
        throw new Error("The history reader receipt does not match its manifest.");
      }
      if (decoded.receipt) verified = addReceipt(verified, decoded.receipt, page.box.ciphertext.byteLength);
      total += decoded.records.length;
      await accept?.(page);
    }
    if (index !== count || total !== manifest.records) throw new Error("The history backup record count does not match its manifest.");
    cancelled(signal);
    if (manifest.totals && (!verified || manifest.totals.pageBytes !== verified.pageBytes ||
        manifest.totals.candidates !== verified.candidates || manifest.totals.skipped !== verified.skipped ||
        manifest.totals.unsupported !== verified.unsupported)) throw conflict();
    return verified ? {...manifest, totals: verified} : manifest;
  }

  /** Restore only into an empty owner slot, in one all-or-nothing transaction. */
  static async restoreBackup(owner: string, snapshot: Snapshot, key: CryptoKey, history: HistoryBackup, signal?: AbortSignal) {
    backupSize(snapshot, history);
    const copy = structuredClone({snapshot, history});
    await HistoryStore.verifyBackup(owner, copy.snapshot, key, copy.history, signal);
    await HistoryStore.install(owner, copy.snapshot, copy.history.head, table => {
      for (const page of copy.history.pages) {
        table.add(page, [owner, copy.history.head.runId, page.index]);
        releaseScratch(page.box.ciphertext);
      }
    }, signal);
  }

  /** Validate the entire stream before exposing the snapshot or any owner pages. */
  static async restoreParts(profile: FamilyProfile, snapshot: Snapshot, key: CryptoKey, head: Head, count: number,
    pages: AsyncIterable<Page>, publish: PublishRestore, signal?: AbortSignal) {
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_HISTORY_BACKUP_PAGES) throw conflict();
    if (!uuid.test(head.runId) || !/^[a-zA-Z0-9-]{8,100}$/.test(profile.id)) throw conflict();
    await withStagedPages(profile, snapshot, head, count, accept =>
      HistoryStore.verifyPages(profile.id, snapshot, key, head, count, pages, signal, accept), publish, signal);
  }

  private static async install(owner: string, snapshot: Snapshot, head: Head,
    enqueue: (table: IDBObjectStore, fail: (reason: Error) => void) => void, signal?: AbortSignal) {
    const db = await openVaultDatabase();
    try {
      cancelled(signal);
      await new Promise<void>((resolve, reject) => {
        const tx = writeVault(db);
        let failure: unknown;
        protectRestore(tx,owner);
        let pending = 4;
        const abort = () => { try { tx.abort(); } catch { /* Already completed. */ } };
        const clean = () => signal?.removeEventListener("abort", abort);
        tx.oncomplete = () => { clean(); resolve(); };
        tx.onabort = () => { clean(); reject(failure ?? signal?.reason ?? tx.error ?? conflict()); };
        signal?.addEventListener("abort", abort, {once: true});
        if (signal?.aborted) { abort(); return; }
        const check = (request: IDBRequest<IDBValidKey | undefined>) => {
          request.onsuccess = () => {
            if (request.result !== undefined) {
              failure = new Error("This workspace already has saved data. Nothing was replaced."); abort(); return;
            }
            if (--pending !== 0) return;
            try {
              tx.objectStore(SNAPSHOTS).add(snapshot, owner);
              tx.objectStore(HISTORY_HEADS).add(head, owner);
              keepListedReceipt(tx, owner);
              enqueue(tx.objectStore(HISTORY_PAGES), reason => { failure = reason; abort(); });
            } catch (cause) { failure = cause; abort(); }
          };
        };
        try {
          check(tx.objectStore(SNAPSHOTS).getKey(owner));
          check(tx.objectStore(HISTORY_HEADS).getKey(owner));
          check(tx.objectStore(HISTORY_PAGES).index("owner").getKey(owner));
          check(tx.objectStore(HISTORY_PAGES).getKey(IDBKeyRange.bound([owner], [owner, []], false, true)));
        } catch (cause) { failure = cause; abort(); }
      });
    } finally { db.close(); }
  }

  /** Encrypt one bounded page, then atomically commit it with its next cursor.
   * A retry using an old checkpoint fails instead of duplicating the page.
   */
  async append(sourceSha256: string, expected: HistoryCheckpoint | null,
    records: HistoryRecord[], nextCursor: string | null, receipt?: HistoryReceipt) {
    cancelled(this.signal);
    if (!/^[0-9a-f]{64}$/.test(sourceSha256) || !validRecords(records) ||
      !validCursor(nextCursor)) {
      throw new Error("The history page or source digest is invalid.");
    }
    expected = expected ? {...expected} : null;
    receipt = receipt === undefined ? undefined : JSON.parse(JSON.stringify(receipt)) as HistoryReceipt;
    const recordBytes = encoder.encode(JSON.stringify(records));
    if (recordBytes.byteLength > MAX_HISTORY_PAGE_BYTES) { recordBytes.fill(0); throw new Error("History pages must stay under 1 MiB."); }
    let bytes: Uint8Array;
    try {
      if (receipt !== undefined) {
        validateHistoryReceipt(receipt);
        if (encoder.encode(JSON.stringify(receipt)).byteLength > MAX_HISTORY_RECEIPT_BYTES) throw new Error("The receipt is too large.");
        bytes = encoder.encode(JSON.stringify({version: 2, records: JSON.parse(new TextDecoder().decode(recordBytes)), receipt}));
      } else bytes = recordBytes.slice();
    } finally { recordBytes.fill(0); }
    try {
      let recordCount: number;
      try { recordCount = decodedPage(JSON.parse(new TextDecoder().decode(bytes))).records.length; }
      catch { throw new Error("History records must retain their shape when serialized."); }
      if (bytes.byteLength > MAX_HISTORY_STORED_PAGE_BYTES) throw new Error("The stored history page is too large.");
      const { head, manifest, keyHex: existingKey } = await this.readHead();
      if (!sameCheckpoint(head, expected) || manifest && (manifest.sourceSha256 !== sourceSha256 ||
        manifest.completed || manifest.nextCursor === nextCursor)) throw conflict();
      if (receipt ? receipt.requestCursor !== (manifest?.nextCursor ?? null) ||
        !!head && manifest?.readerRevision !== receipt.parserRevision : manifest?.readerRevision !== undefined) {
        throw new Error("The batch does not match the authenticated reader checkpoint.");
      }
      const runId = head?.runId ?? crypto.randomUUID();
      const randomKey = existingKey ? null : crypto.getRandomValues(new Uint8Array(32));
      const keyHex = existingKey ?? Array.from(randomKey!, value => value.toString(16).padStart(2, "0")).join("");
      randomKey?.fill(0);
      const dataKey = await pageKey(keyHex);
      const index = manifest?.pages ?? 0;
      const next: HistoryManifest = { version: 1, sourceSha256, pages: index + 1,
        records: (manifest?.records ?? 0) + recordCount, nextCursor, completed: nextCursor === null,
        ...(receipt ? {readerRevision: receipt.parserRevision} : {}) };
      if (!Number.isSafeInteger(next.records) || !Number.isSafeInteger(next.pages)) throw new Error("History counters exceeded their supported range.");
      const page: Page = { owner: this.owner, epoch: this.snapshot.epoch!, runId, index,
        box: await this.encrypt(runId, "page/" + index, bytes, dataKey) };
      if (receipt) {
        let totals = manifest?.totals;
        if (head && !totals) {
          // Older reader checkpoints predate counters. Authenticate their pages once.
          const prior = await this.verifyCheckpoint();
          if (!prior || !sameCheckpoint(head, prior.checkpoint) || !prior.manifest.totals) throw conflict();
          totals = prior.manifest.totals;
        }
        next.totals = addReceipt(totals, receipt, page.box.ciphertext.byteLength);
      }
      const updated: Head = { owner: this.owner, epoch: this.snapshot.epoch!, runId,
        revision: crypto.randomUUID(), box: await this.encrypt(runId, "manifest", encoder.encode(JSON.stringify({...next, keyHex}))) };
      if (next.totals && (next.pages > MAX_HISTORY_BACKUP_PAGES || this.snapshot.ciphertext.byteLength > MAX_CIPHER_BYTES ||
          this.snapshot.ciphertext.byteLength + next.totals.pageBytes + updated.box.ciphertext.byteLength > MAX_STREAM_BYTES)) {
        throw new Error("This batch would exceed the history backup limit. Previous batches are still saved.");
      }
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

  private async readPage(index: number) {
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
    const decoded = decodedPage(await this.decrypt(head.runId, "page/" + index, page.box, MAX_HISTORY_STORED_PAGE_BYTES, await pageKey(keyHex!)));
    if (decoded.receipt?.parserRevision !== manifest.readerRevision) throw new Error("The history receipt is mismatched.");
    return {...decoded, checkpoint: {runId: head.runId, revision: head.revision}, manifest};
  }
  /** One authenticated bounded page and its receipt from the same checkpoint. */
  async batch(index: number): Promise<HistoryBatch> { return this.readPage(index); }
  async page(index: number): Promise<HistoryRecord[]> { return (await this.readPage(index)).records; }
  async receipt(index: number): Promise<HistoryReceipt | null> { return (await this.readPage(index)).receipt; }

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
