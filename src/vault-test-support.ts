// Shared by the storage tests only. Every value here is fictional.
import {IDBDatabase, IDBObjectStore} from "fake-indexeddb";
import {packImageVector} from "./image-checkpoints";
import {createProfile, PROFILE_STORAGE_KEY} from "./profiles";
import type {ImportedArchive} from "./social-model";
import {fingerprint, packVector, textChunks} from "./text-index";
import {VAULT_DATABASE} from "./vault-db";

export const robin = createProfile([], "Fictional Robin", () => "fictional-owner-a", 1);
export const sam = createProfile([robin], "Fictional Sam", () => "fictional-owner-b", 2);
export const zip = "a".repeat(64);
export const model = "mediapipe:1.2.2:" + "b".repeat(64);
/** Distinct values in every position, so truncating or reordering a vector shows. */
export const vector = (seed: number, size = 768) => Array.from({length: size}, (_, i) => Math.fround(Math.sin(seed * 1000 + i)));
export const newKey = () => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
export const newSalt = () => crypto.getRandomValues(new Uint8Array(16));

/** A preview with a complete text index and a complete photo index, 768 values each. */
export async function indexedArchive(seed = 1): Promise<ImportedArchive> {
  const archive: ImportedArchive = {
    sourceSha256: zip,
    report: {archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 200,
      displayedFiles: 0, entries: [], sections: []},
    social: {posts: [1, 2, 3].map(i => ({id: String(i), timestamp: null, author: null, text: "Fictional row " + seed + "." + i,
      sourcePath: "posts.json", mediaCount: 0})), conversations: [], dataCategories: [], filesRead: 1, jsonFilesRead: 1,
      htmlFilesRead: 0, filesSkipped: 0, formatHint: "JSON", warnings: []},
  };
  const chunks = textChunks(archive);
  return {...archive,
    textIndex: {version: 1, modelRevision: model, fingerprint: await fingerprint(chunks), dimensions: 768,
      vectors: chunks.map((_, i) => packVector(vector(seed + i)))},
    imageIndex: {version: 1, sourceSha256: zip, selectionSha256: "d".repeat(64), modelRevision: model, total: 3,
      slots: [packImageVector(vector(seed + 10)), null, packImageVector(vector(seed + 11))]},
  };
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
function plain(value: unknown): unknown {
  if (value instanceof ArrayBuffer) return "buffer " + hex(new Uint8Array(value));
  if (value instanceof Uint8Array) return "bytes " + hex(value);
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}
const finished = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export interface Dump {version: number; rows: Record<string, unknown>}
/** Every stored row with its exact bytes, plus the schema version. Never creates or upgrades the database. */
export async function dump(): Promise<Dump> {
  if (!(await indexedDB.databases()).some(db => db.name === VAULT_DATABASE)) return {version: 0, rows: {}};
  const db = await finished(indexedDB.open(VAULT_DATABASE));
  try {
    const rows: Record<string, unknown> = {};
    for (const name of db.objectStoreNames) {
      const store = db.transaction(name).objectStore(name);
      const [keys, values] = await Promise.all([finished(store.getAllKeys()), finished(store.getAll())]);
      keys.forEach((key, i) => { rows[name + " " + JSON.stringify(key)] = plain(values[i]); });
    }
    return {version: db.version, rows};
  } finally { db.close(); }
}
/** Only the rows that belong to one owner. */
export const ownedBy = (id: string, {rows}: Dump) =>
  Object.fromEntries(Object.entries(rows).filter(([key]) => key.includes(JSON.stringify(id))));
export async function edit(store: string, work: (table: IDBObjectStore) => void) {
  const db = await finished(indexedDB.open(VAULT_DATABASE));
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      work(tx.objectStore(store) as unknown as IDBObjectStore);
    });
  } finally { db.close(); }
}
export async function read<T>(store: string, key: IDBValidKey): Promise<T> {
  const db = await finished(indexedDB.open(VAULT_DATABASE));
  try { return await finished(db.transaction(store).objectStore(store).get(key)); }
  finally { db.close(); }
}

/** Stops storage at one exact write. "crash" makes every later write fail too, as if
 * the process had ended. "full" fails that one write and lets the app clean up. */
export class Storage {
  values = new Map<string, string>();
  writes = 0;
  failed = false;
  private at = Infinity;
  private mode: "crash" | "full" = "crash";
  private undo: (() => void)[] = [];
  readonly local = {
    getItem: (key: string) => this.values.get(key) ?? null,
    setItem: (key: string, value: string) => { this.step(); this.values.set(key, value); },
    removeItem: (key: string) => { this.step(); this.values.delete(key); },
  };
  private stopping() {
    if (this.failed) return this.mode === "crash";
    if (this.writes++ !== this.at) return false;
    return this.failed = true;
  }
  private step(tx?: IDBTransaction) {
    if (!this.stopping()) return;
    try { tx?.abort(); } catch { /* Already finished. */ }
    throw this.mode === "crash" ? new DOMException("Fictional power loss", "UnknownError") :
      new DOMException("Fictional full device", "QuotaExceededError");
  }
  install() {
    const step = (tx?: IDBTransaction) => this.step(tx);
    const wrap = (target: any, name: string, transaction: (self: any) => IDBTransaction | undefined) => {
      const original = target[name];
      target[name] = function(this: unknown, ...args: unknown[]) { step(transaction(this)); return original.apply(this, args); };
      this.undo.push(() => { target[name] = original; });
    };
    for (const name of ["put", "add", "delete", "createIndex"]) wrap(IDBObjectStore.prototype, name, store => store.transaction);
    wrap(IDBDatabase.prototype, "createObjectStore", () => undefined);
  }
  uninstall() { for (const restore of this.undo.splice(0)) restore(); }
  stopAt(write: number, mode: "crash" | "full") { this.writes = 0; this.failed = false; this.at = write; this.mode = mode; }
  /** Start the app again. */
  restart() { this.at = Infinity; this.failed = false; }
  names(): string[] { return JSON.parse(this.values.get(PROFILE_STORAGE_KEY) ?? "[]").map((p: {displayName: string}) => p.displayName); }
}

/** One backup file held in memory, behind the same commands as the desktop host. */
export function backupFile() {
  let file: string[] = [], pending: string[] | null = null, next = 0;
  const size = (text: string) => new TextEncoder().encode(text).length;
  return async (command: string, args: unknown): Promise<any> => {
    const input = args as {stream?: boolean; size?: number | null; chunk?: string | null; offset: number; commit?: boolean};
    if (command === "start_backup_transfer") {
      next = 0;
      const writing = input.stream || typeof input.size === "number";
      pending = writing ? [] : null;
      if (writing) return ["transfer", input.stream ? 528 * 1024 * 1024 : input.size, !!input.stream];
      return ["transfer", size(file.join("")), file[0]!.startsWith("OFFLINE6 ")];
    }
    if (command === "transfer_backup_chunk") {
      if (pending) { pending.push(input.chunk!); return [input.offset + size(input.chunk!), ""]; }
      const row = file[next++]!;
      return [input.offset + size(row), row];
    }
    if (command !== "end_backup_transfer") throw Error("Unexpected command " + command);
    if (input.commit && pending) file = pending;
    pending = null;
  };
}
