import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { preparePreviewBackup } from "./preview-backup";
import { parseBackup } from "./backup";
import { HistoryStore } from "./history-store";
import { deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_DATABASE, VAULT_STORES } from "./vault-db";
import type { ImportedArchive } from "./social-model";
import { PROFILE_COLORS, type FamilyProfile } from "./profiles";

const profile: FamilyProfile = {id: "fictional-backup-owner", displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1};
const archive: ImportedArchive = {
  report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: [], formatHint: "JSON"},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0,
    jsonFilesRead: 0, htmlFilesRead: 0, filesSkipped: 0, warnings: ["Fictional private text"], formatHint: "JSON"},
};
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function setup(owner = profile.id) {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const snapshot = {...await seal(owner, archive, key, crypto.getRandomValues(new Uint8Array(16))), credential: "pin" as const};
  await saveSnapshot(owner, snapshot, null);
  return {key, snapshot, store: await HistoryStore.open(owner, snapshot, key)};
}

async function writeRaw(store: string, key: IDBValidKey, value: unknown) {
  const db = await openVaultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

describe("consistent preview backup capture", () => {
  it("exports the persisted encrypted snapshot, preserving its credential and generation", async () => {
    const {key, snapshot} = await setup();
    const contents = await preparePreviewBackup(profile, snapshot);
    expect(contents).not.toContain("Fictional private text");
    const restored = parseBackup(contents);
    expect(restored.profile).toEqual(profile);
    expect(restored.snapshot).toEqual(snapshot);
    expect(await unseal(profile.id, restored.snapshot, key)).toEqual(archive);
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("rejects stale revisions, different generations and deleted workspaces", async () => {
    const {key, snapshot} = await setup();
    await expect(preparePreviewBackup(profile, {...snapshot, epoch: crypto.randomUUID()})).rejects.toThrow("workspace changed");
    const next = await seal(profile.id, archive, key, snapshot.salt, snapshot.epoch);
    await saveSnapshot(profile.id, next, snapshot.revision);
    await expect(preparePreviewBackup(profile, snapshot)).rejects.toThrow("workspace changed");
    await deleteSnapshot(profile.id, next.revision);
    await expect(preparePreviewBackup(profile, next)).rejects.toThrow("workspace changed");
  });

  it.each(["resume-cursor", null])("refuses to omit an incomplete or completed history run (%s)", async cursor => {
    const {snapshot, store} = await setup();
    const checkpoint = await store.append("a".repeat(64), null,
      [{kind: "post", id: "fictional-post", value: {text: "Fictional history"}}], cursor);
    await expect(preparePreviewBackup(profile, snapshot)).rejects.toThrow("additional history");
    expect(await store.checkpoint()).toEqual(checkpoint);
    expect((await store.page(0))[0]!.value.text).toBe("Fictional history");
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("allows one owner's preview even when another owner has history", async () => {
    const {snapshot} = await setup();
    const other = await setup("fictional-other-owner");
    await other.store.append("b".repeat(64), null, [], null);
    expect(parseBackup(await preparePreviewBackup(profile, snapshot)).profile.id).toBe(profile.id);
  });

  it("rejects orphaned or mislabelled page keys and null checkpoint records", async () => {
    const {snapshot} = await setup();
    await writeRaw(HISTORY_HEADS, profile.id, null);
    await expect(preparePreviewBackup(profile, snapshot)).rejects.toThrow("additional history");
    // Start a clean database for each corruption shape; no manifest is needed to block omission.
    for (const [key, value] of [
      [[profile.id, crypto.randomUUID(), 0], {owner: "fictional-wrong-owner"}],
      [["fictional-wrong-owner", crypto.randomUUID(), 0], {owner: profile.id}],
    ] as const) {
      globalThis.indexedDB = new IDBFactory();
      const current = await setup();
      await writeRaw(HISTORY_PAGES, [...key], value);
      await expect(preparePreviewBackup(profile, current.snapshot)).rejects.toThrow("additional history");
    }
  });

  it("rejects cancellation before opening and during the transaction", async () => {
    const {snapshot} = await setup();
    await expect(preparePreviewBackup(profile, snapshot, AbortSignal.abort())).rejects.toThrow();
    const controller = new AbortController();
    const original = IDBObjectStore.prototype.getKey;
    const spy = vi.spyOn(IDBObjectStore.prototype, "getKey").mockImplementation(function(this: IDBObjectStore, query) {
      const request = original.call(this, query);
      request.addEventListener("success", () => controller.abort(), {once: true});
      return request;
    });
    try { await expect(preparePreviewBackup(profile, snapshot, controller.signal)).rejects.toThrow(); }
    finally { spy.mockRestore(); }
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("does not fall back to the in-memory snapshot when storage inspection fails", async () => {
    const {snapshot} = await setup();
    const spy = vi.spyOn(IDBObjectStore.prototype, "getKey").mockImplementation(() => {
      throw new DOMException("Fictional storage failure", "UnknownError");
    });
    try { await expect(preparePreviewBackup(profile, snapshot)).rejects.toThrow("Fictional storage failure"); }
    finally { spy.mockRestore(); }
    expect(await loadSnapshot(profile.id)).toEqual(snapshot);
  });

  it("waits for an already queued history writer rather than capturing a partial view", async () => {
    const {snapshot} = await setup();
    const db = await openVaultDatabase();
    const tx = db.transaction(VAULT_STORES, "readwrite");
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    tx.objectStore(HISTORY_HEADS).put({owner: profile.id}, profile.id);
    const backup = preparePreviewBackup(profile, snapshot);
    try { await expect(backup).rejects.toThrow("additional history"); await committed; }
    finally { db.close(); }
  });

  it("upgrades a legacy vault and backs up its original owner-bound ciphertext unchanged", async () => {
    const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const legacy: Snapshot = {revision: crypto.randomUUID(), credential: "passphrase", iv,
      salt: crypto.getRandomValues(new Uint8Array(16)), ciphertext: await crypto.subtle.encrypt({name: "AES-GCM", iv,
        additionalData: new TextEncoder().encode(VAULT_DATABASE + "/" + profile.id)}, key,
      new TextEncoder().encode(JSON.stringify(archive)))};
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(VAULT_DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SNAPSHOTS);
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction(SNAPSHOTS, "readwrite");
        tx.objectStore(SNAPSHOTS).put(legacy, profile.id);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      };
      request.onerror = () => reject(request.error);
    });
    const restored = parseBackup(await preparePreviewBackup(profile, legacy));
    expect(restored.snapshot).toEqual(legacy);
    expect(await unseal(profile.id, restored.snapshot, key)).toEqual(archive);
  });
});
