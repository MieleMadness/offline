import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryStore, type HistoryRecord } from "./history-store";
import { deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_DATABASE } from "./vault-db";
import { parseBackup, serializeBackup } from "./backup";
import type { ImportedArchive } from "./social-model";
import { PROFILE_COLORS } from "./profiles";

const owner = "fictional-owner-a";
const digest = "a".repeat(64);
const records: HistoryRecord[] = [{kind: "post", id: "fictional-post", value: {text: "Private fictional memory"}}];
const archive: ImportedArchive = {
  report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: [], formatHint: "JSON"},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0,
    jsonFilesRead: 0, htmlFilesRead: 0, filesSkipped: 0, warnings: [], formatHint: "JSON"},
};
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function setup(id = owner) {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const snapshot = await seal(id, archive, key, crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(id, snapshot, null);
  return {key, snapshot, store: await HistoryStore.open(id, snapshot, key)};
}

async function raw<T>(store: string, key?: IDBValidKey, value?: unknown): Promise<T> {
  const db = await openVaultDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, value === undefined ? "readonly" : "readwrite");
      const table = tx.objectStore(store);
      const request = value !== undefined ? table.put(value, key) : key !== undefined ? table.get(key) : table.getAll();
      let result: T;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

describe("incremental encrypted history storage", () => {
  it("reads records, receipt and manifest from one checkpoint without exposing its data key", async () => {
    const {store} = await setup();
    const receipt = {version: 1 as const, parserRevision: "offline.facebook-records.v2", requestCursor: null,
      documentIndex: 0, candidateFiles: 1, document: {entryIndex: 0, sourcePath: "posts/fictional.json", format: "JSON" as const}, diagnostic: null};
    const committed = await store.append(digest, null, records, null, receipt);
    const batch = await store.batch(0);
    expect(batch).toEqual({...committed, records, receipt});
    expect(Object.keys(batch).sort()).toEqual(["checkpoint", "manifest", "receipt", "records"]);
    expect(JSON.stringify(batch)).not.toContain("keyHex");
    await expect(store.batch(1)).rejects.toThrow("does not exist");
    const legacy = await setup("fictional-legacy-reader");
    await legacy.store.append(digest, null, records, null);
    expect(await legacy.store.batch(0)).toMatchObject({records, receipt: null});
  });
  it("resumes across handles, reads one page, and encrypts records, digest and cursor", async () => {
    const {key, snapshot, store} = await setup();
    const first = await store.append(digest, null, records, "private-cursor-1");
    const reopened = await HistoryStore.open(owner, snapshot, key);
    expect(await reopened.checkpoint()).toEqual(first);
    const final = await reopened.append(digest, first.checkpoint, records, null);
    expect(final.manifest).toMatchObject({pages: 2, records: 2, completed: true});
    expect(await reopened.page(0)).toEqual(records);
    expect(await reopened.page(1)).toEqual(records);
    const stored = JSON.stringify([await raw(HISTORY_HEADS), await raw(HISTORY_PAGES)], (_, value) =>
      value instanceof ArrayBuffer ? Array.from(new Uint8Array(value)) : value);
    for (const secret of [records[0]!.value.text, digest, "private-cursor-1"]) expect(stored).not.toContain(secret);
    await expect(reopened.append(digest, final.checkpoint, records, null)).rejects.toThrow();
  });

  it("commits exactly one concurrent append and rejects stale or cross-source checkpoints", async () => {
    const {store} = await setup();
    const outcomes = await Promise.allSettled([
      store.append(digest, null, records, "one"), store.append(digest, null, records, "one"),
    ]);
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const head = (await store.checkpoint())!;
    expect((await raw<unknown[]>(HISTORY_PAGES)).length).toBe(1);
    await expect(store.append("b".repeat(64), head.checkpoint, records, "two")).rejects.toThrow();
    await expect(store.append(digest, null, records, "two")).rejects.toThrow();
    await expect(store.append(digest, head.checkpoint, records, "one")).rejects.toThrow();
    expect(await store.checkpoint()).toEqual(head);
  });

  it("rolls back both page and checkpoint if the checkpoint write fails", async () => {
    const {store} = await setup();
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === HISTORY_HEADS) throw new DOMException("Synthetic quota failure", "QuotaExceededError");
      return original.apply(this, args);
    });
    try { await expect(store.append(digest, null, records, "one")).rejects.toThrow("Synthetic quota"); }
    finally { spy.mockRestore(); }
    expect(await store.checkpoint()).toBeNull();
    expect(await raw(HISTORY_PAGES)).toEqual([]);
    expect((await store.append(digest, null, records, null)).manifest.pages).toBe(1);
  });

  it("does not commit an in-flight page after its session is aborted", async () => {
    const {key, snapshot} = await setup();
    const controller = new AbortController();
    const store = await HistoryStore.open(owner, snapshot, key, controller.signal);
    const original = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      const result = await original(...args); controller.abort(); return result;
    });
    try { await expect(store.append(digest, null, records, "one")).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await raw(HISTORY_PAGES)).toEqual([]);
    expect(await (await HistoryStore.open(owner, snapshot, key)).checkpoint()).toBeNull();
  });

  it("binds ciphertext to page position, owner and generation even when the same key is reused", async () => {
    const {key, snapshot, store} = await setup();
    const first = await store.append(digest, null, records, "one");
    await store.append(digest, first.checkpoint, records, null);
    const page0 = await raw<Record<string, unknown>>(HISTORY_PAGES, [owner, first.checkpoint.runId, 0]);
    const page1 = await raw<Record<string, unknown>>(HISTORY_PAGES, [owner, first.checkpoint.runId, 1]);
    await raw(HISTORY_PAGES, [owner, first.checkpoint.runId, 1], {...page1, box: page0.box});
    await expect(store.page(1)).rejects.toThrow();
    await expect(HistoryStore.open("fictional-owner-b", snapshot, key)).rejects.toThrow();
    await expect(unseal(owner, {...snapshot, epoch: crypto.randomUUID()}, key)).rejects.toThrow();
    await expect(unseal(owner, {...snapshot, epoch: undefined}, key)).rejects.toThrow();
  });

  it("invalidates stale handles and clears history on archive generation replacement", async () => {
    const {key, snapshot, store} = await setup();
    await store.append(digest, null, records, "one");
    const next = await seal(owner, archive, key, snapshot.salt);
    await expect(saveSnapshot(owner, next, "stale-revision")).rejects.toThrow();
    expect(await store.page(0)).toEqual(records);
    await saveSnapshot(owner, next, snapshot.revision);
    expect(await raw(HISTORY_PAGES)).toEqual([]);
    await expect(store.append(digest, null, records, null)).rejects.toThrow();
    const nextStore = await HistoryStore.open(owner, next, key);
    await nextStore.append(digest, null, records, "one");
    const newKey = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const changed = await seal(owner, archive, newKey, crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner, changed, next.revision);
    expect(await raw(HISTORY_PAGES)).toEqual([]);
    await expect(nextStore.page(0)).rejects.toThrow();
    await expect(HistoryStore.open(owner, changed, key)).rejects.toThrow();
  });

  it("changes PIN keys atomically while preserving encrypted page bytes and history", async () => {
    const {key, snapshot, store} = await setup();
    const first = await store.append(digest, null, records, "one");
    const before = await raw(HISTORY_PAGES, [owner, first.checkpoint.runId, 0]);
    const newKey = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const rotated = await store.rotateCredentials(newKey, salt, "pin");
    expect(rotated.epoch).toBe(snapshot.epoch);
    expect(rotated.credential).toBe("pin");
    expect(await raw(HISTORY_PAGES, [owner, first.checkpoint.runId, 0])).toEqual(before);
    const reopened = await HistoryStore.open(owner, rotated, newKey);
    expect(await reopened.page(0)).toEqual(records);
    expect((await reopened.checkpoint())!.manifest).not.toHaveProperty("keyHex");
    await reopened.append(digest, (await reopened.checkpoint())!.checkpoint, records, null);
    await expect(HistoryStore.open(owner, rotated, key)).rejects.toThrow();
    await expect(store.page(0)).rejects.toThrow();
    expect(await unseal(owner, rotated, newKey)).toEqual(archive);
  });

  it("changes a normal saved preview's credential before any history run exists", async () => {
    const {key, snapshot, store} = await setup();
    const newKey = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const rotated = await store.rotateCredentials(newKey, crypto.getRandomValues(new Uint8Array(16)), "pin");
    expect(await unseal(owner, rotated, newKey)).toEqual(archive);
    await expect(unseal(owner, rotated, key)).rejects.toThrow();
    expect(rotated.epoch).toBe(snapshot.epoch);
    expect(await (await HistoryStore.open(owner, rotated, newKey)).checkpoint()).toBeNull();
    expect(await raw(HISTORY_PAGES)).toEqual([]);
  });

  it("keeps the old credential and pages intact if credential rotation cannot commit", async () => {
    const {key, snapshot, store} = await setup();
    await store.append(digest, null, records, "one");
    const newKey = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === HISTORY_HEADS) throw new DOMException("Synthetic rotation quota failure", "QuotaExceededError");
      return original.apply(this, args);
    });
    try { await expect(store.rotateCredentials(newKey, crypto.getRandomValues(new Uint8Array(16)), "pin"))
      .rejects.toThrow("Synthetic rotation"); }
    finally { spy.mockRestore(); }
    expect((await loadSnapshot(owner))!.revision).toBe(snapshot.revision);
    expect(await unseal(owner, (await loadSnapshot(owner))!, key)).toEqual(archive);
    expect(await store.page(0)).toEqual(records);
  });

  it("rejects relabelled owners, epochs and runs with identical encryption keys", async () => {
    const {key, snapshot, store} = await setup();
    await store.append(digest, null, records, "one");
    const original = await raw<Record<string, unknown>>(HISTORY_HEADS, owner);
    const otherOwner = "fictional-owner-b";
    const other = await seal(otherOwner, archive, key, snapshot.salt, snapshot.epoch);
    await saveSnapshot(otherOwner, other, null);
    await raw(HISTORY_HEADS, otherOwner, {...original, owner: otherOwner});
    await expect(HistoryStore.open(otherOwner, other, key)).rejects.toThrow();
    await raw(HISTORY_HEADS, owner, {...original, runId: crypto.randomUUID()});
    await expect(store.checkpoint()).rejects.toThrow();
    const replacement = await seal(owner, archive, key, snapshot.salt);
    await saveSnapshot(owner, replacement, snapshot.revision);
    await raw(HISTORY_HEADS, owner, {...original, epoch: replacement.epoch});
    await expect(HistoryStore.open(owner, replacement, key)).rejects.toThrow();
  });

  it("preserves pages for same-generation index saves and cascades owner deletion only", async () => {
    const {key, snapshot, store} = await setup();
    const other = await setup("fictional-owner-b");
    await other.store.append(digest, null, records, null);
    await store.append(digest, null, records, "one");
    const indexed = await seal(owner, archive, key, snapshot.salt, snapshot.epoch);
    await saveSnapshot(owner, indexed, snapshot.revision);
    await expect(store.page(0)).rejects.toThrow(); // Old UI revision cannot keep writing.
    expect(await (await HistoryStore.open(owner, indexed, key)).page(0)).toEqual(records);
    await expect(deleteSnapshot(owner, "stale-revision")).rejects.toThrow();
    await deleteSnapshot(owner, indexed.revision);
    expect(await loadSnapshot(owner)).toBeNull();
    expect((await raw<Array<{owner: string}>>(HISTORY_PAGES)).map(page => page.owner)).toEqual(["fictional-owner-b"]);
    expect(await other.store.page(0)).toEqual(records);
  });

  it("enforces per-page record and UTF-8 byte bounds before persisting anything", async () => {
    const {store} = await setup();
    await expect(store.append(digest, null, Array(501).fill(records[0]), "one")).rejects.toThrow();
    await expect(store.append(digest, null, [{...records[0]!, value: {text: "€".repeat(400_000)}}], "one"))
      .rejects.toThrow("1 MiB");
    await expect(store.append(digest, null, records, "\u0000".repeat(8192))).rejects.toThrow();
    await expect(store.append(digest, null, [{...records[0]!, value: new Date() as unknown as Record<string, unknown>}], "one"))
      .rejects.toThrow("retain their shape");
    expect(await raw(HISTORY_PAGES)).toEqual([]);
  });

  it("upgrades a v1 database and opens legacy backups without rewriting their ciphertext", async () => {
    const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const legacy: Snapshot = {revision: crypto.randomUUID(), iv, salt: crypto.getRandomValues(new Uint8Array(16)),
      ciphertext: await crypto.subtle.encrypt({name: "AES-GCM", iv,
        additionalData: new TextEncoder().encode(VAULT_DATABASE + "/" + owner)}, key,
      new TextEncoder().encode(JSON.stringify(archive)))};
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(VAULT_DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SNAPSHOTS);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction(SNAPSHOTS, "readwrite");
        tx.objectStore(SNAPSHOTS).put(legacy, owner);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => reject(tx.error);
      };
    });
    const saved = (await loadSnapshot(owner))!;
    expect(await unseal(owner, saved, key)).toEqual(archive);
    expect(saved.ciphertext).toEqual(legacy.ciphertext);
    const backup = serializeBackup({id: owner, displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1}, saved);
    expect(JSON.parse(backup).version).toBe(1);
    expect(await unseal(owner, parseBackup(backup).snapshot, key)).toEqual(archive);
    await expect(HistoryStore.open(owner, saved, key)).rejects.toThrow("Save a new encrypted workspace");
  });
});
