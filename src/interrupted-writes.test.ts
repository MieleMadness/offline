// Stops storage at every single write of each save, migration, restore and deletion.
import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {invoke} from "@tauri-apps/api/core";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {parseBackup, serializeBackup, validateRecoveredArchive} from "./backup";
import {prepareWorkspaceBackup} from "./history-backup";
import {HistoryStore} from "./history-store";
import {commitCatalogBackedChange, persistProfileCatalog, safeLoadProfiles} from "./profiles";
import {deleteSavedProfile, recoverInterruptedRestores} from "./recovery-stage";
import type {ImportedArchive} from "./social-model";
import {loadSnapshot, saveSnapshot, seal, unseal, type Snapshot} from "./vault";
import {HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_DATABASE} from "./vault-db";
import {backupFile, dump, edit, indexedArchive, newKey, newSalt, ownedBy, robin, sam, Storage, zip} from "./vault-test-support";
import {exportWorkspaceFile, recoverWorkspaceFile, selectBackupFile} from "./workspace-file";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
let storage: Storage;
function fresh() {
  globalThis.indexedDB = new IDBFactory();
  storage.values.clear();
  storage.restart();
}
beforeEach(() => {
  storage = new Storage();
  storage.install();
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("window", {localStorage: storage.local});
  vi.stubGlobal("navigator", {locks: {request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
  vi.mocked(invoke).mockImplementation(backupFile());
});
afterEach(() => { storage.uninstall(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const id = robin.id;
const row = (name: string) => [{kind: "post" as const, id: name, value: {text: "Fictional history " + name}}];
type Keys = Record<string, CryptoKey>;
async function sealed(archive: ImportedArchive, key: CryptoKey, epoch?: string, salt = newSalt()): Promise<Snapshot> {
  return {...await seal(id, archive, key, salt, epoch), credential: "pin"};
}
async function firstSave(archive: ImportedArchive, key: CryptoKey, pages = 0) {
  persistProfileCatalog([robin, sam], id);
  const snapshot = await sealed(archive, key);
  await saveSnapshot(id, snapshot, null, undefined, {indexWrite: true});
  const store = await HistoryStore.open(id, snapshot, key);
  let point = null;
  for (let i = 0; i < pages; i++) point = (await store.append(zip, point, row(String(i)), "after " + i)).checkpoint;
  return snapshot;
}
/** Everything a person can reach: which secret opens the profile, its content and every history page. */
async function contents(keys: Keys) {
  const snapshot = await loadSnapshot(id);
  if (!snapshot) {
    // Nothing may remain of a profile that cannot be opened.
    expect(ownedBy(id, await dump())).toStrictEqual({});
    return null;
  }
  const opened: string[] = [];
  let archive: ImportedArchive | undefined, history: unknown;
  for (const [name, key] of Object.entries(keys)) {
    try { archive = await unseal(id, snapshot, key); } catch { continue; }
    opened.push(name);
    const check: (value: unknown) => void = validateRecoveredArchive;
    check(archive);
    const store = await HistoryStore.open(id, snapshot, key);
    const verified = await store.verifyCheckpoint();
    // A backup reads the same rows and refuses missing or stray pages.
    await store.captureBackup();
    history = verified && {manifest: verified.manifest,
      pages: await Promise.all(Array.from({length: verified.manifest.pages}, (_, i) => store.page(i)))};
  }
  expect(opened).toHaveLength(1);
  return {secret: opened[0], archive, history};
}

interface Case {keys: Keys; run: () => Promise<unknown>}
/** Repeat one operation, stopping one write later each time, until it runs to the end. */
async function atEveryWrite(prepare: () => Promise<Case>, extra?: () => Promise<void>) {
  fresh();
  const whole = await prepare();
  const before = await contents(whole.keys);
  storage.stopAt(Infinity, "crash");
  await whole.run();
  const total = storage.writes, after = await contents(whole.keys);
  expect(after).not.toStrictEqual(before);
  const outcomes: string[] = [];
  for (const mode of ["crash", "full"] as const) for (let write = 0; write < total; write++) {
    const label = mode + " at write " + (write + 1) + " of " + total;
    fresh();
    const {keys, run} = await prepare();
    const stored = await dump(), start = await contents(keys);
    storage.stopAt(write, mode);
    await run().then(() => {}, () => {});
    expect(storage.failed, label).toBe(true);
    storage.restart();
    await recoverInterruptedRestores();
    const now = await contents(keys);
    // Compare with this run's own start, because each run has fresh random fixtures.
    const done = JSON.stringify(now) !== JSON.stringify(start);
    if (done) expect(now, label).toStrictEqual(after);
    else expect(await snapshots(), label).toStrictEqual(snapshots(stored));
    expect((await dump()).rows[HISTORY_HEADS + ' [0,"offline.pending.v1"]'], label).toBeUndefined();
    if (now) expect(safeLoadProfiles().some(p => p.id === id), label).toBe(true);
    await extra?.();
    if (!done) {
      // The same operation still succeeds afterwards.
      await run();
      expect(await contents(keys), label).toStrictEqual(after);
    }
    outcomes.push(mode + (done ? " new" : " old"));
  }
  return {total, outcomes};
}
function snapshots(from: Awaited<ReturnType<typeof dump>>): Record<string, unknown>;
function snapshots(): Promise<Record<string, unknown>>;
function snapshots(from?: Awaited<ReturnType<typeof dump>>) {
  const pick = ({rows}: {rows: Record<string, unknown>}) =>
    Object.fromEntries(Object.entries(rows).filter(([key]) => !key.includes("offline.restored")));
  return from ? pick(from) : dump().then(pick);
}

describe("an interruption at any write leaves the old or the new state", () => {
  it.each(["index save", "history page", "PIN change", "new ZIP"] as const)("during a %s", async kind => {
    const archive = await indexedArchive(1), other = await indexedArchive(4);
    const first = await newKey(), second = await newKey();
    const {total} = await atEveryWrite(async () => {
      const partial = {...archive, imageIndex: undefined};
      const snapshot = await firstSave(kind === "index save" ? partial : archive, first, 2);
      const store = await HistoryStore.open(id, snapshot, first);
      return {keys: {first, second}, run: async () => {
        if (kind === "index save") return saveSnapshot(id, await sealed(archive, first, snapshot.epoch, snapshot.salt),
          snapshot.revision, undefined, {indexWrite: true});
        if (kind === "history page") return store.append(zip, (await store.checkpoint())!.checkpoint, row("next"), null);
        if (kind === "PIN change") return store.rotateCredentials(second, newSalt(), "pin");
        return saveSnapshot(id, await sealed(other, second), snapshot.revision, undefined, {indexWrite: true});
      }};
    });
    expect(total).toBeGreaterThan(0);
  }, 60_000);

  it("during a first save", async () => {
    const archive = await indexedArchive(), key = await newKey();
    await atEveryWrite(async () => {
      persistProfileCatalog([robin, sam], id);
      return {keys: {key}, run: async () => saveSnapshot(id, await sealed(archive, key), null, undefined, {indexWrite: true})};
    });
  }, 60_000);

  it.each([2, 3, 6])("during a restore from backup version %i", async version => {
    const archive = await indexedArchive(), key = await newKey();
    const snapshot = await firstSave(archive, key, version === 2 ? 0 : 3);
    if (version === 6) await exportWorkspaceFile("fictional.offlinevault", robin, snapshot, key);
    const text = version === 2 ? serializeBackup(robin, snapshot) :
      version === 3 ? await prepareWorkspaceBackup(robin, snapshot, key) : "";
    await atEveryWrite(async () => {
      persistProfileCatalog([sam], sam.id);
      return {keys: {key}, run: async () => {
        const backup = version === 6 ? await selectBackupFile("fictional.offlinevault") : parseBackup(text);
        expect(backup.recoveryVersion ?? 2).toBe(version);
        const listed = safeLoadProfiles();
        const next = listed.some(p => p.id === id) ? listed : [...listed, robin];
        await recoverWorkspaceFile(backup, key, commit => commitCatalogBackedChange(listed, listed[0]!.id, next, id, commit));
      }};
    }, async () => { expect(safeLoadProfiles()).toContainEqual(sam); });
  }, 60_000);

  it("during a deletion", async () => {
    const archive = await indexedArchive(), key = await newKey();
    const {outcomes} = await atEveryWrite(async () => {
      await firstSave(archive, key, 3);
      return {keys: {key}, run: () => deleteSavedProfile(id, commit =>
        commitCatalogBackedChange([robin, sam], id, [sam], sam.id, commit))};
    }, async () => {
      // A profile is never listed without its data, or kept on disk without being listed.
      expect(safeLoadProfiles().some(p => p.id === id)).toBe(!!await loadSnapshot(id));
    });
    expect(new Set(outcomes)).toEqual(new Set(["crash old", "crash new", "full old"]));
  }, 60_000);

  it.each([1, 2])("during the upgrade from database schema %i", async version => {
    const archive = await indexedArchive(), key = await newKey();
    const snapshot = await firstSave(archive, key, version === 1 ? 0 : 2);
    const {rows} = await dump();
    const history = version === 1 ? null : (await (await HistoryStore.open(id, snapshot, key)).captureBackup()).history!;
    async function earlier() {
      fresh();
      storage.uninstall();
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(VAULT_DATABASE, version);
        request.onupgradeneeded = () => {
          request.result.createObjectStore(SNAPSHOTS);
          if (version === 1) return;
          request.result.createObjectStore(HISTORY_HEADS);
          request.result.createObjectStore(HISTORY_PAGES).createIndex("owner", "owner");
        };
        request.onsuccess = () => { request.result.close(); resolve(); };
        request.onerror = () => reject(request.error);
      });
      await edit(SNAPSHOTS, table => { table.put(snapshot, id); });
      if (history) {
        await edit(HISTORY_HEADS, table => { table.put(history.head, id); });
        await edit(HISTORY_PAGES, table => { for (const page of history.pages) table.put(page, [id, page.runId, page.index]); });
      }
      storage.install();
      return dump();
    }
    const kept = (all: Record<string, unknown>) => Object.fromEntries(Object.entries(all).filter(([name]) => !name.includes("offline.restored")));
    // Schema 2 already has every table, so only schema 1 has steps to interrupt.
    const steps = version === 1 ? 3 : 0;
    for (let write = 0; write <= steps; write++) {
      const before = await earlier();
      expect(before.version).toBe(version);
      expect(before.rows).toStrictEqual(kept(rows));
      storage.stopAt(write, "crash");
      const opened = await openVaultDatabase().then(db => { db.close(); return true; }, () => false);
      expect(opened).toBe(write === steps);
      expect(storage.failed).toBe(write < steps);
      storage.restart();
      expect(await dump()).toStrictEqual(write < steps ? before : {...before, version: 3});
      // The next start finishes the upgrade with the same ciphertext and vectors.
      expect(await contents({key})).toMatchObject({secret: "key", archive});
      expect(await dump()).toStrictEqual({...before, version: 3});
    }
  }, 60_000);
});
