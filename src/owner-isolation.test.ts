import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {invoke} from "@tauri-apps/api/core";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {parseBackup, serializeBackup} from "./backup";
import {prepareWorkspaceBackup} from "./history-backup";
import {HistoryStore, type HistoryBackup} from "./history-store";
import {persistProfileCatalog, type FamilyProfile} from "./profiles";
import {deleteSavedProfile, recoverInterruptedRestores} from "./recovery-stage";
import type {ImportedArchive} from "./social-model";
import {deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot} from "./vault";
import {HISTORY_HEADS, HISTORY_PAGES, SNAPSHOTS} from "./vault-db";
import {backupFile, dump, edit, indexedArchive, newKey, newSalt, read, robin, sam, Storage, zip} from "./vault-test-support";
import {exportWorkspaceFile, recoverWorkspaceFile, selectBackupFile} from "./workspace-file";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
let storage: Storage;
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  storage = new Storage();
  vi.stubGlobal("window", {localStorage: storage.local});
  vi.stubGlobal("navigator", {locks: {request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
  vi.mocked(invoke).mockImplementation(backupFile());
  persistProfileCatalog([robin, sam], robin.id);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const row = (text: string) => [{kind: "post" as const, id: "row", value: {text}}];
interface Saved {archive: ImportedArchive; snapshot: Snapshot; key: CryptoKey; history: HistoryBackup}
async function save(profile: FamilyProfile, seed: number, key: CryptoKey, salt: Uint8Array): Promise<Saved> {
  const archive = await indexedArchive(seed);
  const snapshot: Snapshot = {...await seal(profile.id, archive, key, salt), credential: "pin"};
  await saveSnapshot(profile.id, snapshot, null, undefined, {indexWrite: true});
  const store = await HistoryStore.open(profile.id, snapshot, key);
  await store.append(zip, null, row("Fictional " + profile.displayName), "resume");
  return {archive, snapshot, key, history: (await store.captureBackup()).history!};
}
/** Every way to read or change one saved profile. Returns the ones that were not refused. */
async function accepted(owner: string, key: CryptoKey) {
  const snapshot = (await loadSnapshot(owner))!;
  const profile = owner === robin.id ? robin : sam;
  const store = () => HistoryStore.open(owner, snapshot, key);
  const attempts: Record<string, () => Promise<unknown>> = {
    unlock: () => unseal(owner, snapshot, key),
    checkpoint: async () => (await store()).checkpoint(),
    page: async () => (await store()).page(0),
    verify: async () => (await store()).verifyCheckpoint(),
    capture: async () => (await store()).captureBackup(),
    backup: () => prepareWorkspaceBackup(profile, snapshot, key),
    file: () => exportWorkspaceFile("fictional.offlinevault", profile, snapshot, key),
    rotate: async () => (await store()).rotateCredentials(await newKey(), newSalt(), "pin"),
  };
  const passed: string[] = [];
  for (const [name, attempt] of Object.entries(attempts)) {
    const before = await dump();
    if (await attempt().then(() => true, () => false)) passed.push(name);
    else expect(await dump(), name).toStrictEqual(before);
  }
  return passed;
}

describe("records of one owner under another", () => {
  // The hardest case: both people chose the same PIN and hold the same key and ZIP.
  it.each(["snapshot", "relabelled head", "relabelled page", "whole profile"])("refuses a swapped %s and changes nothing", async kind => {
    const key = await newKey(), salt = newSalt();
    const a = await save(robin, 1, key, salt), b = await save(sam, 5, key, salt);
    const {head} = b.history, page = b.history.pages[0]!;
    // Give Sam's rows every visible label that Robin's rows carry.
    const epoch = a.snapshot.epoch!, runId = a.history.head.runId;
    if (kind === "snapshot") await edit(SNAPSHOTS, table => { table.put({...b.snapshot, epoch, revision: a.snapshot.revision}, robin.id); });
    if (kind === "relabelled head") await edit(HISTORY_HEADS, table => { table.put({...head, owner: robin.id, epoch, runId}, robin.id); });
    if (kind === "relabelled page") await edit(HISTORY_PAGES, table => { table.put({...page, owner: robin.id, epoch, runId}, [robin.id, runId, 0]); });
    if (kind === "whole profile") {
      await edit(SNAPSHOTS, table => { table.put(b.snapshot, robin.id); });
      await edit(HISTORY_HEADS, table => { table.put({...head, owner: robin.id}, robin.id); });
      await edit(HISTORY_PAGES, table => { table.put({...page, owner: robin.id}, [robin.id, head.runId, 0]); });
    }
    const written = await dump();
    const passed = await accepted(robin.id, key);
    // Only parts that never touch the foreign row may still work.
    // A PIN change rewraps the head and does not read pages, so it is tested last.
    expect(passed).toEqual(kind === "relabelled head" ? ["unlock"] :
      kind === "relabelled page" ? ["unlock", "checkpoint", "rotate"] : []);
    if (!passed.includes("rotate")) expect(await dump()).toStrictEqual(written);
    // Sam's own profile is intact.
    expect((await accepted(sam.id, key)).length).toBe(8);
  });

  it("refuses the other owner's key everywhere", async () => {
    const a = await save(robin, 1, await newKey(), newSalt()), b = await save(sam, 5, await newKey(), newSalt());
    const written = await dump();
    expect(await accepted(robin.id, b.key)).toEqual([]);
    expect(await accepted(sam.id, a.key)).toEqual([]);
    expect(await dump()).toStrictEqual(written);
  });

  it("refuses a removed or added generation label", async () => {
    const {snapshot, key} = await save(robin, 1, await newKey(), newSalt());
    const {epoch: _, ...legacy} = snapshot;
    await expect(unseal(robin.id, legacy, key)).rejects.toThrow();
    await expect(unseal(robin.id, {...snapshot, epoch: crypto.randomUUID()}, key)).rejects.toThrow();
  });
});

describe("a backup opened with the wrong key or for the wrong owner", () => {
  it.each([2, 3, 6])("writes nothing for version %i", async version => {
    const {snapshot, key} = await save(robin, 1, await newKey(), newSalt());
    if (version === 6) await exportWorkspaceFile("fictional.offlinevault", robin, snapshot, key);
    const text = version === 2 ? serializeBackup(robin, snapshot) : version === 3 ? await prepareWorkspaceBackup(robin, snapshot, key) : "";
    const backup = version === 6 ? await selectBackupFile("fictional.offlinevault") : parseBackup(text);
    globalThis.indexedDB = new IDBFactory();
    const saved = await save(sam, 5, await newKey(), newSalt());
    const written = await dump(), listed = new Map(storage.values);
    const publish = vi.fn(async (commit: () => Promise<void>) => commit());
    const stranger = {...robin, id: "fictional-owner-c"};
    for (const [target, secret] of [[backup, await newKey()], [backup, saved.key], [{...backup, profile: stranger}, key],
      [{...backup, profile: sam}, key]] as const) {
      await expect(recoverWorkspaceFile(target, secret, publish)).rejects.toThrow();
      expect(publish).not.toHaveBeenCalled();
      expect(await dump()).toStrictEqual(written);
      expect(storage.values).toStrictEqual(listed);
    }
    // The untouched backup still restores with its own key.
    await recoverWorkspaceFile(backup, key, publish);
    expect((await loadSnapshot(robin.id))!.ciphertext).toStrictEqual(snapshot.ciphertext);
  });
});

describe("late work from an earlier generation", () => {
  it.each(["replaced", "PIN changed", "deleted", "deleted and saved again"])("cannot save its index or page after the profile was %s", async change => {
    const key = await newKey(), salt = newSalt();
    const a = await save(robin, 1, key, salt);
    await save(sam, 5, await newKey(), newSalt());
    // Finished in memory, but not saved yet when the profile changes.
    const late: Snapshot = {...await seal(robin.id, await indexedArchive(9), key, salt, a.snapshot.epoch), credential: "pin"};
    const store = await HistoryStore.open(robin.id, a.snapshot, key);
    const point = (await store.checkpoint())!.checkpoint;
    if (change === "PIN changed") await store.rotateCredentials(await newKey(), newSalt(), "pin");
    else {
      if (change !== "replaced") await deleteSnapshot(robin.id, a.snapshot.revision);
      if (change !== "deleted") await saveSnapshot(robin.id, {...await seal(robin.id, a.archive, key, salt), credential: "pin"},
        change === "replaced" ? a.snapshot.revision : null);
    }
    const written = await dump();
    await expect(saveSnapshot(robin.id, late, a.snapshot.revision, undefined, {indexWrite: true})).rejects.toThrow();
    await expect(store.append(zip, point, row("late"), null)).rejects.toThrow();
    await expect(store.rotateCredentials(await newKey(), newSalt(), "pin")).rejects.toThrow();
    // Startup does not bring it back either.
    await recoverInterruptedRestores();
    expect(Object.keys((await dump()).rows)).toEqual(Object.keys(written.rows));
    expect((await loadSnapshot(robin.id))?.revision).not.toBe(late.revision);
    expect(await dump()).toStrictEqual(written);
  });

  it("does not remove a newer revision when an old deletion finishes late", async () => {
    const key = await newKey(), salt = newSalt();
    const {snapshot} = await save(robin, 1, key, salt);
    const newer: Snapshot = {...await seal(robin.id, await indexedArchive(2), key, salt, snapshot.epoch), credential: "pin"};
    await expect(deleteSavedProfile(robin.id, async commit => {
      await saveSnapshot(robin.id, newer, snapshot.revision);
      await commit();
    })).rejects.toThrow();
    expect(await loadSnapshot(robin.id)).toStrictEqual(newer);
    expect(await read(HISTORY_HEADS, robin.id)).toBeDefined();
  });
});
