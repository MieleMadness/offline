import "fake-indexeddb/auto";
import {IDBFactory, IDBObjectStore} from "fake-indexeddb";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {parseBackup, serializeBackup} from "./backup";
import {prepareWorkspaceBackup} from "./history-backup";
import {HistoryStore} from "./history-store";
import {ACTIVE_PROFILE_KEY, commitCatalogBackedChange, createProfile, persistProfileCatalog, PROFILE_STORAGE_KEY,
  safeActiveId, safeLoadProfiles, type FamilyProfile} from "./profiles";
import {deleteSavedProfile, recoverInterruptedRestores} from "./recovery-stage";
import type {ImportedArchive} from "./social-model";
import {deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot} from "./vault";
import {HISTORY_HEADS, openVaultDatabase, restoreReceipt, SNAPSHOTS} from "./vault-db";
import {recoverWorkspaceFile} from "./workspace-file";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const profile = createProfile([], "Fictional Robin", () => "fictional-owner-a", 1);
const other = createProfile([profile], "Fictional Sam", () => "fictional-owner-b", 2);
const owner = profile.id, source = "c".repeat(64);
const archive: ImportedArchive = {
  sourceSha256: source,
  report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0, displayedFiles: 0,
    entries: [], sections: [], formatHint: "JSON"},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0, jsonFilesRead: 0, htmlFilesRead: 0,
    filesSkipped: 0, warnings: [], formatHint: "JSON"},
};
let values: Map<string, string>;
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  values = new Map();
  vi.stubGlobal("window", {localStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  }});
  vi.stubGlobal("navigator", {locks: {request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const newKey = () => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
async function sealed(id = owner) {
  const key = await newKey();
  const snapshot: Snapshot = {...await seal(id, archive, key, crypto.getRandomValues(new Uint8Array(16))), credential: "pin"};
  return {key, snapshot};
}
/** The same order as the app: the list first, then the encrypted copy. */
async function firstSave() {
  persistProfileCatalog([profile], owner);
  const saved = await sealed();
  await saveSnapshot(owner, saved.snapshot, null);
  return saved;
}
async function receipt(id = owner, change?: (heads: IDBObjectStore) => void) {
  const db = await openVaultDatabase();
  try {
    return await new Promise<any>((resolve, reject) => {
      const tx = db.transaction(HISTORY_HEADS, "readwrite");
      const heads = tx.objectStore(HISTORY_HEADS);
      change?.(heads as unknown as IDBObjectStore);
      const row = heads.get(restoreReceipt(id));
      tx.oncomplete = () => resolve(row.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
/** Versions up to 0.79.0 kept no repair row for these saves. */
const removeReceipt = () => receipt(owner, heads => { heads.delete(restoreReceipt(owner)); });
/** Leave the mark of a deletion that stopped before the profile list changed. */
async function mark(row?: object) {
  let marked: unknown;
  await expect(deleteSavedProfile(owner, async () => { marked = await receipt(); throw Error("stopped"); })).rejects.toThrow("stopped");
  await receipt(owner, heads => { heads.put(row ?? marked, restoreReceipt(owner)); });
}
const lose = (left?: FamilyProfile) => {
  values.clear();
  if (left) persistProfileCatalog([left], left.id);
};
const remove = (before: FamilyProfile[], next: FamilyProfile[]) => deleteSavedProfile(owner, commit =>
  commitCatalogBackedChange(before, before[0]!.id, next, next[0]?.id ?? "", commit));

describe("a saved profile that left the profile list", () => {
  it.each(["first save", "preview restore", "history restore"] as const)("returns with its ID and ciphertext after a %s", async kind => {
    for (const left of [undefined, other]) {
      globalThis.indexedDB = new IDBFactory();
      values.clear();
      let {key, snapshot} = await firstSave();
      if (kind !== "first save") {
        let content = serializeBackup(profile, snapshot);
        if (kind === "history restore") {
          await (await HistoryStore.open(owner, snapshot, key)).append(source, null,
            [{kind: "post", id: "row", value: {text: "Fictional"}}], "resume");
          content = await prepareWorkspaceBackup(profile, snapshot, key);
          expect(JSON.parse(content).version).toBe(3);
        }
        await deleteSnapshot(owner, snapshot.revision);
        values.clear();
        await recoverWorkspaceFile(parseBackup(content), key, commit => commitCatalogBackedChange([], "", [profile], owner, commit));
      }
      lose(left);
      await recoverInterruptedRestores();
      expect(safeLoadProfiles()).toEqual(left ? [left, profile] : [profile]);
      expect(safeActiveId(safeLoadProfiles())).toBe(left?.id ?? owner);
      const saved = (await loadSnapshot(owner))!;
      expect(saved).toEqual(snapshot);
      expect(await unseal(owner, saved, key)).toEqual(archive);
      const list = values.get(PROFILE_STORAGE_KEY);
      await recoverInterruptedRestores();
      expect(values.get(PROFILE_STORAGE_KEY)).toBe(list);
    }
  });

  it("stores only the profile list fields, and nothing when the save fails", async () => {
    persistProfileCatalog([profile], owner);
    const {snapshot} = await sealed();
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("Fictional full device", "QuotaExceededError");
    });
    await expect(saveSnapshot(owner, snapshot, null)).rejects.toThrow();
    spy.mockRestore();
    expect(await receipt()).toBeUndefined();
    await saveSnapshot(owner, snapshot, null);
    expect(await receipt()).toEqual({profile});
  });

  it("keeps the row through a PIN change and a replaced archive, and uses the latest name", async () => {
    const {key, snapshot} = await firstSave();
    const pin = await newKey();
    const rotated = await (await HistoryStore.open(owner, snapshot, key))
      .rotateCredentials(pin, crypto.getRandomValues(new Uint8Array(16)), "pin");
    expect(await receipt()).toEqual({profile});
    const replaced = {...await seal(owner, archive, pin, rotated.salt), credential: "pin" as const};
    await saveSnapshot(owner, replaced, rotated.revision);
    expect(await receipt()).toEqual({profile});
    const renamed = {...profile, displayName: "Renamed"};
    persistProfileCatalog([renamed], owner);
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([renamed]);
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([renamed]);
    expect(await loadSnapshot(owner)).toEqual(replaced);
  });

  it("protects saves from earlier versions once they are listed at startup", async () => {
    const {snapshot} = await firstSave();
    await removeReceipt();
    await recoverInterruptedRestores();
    expect(await receipt()).toEqual({profile});
    lose(other);
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([other, profile]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });

  it("uses a neutral name for an earlier save only when the whole list is gone", async () => {
    const {snapshot} = await firstSave();
    await removeReceipt();
    // An earlier version also leaves this state when a deletion is interrupted.
    lose(other);
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([other]);
    values.set(PROFILE_STORAGE_KEY, "[]");
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toMatchObject([{id: owner, displayName: "Recovered profile"}]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });

  it("never replaces a malformed or blocked list, and keeps the 20-profile limit", async () => {
    const {snapshot} = await firstSave();
    values.set(PROFILE_STORAGE_KEY, "{corrupt");
    await expect(recoverInterruptedRestores()).rejects.toThrow(/damaged/);
    expect(values.get(PROFILE_STORAGE_KEY)).toBe("{corrupt");
    await removeReceipt();
    await recoverInterruptedRestores();
    expect(values.get(PROFILE_STORAGE_KEY)).toBe("{corrupt");
    values.clear();
    const full = Array.from({length: 20}, (_, i) => ({...other, id: "fictional-full-" + i, displayName: "Fictional " + i}));
    persistProfileCatalog(full, full[7]!.id);
    await receipt(owner, heads => { heads.put({profile}, restoreReceipt(owner)); });
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual(full);
    expect(values.get(ACTIVE_PROFILE_KEY)).toBe(full[7]!.id);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });
});

describe("a deliberately deleted profile", () => {
  it("does not return and leaves no repair row", async () => {
    await firstSave();
    await remove([profile], []);
    expect(await receipt()).toBeUndefined();
    for (const left of [undefined, other]) {
      lose(left);
      await recoverInterruptedRestores();
      expect(safeLoadProfiles()).toEqual(left ? [left] : []);
    }
  });

  it.each([[[other]], [[]]])("finishes at startup when the app stops after the list changed, before the deletion commits (%#)", async (left: FamilyProfile[]) => {
    await firstSave();
    if (left.length) persistProfileCatalog([profile, other], owner);
    // Startup runs here in place of the commit, as after a sudden exit.
    await expect(deleteSavedProfile(owner, async () => {
      persistProfileCatalog(left, left[0]?.id ?? "");
      await recoverInterruptedRestores();
      expect(safeLoadProfiles()).toEqual(left);
      expect(await loadSnapshot(owner)).toBeNull();
      throw Error("stopped");
    })).rejects.toThrow("stopped");
    expect(await receipt()).toBeUndefined();
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([]);
  });

  it("finishes after another profile was renamed", async () => {
    await firstSave();
    persistProfileCatalog([profile, other], owner);
    await mark();
    persistProfileCatalog([{...other, displayName: "Fictional Renamed"}], other.id);
    await recoverInterruptedRestores();
    expect(await loadSnapshot(owner)).toBeNull();
    expect(safeLoadProfiles()).toEqual([{...other, displayName: "Fictional Renamed"}]);
  });

  // Each list below fails to show that the deletion got past its mark.
  it.each(["lost", "started again", "mark without a list"] as const)("keeps the data under a neutral name when the list is unclear: %s", async kind => {
    const {key, snapshot} = await firstSave();
    await mark(kind === "mark without a list" ? {deleting: snapshot.revision} : undefined);
    expect(JSON.stringify(await receipt())).not.toContain(profile.displayName);
    if (kind === "mark without a list") values.set(PROFILE_STORAGE_KEY, "[]");
    else lose(kind === "started again" ? other : undefined);
    await recoverInterruptedRestores();
    const kept = kind === "started again" ? [other] : [];
    const listed = safeLoadProfiles();
    expect(listed).toHaveLength(kept.length + 1);
    expect(listed).toMatchObject([...kept, {id: owner, displayName: "Recovered profile"}]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    expect(await unseal(owner, (await loadSnapshot(owner))!, key)).toEqual(archive);
    // The old confirmation is gone, even if the list is lost again.
    expect(await receipt()).toEqual({profile: listed.at(-1)});
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([listed.at(-1)]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    // A new confirmation deletes it as usual.
    await remove(safeLoadProfiles(), []);
    expect(await loadSnapshot(owner)).toBeNull();
    expect(await receipt()).toBeUndefined();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([]);
  });

  it("keeps the data and its mark while the list is damaged, blocked, full or cannot be written", async () => {
    const {snapshot} = await firstSave();
    await mark();
    const marked = await receipt();
    const unchanged = async () => {
      expect(await loadSnapshot(owner)).toEqual(snapshot);
      expect(await receipt()).toEqual(marked);
    };
    for (const raw of ["{corrupt", "", "{}", JSON.stringify([other, {id: owner}])]) {
      values.set(PROFILE_STORAGE_KEY, raw);
      await recoverInterruptedRestores();
      expect(values.get(PROFILE_STORAGE_KEY)).toBe(raw);
      await unchanged();
    }
    const local = window.localStorage;
    vi.spyOn(local, "getItem").mockImplementation(() => { throw new DOMException("Fictional block", "SecurityError"); });
    await recoverInterruptedRestores();
    vi.mocked(local.getItem).mockRestore();
    await unchanged();
    values.clear();
    vi.spyOn(local, "setItem").mockImplementation(() => { throw new DOMException("Fictional full device", "QuotaExceededError"); });
    await expect(recoverInterruptedRestores()).rejects.toThrow();
    vi.mocked(local.setItem).mockRestore();
    await unchanged();
    const full = Array.from({length: 20}, (_, i) => ({...other, id: "fictional-full-" + i, displayName: "Fictional " + i}));
    persistProfileCatalog(full, full[0]!.id);
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual(full);
    await unchanged();
    // It is listed once there is room.
    persistProfileCatalog(full.slice(1), full[1]!.id);
    await recoverInterruptedRestores();
    expect(safeLoadProfiles().at(-1)).toMatchObject({id: owner, displayName: "Recovered profile"});
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });

  it("leaves another owner's rows and name alone when the list is lost", async () => {
    const {snapshot} = await firstSave();
    persistProfileCatalog([profile, other], owner);
    const second = await sealed(other.id);
    await saveSnapshot(other.id, second.snapshot, null);
    await mark();
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toMatchObject([other, {id: owner, displayName: "Recovered profile"}]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    expect(await loadSnapshot(other.id)).toEqual(second.snapshot);
    expect(await receipt(other.id)).toEqual({profile: other});
    await expect(unseal(owner, (await loadSnapshot(owner))!, second.key)).rejects.toThrow();
  });

  it("leaves no name behind when an earlier version removed only the encrypted copy", async () => {
    await firstSave();
    const db = await openVaultDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOTS, "readwrite");
      tx.objectStore(SNAPSHOTS).delete(owner);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    lose(other);
    expect(await receipt()).toBeDefined();
    await recoverInterruptedRestores();
    expect(await receipt()).toBeUndefined();
    expect(safeLoadProfiles()).toEqual([other]);
  });

  it("keeps a profile that is still listed, and data saved after the deletion was confirmed", async () => {
    const {key, snapshot} = await firstSave();
    await expect(deleteSavedProfile(owner, async () => {
      await recoverInterruptedRestores();
      expect(await receipt()).toEqual({profile});
      throw Error("stopped");
    })).rejects.toThrow("stopped");
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    const newer = await seal(owner, archive, key, snapshot.salt, snapshot.epoch);
    await expect(deleteSavedProfile(owner, async commit => {
      persistProfileCatalog([other], other.id, undefined, [profile]);
      await saveSnapshot(owner, newer, snapshot.revision);
      await recoverInterruptedRestores();
      expect(await loadSnapshot(owner)).toEqual(newer);
      await commit();
    })).rejects.toThrow();
    expect(await loadSnapshot(owner)).toEqual(newer);
  });

  it("stays recoverable when the deletion fails", async () => {
    const {snapshot} = await firstSave();
    const original = IDBObjectStore.prototype.delete;
    const spy = vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === SNAPSHOTS) throw new DOMException("Fictional failure", "UnknownError");
      return original.apply(this, args);
    });
    await expect(remove([profile], [])).rejects.toThrow();
    spy.mockRestore();
    expect(safeLoadProfiles()).toEqual([profile]);
    expect(await receipt()).toEqual({profile});
    lose();
    await recoverInterruptedRestores();
    expect(safeLoadProfiles()).toEqual([profile]);
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });
});
