import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace } from "./history-backup";
import { parseBackup } from "./backup";
import { HistoryStore, MAX_HISTORY_BACKUP_BYTES, MAX_HISTORY_BACKUP_PAGES, type HistoryBackup } from "./history-store";
import { deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase } from "./vault-db";
import { PROFILE_COLORS, type FamilyProfile } from "./profiles";
import type { ImportedArchive } from "./social-model";

const profile: FamilyProfile = {id: "fictional-history-owner", displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1};
const digest = "a".repeat(64);
const archive: ImportedArchive = {
  sourceSha256: digest,
  report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: [], formatHint: "JSON"},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0,
    jsonFilesRead: 0, htmlFilesRead: 0, filesSkipped: 0, warnings: ["Fictional private preview"], formatHint: "JSON"},
};
const records = [{kind: "message" as const, id: "fictional-message", value: {text: "Fictional private history"}}];
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function setup(cursor: string | null = "resume", owner = profile.id) {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const snapshot = {...await seal(owner, archive, key, crypto.getRandomValues(new Uint8Array(16))), credential: "pin" as const};
  await saveSnapshot(owner, snapshot, null);
  const store = await HistoryStore.open(owner, snapshot, key);
  const first = await store.append(digest, null, records, "first");
  const checkpoint = await store.append(digest, first.checkpoint, records, cursor);
  return {key, snapshot, store, checkpoint};
}
async function raw(store: string): Promise<unknown[]> {
  const db = await openVaultDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(store);
      const request = tx.objectStore(store).getAll();
      tx.oncomplete = () => resolve(request.result); tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

describe("authenticated complete history recovery", () => {
  it("preserves encrypted favorites and the resumable history when the snapshot changes",async()=>{
    const {key,snapshot,store,checkpoint}=await setup();
    const items=[{kind:"photo" as const,key:"albums/fictional.png",label:"Favorite lake",collection:"Family outings"}];
    const updated={...archive,favorites:{sourceSha256:digest,items}};
    const next={...await seal(profile.id,updated,key,snapshot.salt,snapshot.epoch),credential:snapshot.credential};
    await saveSnapshot(profile.id,next,snapshot.revision);
    await expect(store.checkpoint()).rejects.toThrow();
    const content=await prepareWorkspaceBackup(profile,next,key);
    expect(content).not.toContain("Family outings");
    expect(content).not.toContain("Favorite lake");
    const recovered=await openWorkspaceBackup(parseBackup(content),key);
    await deleteSnapshot(profile.id,next.revision);
    await restoreRecoveredWorkspace(profile.id,recovered,key);
    const restored=await HistoryStore.openWithArchive(profile.id,recovered.snapshot,key);
    expect(restored.archive.favorites).toEqual(updated.favorites);
    expect(await restored.store.checkpoint()).toEqual(checkpoint);
    expect((await restored.store.append(digest,checkpoint.checkpoint,records,null)).manifest.records).toBe(3);
  });

  it.each(["resume", null])("round-trips every page and its %s checkpoint without exposing records or keys", async cursor => {
    const {key, snapshot, store, checkpoint} = await setup(cursor);
    const captured = await store.captureBackup();
    const content = await prepareWorkspaceBackup(profile, snapshot, key);
    expect(JSON.parse(content).version).toBe(3);
    for (const secret of ["Fictional private preview", "Fictional private history", digest, "keyHex", "resume"]) {
      expect(content).not.toContain(secret);
    }
    const portable = parseBackup(content);
    expect(portable.recovery).toBe(true);
    await expect(unseal(profile.id, portable.snapshot, key)).rejects.toThrow();
    const recovered = await openWorkspaceBackup(portable, key);
    expect(recovered.snapshot).toEqual(snapshot);
    expect(recovered.history).toEqual(captured.history);
    expect(recovered.archive).toEqual(archive);
    await deleteSnapshot(profile.id, snapshot.revision);
    await restoreRecoveredWorkspace(profile.id, recovered, key);
    const restored = await HistoryStore.open(profile.id, recovered.snapshot, key);
    expect(await restored.checkpoint()).toEqual(checkpoint);
    expect(await restored.page(0)).toEqual(records);
    expect(await restored.page(1)).toEqual(records);
    if (cursor) {
      expect((await restored.append(digest, checkpoint.checkpoint, records, null)).manifest.records).toBe(3);
    } else await expect(restored.append(digest, checkpoint.checkpoint, records, "again")).rejects.toThrow();
  });

  it("keeps the version-2 preview path and old backup recovery working", async () => {
    const {key, snapshot} = await setup();
    await deleteSnapshot(profile.id, snapshot.revision);
    await saveSnapshot(profile.id, snapshot, null);
    const content = await prepareWorkspaceBackup(profile, snapshot, key);
    expect(JSON.parse(content).version).toBe(2);
    expect((await openWorkspaceBackup(parseBackup(content), key)).history).toBeUndefined();
  });

  it("rejects wrong credentials, owner/header relabelling and version downgrade", async () => {
    const {key, snapshot} = await setup();
    const content = await prepareWorkspaceBackup(profile, snapshot, key);
    const wrong = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["decrypt"]);
    await expect(openWorkspaceBackup(parseBackup(content), wrong)).rejects.toThrow();
    for (const change of [
      (root: any) => { root.version = 2; },
      (root: any) => { root.profile.id = "fictional-other-owner"; },
      (root: any) => { root.snapshot.epoch = crypto.randomUUID(); },
      (root: any) => { root.snapshot.revision = crypto.randomUUID(); },
      (root: any) => { root.snapshot.credential = "passphrase"; },
      (root: any) => { root.snapshot.salt = btoa("0".repeat(16)); },
      (root: any) => { root.snapshot.ciphertext = (root.snapshot.ciphertext[0] === "A" ? "B" : "A") + root.snapshot.ciphertext.slice(1); },
    ]) {
      const edited = JSON.parse(content); change(edited);
      await expect(openWorkspaceBackup(parseBackup(JSON.stringify(edited)), key)).rejects.toThrow();
    }
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("rejects missing, duplicated, reordered, relabelled or damaged encrypted pages before restore", async () => {
    const {key, snapshot, store} = await setup();
    const captured = (await store.captureBackup()).history!;
    await deleteSnapshot(profile.id, snapshot.revision);
    for (const edit of [
      (bundle: HistoryBackup) => { bundle.pages.pop(); },
      (bundle: HistoryBackup) => { bundle.pages.push(bundle.pages[0]!); },
      (bundle: HistoryBackup) => { bundle.pages.reverse(); },
      (bundle: HistoryBackup) => { bundle.pages[0]!.owner = "fictional-other-owner"; },
      (bundle: HistoryBackup) => { bundle.pages[0]!.epoch = crypto.randomUUID(); },
      (bundle: HistoryBackup) => { bundle.pages[0]!.runId = crypto.randomUUID(); },
      (bundle: HistoryBackup) => { const bytes = new Uint8Array(bundle.pages[0]!.box.ciphertext); bytes[0] = bytes[0]! ^ 1; },
      (bundle: HistoryBackup) => { const bytes = new Uint8Array(bundle.head.box.ciphertext); bytes[0] = bytes[0]! ^ 1; },
    ]) {
      const altered = structuredClone(captured); edit(altered);
      await expect(HistoryStore.restoreBackup(profile.id, snapshot, key, altered)).rejects.toThrow();
      expect(await loadSnapshot(profile.id)).toBeNull();
      expect(await raw(HISTORY_HEADS)).toEqual([]);
      expect(await raw(HISTORY_PAGES)).toEqual([]);
    }
  });

  it("rolls the snapshot, head and first page back when a later page write fails", async () => {
    const {key, snapshot, store} = await setup();
    const captured = (await store.captureBackup()).history!;
    await deleteSnapshot(profile.id, snapshot.revision);
    const original = IDBObjectStore.prototype.add;
    const spy = vi.spyOn(IDBObjectStore.prototype, "add").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === HISTORY_PAGES && (args[0] as {index: number}).index === 1) {
        throw new DOMException("Fictional quota failure", "QuotaExceededError");
      }
      return original.apply(this, args);
    });
    try { await expect(HistoryStore.restoreBackup(profile.id, snapshot, key, captured)).rejects.toThrow("Fictional quota"); }
    finally { spy.mockRestore(); }
    expect(await loadSnapshot(profile.id)).toBeNull();
    expect(await raw(HISTORY_HEADS)).toEqual([]);
    expect(await raw(HISTORY_PAGES)).toEqual([]);
    await HistoryStore.restoreBackup(profile.id, snapshot, key, captured);
    expect((await (await HistoryStore.open(profile.id, snapshot, key)).page(1))).toEqual(records);
  });

  it.each(["head", "primary-key", "owner-index"])("refuses an occupied orphan destination (%s) without deleting it", async kind => {
    const {key, snapshot, store} = await setup();
    const bundle = (await store.captureBackup()).history!;
    await deleteSnapshot(profile.id, snapshot.revision);
    const db = await openVaultDatabase();
    const name = kind === "head" ? HISTORY_HEADS : HISTORY_PAGES;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(name, "readwrite");
      const owner = kind === "owner-index" ? "fictional-other-owner" : profile.id;
      tx.objectStore(name).put({owner: kind === "primary-key" ? "fictional-other-owner" : profile.id},
        kind === "head" ? profile.id : [owner, crypto.randomUUID(), 0]);
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    }); db.close();
    const before = await raw(name);
    await expect(HistoryStore.restoreBackup(profile.id, snapshot, key, bundle)).rejects.toThrow("already has saved data");
    expect(await raw(name)).toEqual(before);
    expect(await loadSnapshot(profile.id)).toBeNull();
  });

  it("rejects a capture if an appender changes the checkpoint while it is being authenticated", async () => {
    const {key, snapshot, store, checkpoint} = await setup();
    let append = true;
    const original = crypto.subtle.decrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (append) { append = false; await store.append(digest, checkpoint.checkpoint, records, "later"); }
      return result;
    });
    try { await expect(store.captureBackup()).rejects.toThrow("checkpoint changed"); }
    finally { spy.mockRestore(); }
    expect(await store.page(2)).toEqual(records);
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
    expect(key.extractable).toBe(false);
  });

  it("detects a competing commit between resume windows without capturing a full backup", async () => {
    const {store, checkpoint} = await setup();
    let point = checkpoint;
    for (let i = 2; i < 9; i++) point = await store.append(digest, point.checkpoint, records, String(i));
    const original = crypto.subtle.decrypt.bind(crypto.subtle);
    const capture = vi.spyOn(store, "captureBackup");
    let changed = false;
    const spy = vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      const result = await original(...args);
      const aad = (args[0] as AesGcmParams).additionalData;
      if (!changed && aad && new TextDecoder().decode(aad).includes("page/3")) {
        changed = true;
        point = await store.append(digest, point.checkpoint, records, "later");
      }
      return result;
    });
    try {
      await expect(store.verifyCheckpoint()).rejects.toThrow("checkpoint changed");
      expect(await store.verifyCheckpoint()).toEqual(point);
      expect(capture).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); capture.mockRestore(); }
  });

  it("never overwrites existing data and permits only one competing restore", async () => {
    const {key, snapshot, store} = await setup();
    const bundle = (await store.captureBackup()).history!;
    await expect(HistoryStore.restoreBackup(profile.id, snapshot, key, bundle)).rejects.toThrow("already has saved data");
    expect(await store.page(0)).toEqual(records);
    await deleteSnapshot(profile.id, snapshot.revision);
    const results = await Promise.allSettled([
      HistoryStore.restoreBackup(profile.id, snapshot, key, bundle),
      HistoryStore.restoreBackup(profile.id, snapshot, key, bundle),
    ]);
    expect(results.filter(value => value.status === "fulfilled")).toHaveLength(1);
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("retains the original data after cancelled export or cancelled restore", async () => {
    const {key, snapshot, store} = await setup();
    const bundle = (await store.captureBackup()).history!;
    await expect(prepareWorkspaceBackup(profile, snapshot, key, AbortSignal.abort())).rejects.toThrow();
    const controller = new AbortController();
    const original = crypto.subtle.encrypt.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      const result = await original(...args); controller.abort(); return result;
    });
    try { await expect(prepareWorkspaceBackup(profile, snapshot, key, controller.signal)).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await store.page(0)).toEqual(records);
    await deleteSnapshot(profile.id, snapshot.revision);
    await expect(HistoryStore.restoreBackup(profile.id, snapshot, key, bundle, AbortSignal.abort())).rejects.toThrow();
    expect(await loadSnapshot(profile.id)).toBeNull();
  });

  it("preserves encrypted pages and recovery after a PIN/passphrase rotation", async () => {
    const {key, snapshot, store} = await setup();
    const pages = (await store.captureBackup()).history!.pages;
    const newKey = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const next = await store.rotateCredentials(newKey, crypto.getRandomValues(new Uint8Array(16)), "passphrase");
    const content = await prepareWorkspaceBackup(profile, next, newKey);
    const recovered = await openWorkspaceBackup(parseBackup(content), newKey);
    expect(recovered.history!.pages).toEqual(pages);
    await expect(openWorkspaceBackup(parseBackup(content), key)).rejects.toThrow();
    await deleteSnapshot(profile.id, next.revision);
    await restoreRecoveredWorkspace(profile.id, recovered, newKey);
    expect(await (await HistoryStore.open(profile.id, next, newKey)).page(1)).toEqual(records);
    expect(snapshot.epoch).toBe(next.epoch);
  });

  it("fails closed on source mismatch, orphaned pages and stale handles", async () => {
    const {key, snapshot, store} = await setup();
    const changed = {...archive, sourceSha256: "b".repeat(64)};
    const next = await seal(profile.id, changed, key, snapshot.salt, snapshot.epoch);
    await saveSnapshot(profile.id, next, snapshot.revision);
    await expect(store.captureBackup()).rejects.toThrow();
    await expect(prepareWorkspaceBackup(profile, next, key)).rejects.toThrow("source fingerprints");
    // A headless orphan must not become a preview-only backup or be erased on restore.
    const db = await openVaultDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_HEADS, "readwrite"); tx.objectStore(HISTORY_HEADS).delete(profile.id);
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    }); db.close();
    await expect(prepareWorkspaceBackup(profile, next, key)).rejects.toThrow();
  });

  it("enforces recovery page and byte budgets without truncating the source", async () => {
    const {key, snapshot, store} = await setup();
    const bundle = (await store.captureBackup()).history!;
    await expect(HistoryStore.verifyBackup(profile.id, snapshot, key,
      {...bundle, pages: Array(MAX_HISTORY_BACKUP_PAGES + 1).fill(bundle.pages[0])})).rejects.toThrow("too large");
    await expect(HistoryStore.verifyBackup(profile.id, snapshot, key,
      {...bundle, head: {...bundle.head, box: {...bundle.head.box, ciphertext: new ArrayBuffer(MAX_HISTORY_BACKUP_BYTES)}}}))
      .rejects.toThrow("88 MiB");
    expect(await store.page(1)).toEqual(records);
  });
});
