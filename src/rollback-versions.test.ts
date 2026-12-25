// Reads and writes one profile with the real code of earlier versions, then with this code.
// The earlier source stays outside the repository. To run these tests, extract each revision:
//   git archive 0b6080d src models | tar -x -C <folder>/0.79.0
//   git archive f27f4d5 src models | tar -x -C <folder>/0.37.0
//   git archive 6567687 src models | tar -x -C <folder>/0.32.0
//   git archive d4e731b src models | tar -x -C <folder>/0.20.0
// and set OFFLINE_ROLLBACK_SRC to <folder>. Without it they are skipped.
import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {invoke} from "@tauri-apps/api/core";
import {join} from "node:path";
import {build} from "vite";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import * as currentBackup from "./backup";
import * as currentHistoryBackup from "./history-backup";
import * as currentHistory from "./history-store";
import {unpackImageVector} from "./image-checkpoints";
import {searchNativePhotos} from "./native-photo-search";
import * as currentProfiles from "./profiles";
import * as currentRecovery from "./recovery-stage";
import type {ImportedArchive} from "./social-model";
import * as currentCheckpoints from "./text-checkpoints";
import * as currentText from "./text-index";
import * as currentVault from "./vault";
import * as currentDatabase from "./vault-db";
import {backupFile, dump, indexedArchive, model, newKey, newSalt, ownedBy, robin, sam, Storage, vector, zip} from "./vault-test-support";
import * as currentFile from "./workspace-file";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const folder = process.env.OFFLINE_ROLLBACK_SRC;
const current = {backup: currentBackup, historyBackup: currentHistoryBackup, history: currentHistory, profiles: currentProfiles,
  recovery: currentRecovery, checkpoints: currentCheckpoints, text: currentText, vault: currentVault, database: currentDatabase, file: currentFile};
type Version = typeof current;

/** Bundle the untouched source of one version. Only the desktop bridge is replaced. */
async function earlier(version: string, modules: Partial<Record<keyof Version, string>>): Promise<Version> {
  const root = join(folder!, version, "src").replaceAll("\\", "/");
  const entry = Object.entries(modules).map(([name, file]) => `export * as ${name} from "${root}/${file}.ts";`).join("\n");
  const result = await build({configFile: false, logLevel: "error", plugins: [{name: "earlier-version", enforce: "pre",
    resolveId: id => id.endsWith("entry.js") ? "\0entry.js" : id === "@tauri-apps/api/core" ? "\0" + id : undefined,
    load: id => id === "\0entry.js" ? entry : id === "\0@tauri-apps/api/core" ?
      "export const invoke = (...args) => globalThis.fictionalInvoke(...args);" : undefined,
  }], build: {write: false, minify: false, target: "es2022", lib: {entry: "entry.js", formats: ["es"]},
    rollupOptions: {output: {inlineDynamicImports: true}}}});
  const output = (Array.isArray(result) ? result : [result]).flatMap(item => "output" in item ? item.output : []);
  const chunk = output.find(item => item.type === "chunk")!;
  return import(/* @vite-ignore */ "data:text/javascript;base64," + Buffer.from((chunk as {code: string}).code).toString("base64"));
}
const all = {backup: "backup", historyBackup: "history-backup", history: "history-store", profiles: "profiles",
  checkpoints: "text-checkpoints", text: "text-index", vault: "vault", database: "vault-db"};
const files = {...all, recovery: "recovery-stage", file: "workspace-file"};

let storage: Storage;
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  storage = new Storage();
  vi.stubGlobal("window", {localStorage: storage.local});
  vi.stubGlobal("navigator", {locks: {request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
  const host = backupFile();
  vi.mocked(invoke).mockImplementation(host);
  vi.stubGlobal("fictionalInvoke", host);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const row = (id: string) => [{kind: "post" as const, id, value: {text: "Fictional history " + id}}];
interface Saved {archive: ImportedArchive; key: CryptoKey; snapshot: currentVault.Snapshot}
async function save(app: Version, profile = robin, seed = 1): Promise<Saved> {
  const archive = await indexedArchive(seed), key = await newKey();
  const listed = app.profiles.safeLoadProfiles();
  app.profiles.persistProfileCatalog([...listed, profile], profile.id, undefined, listed);
  const snapshot = {...await app.vault.seal(profile.id, archive, key, newSalt()), credential: "pin" as const};
  await app.vault.saveSnapshot(profile.id, snapshot, null, undefined, {indexWrite: true});
  await (await app.history.HistoryStore.open(profile.id, snapshot, key)).append(zip, null, row("one"), "resume");
  return {archive, key, snapshot};
}
async function open(app: Version, saved: Saved, profile = robin) {
  const snapshot = (await app.vault.loadSnapshot(profile.id))!;
  const archive = await app.vault.unseal(profile.id, snapshot, saved.key);
  const validate: (value: unknown) => void = app.backup.validateRecoveredArchive;
  validate(archive);
  return {snapshot, archive, store: await app.history.HistoryStore.open(profile.id, snapshot, saved.key)};
}
/** Labels, sizes and every stored byte of both 768-value indexes. */
async function sameVectors(app: Version, actual: ImportedArchive, expected: ImportedArchive) {
  expect(actual.textIndex).toStrictEqual(expected.textIndex);
  expect(actual.imageIndex).toStrictEqual(expected.imageIndex);
  expect(actual.textIndex).toMatchObject({dimensions: 768, modelRevision: model});
  expect(actual.imageIndex!.modelRevision).toBe(model);
  expect(unpackImageVector(actual.imageIndex!.slots[0]!)).toStrictEqual(vector(11));
  // The search code of that version accepts the index and has nothing to rebuild.
  const chunks = app.text.textChunks(actual);
  expect(app.text.validIndex(actual.textIndex, await app.text.fingerprint(chunks), model, chunks.length)).toBe(true);
  expect(await app.checkpoints.buildTextIndex({archive: actual, chunks, revision: model, active: () => true, pause: () => false,
    progress: () => {}, embed: async () => { throw Error("Rebuilt a complete index"); },
    save: async () => { throw Error("Saved a complete index again"); }})).toBe("current");
}

describe.skipIf(!folder)("a profile shared with an earlier version", () => {
  // 0.79.0: the last release line before the native worker was merged.
  // 0.37.0: the oldest index code on database schema 3, before saved photo vectors existed.
  it.each([["0.79.0", files], ["0.37.0", all]] as const)("keeps its 768-value vectors through %s and back", async (version, modules) => {
    const old = await earlier(version, modules);
    const a = await save(current), b = await save(current, sam, 5);
    const written = await dump();

    // Roll back. Startup and opening change no byte, in either profile.
    if (old.recovery) await old.recovery.recoverInterruptedRestores();
    expect(old.profiles.safeLoadProfiles()).toStrictEqual([robin, sam]);
    const opened = await open(old, a);
    expect(opened.archive).toStrictEqual(a.archive);
    await sameVectors(old, opened.archive, a.archive);
    expect(await opened.store.page(0)).toStrictEqual(row("one"));
    await expect(open(old, a, sam)).rejects.toThrow();
    expect(await dump()).toStrictEqual(written);

    // The earlier version saves a change, imports another page and renames the profile.
    const favorites = {sourceSha256: zip, items: []};
    const next = {...await old.vault.seal(robin.id, {...opened.archive, favorites}, a.key, opened.snapshot.salt, opened.snapshot.epoch),
      credential: "pin" as const};
    await old.vault.saveSnapshot(robin.id, next, opened.snapshot.revision, undefined, {indexWrite: true});
    const store = await old.history.HistoryStore.open(robin.id, next, a.key);
    await store.append(zip, (await store.checkpoint())!.checkpoint, row("two"), null);
    old.profiles.persistProfileCatalog(old.profiles.renameFamilyProfile([robin, sam], robin.id, "Fictional Renamed"), robin.id);

    // Upgrade again.
    await current.recovery.recoverInterruptedRestores();
    expect(storage.names()).toStrictEqual(["Fictional Renamed", "Fictional Sam"]);
    const again = await open(current, a);
    expect(again.snapshot).toStrictEqual(next);
    expect(again.archive).toStrictEqual({...a.archive, favorites});
    await sameVectors(current, again.archive, a.archive);
    expect(await again.store.page(1)).toStrictEqual(row("two"));
    expect((await again.store.verifyCheckpoint())?.manifest).toMatchObject({pages: 2, completed: true});
    // Sam's rows were never rewritten.
    expect(ownedBy(sam.id, await dump())).toStrictEqual(ownedBy(sam.id, written));
    expect((await open(current, b, sam)).archive).toStrictEqual(b.archive);
  }, 30_000);

  it("keeps vectors and ciphertext across native on, native off, 0.79.0 and native on again", async () => {
    const old = await earlier("0.79.0", files);
    const saved = await save(current);
    const written = await dump();
    const native = async () => {
      vi.mocked(invoke).mockImplementation(async (_, args) => (args as {request: {kind: string}}).request.kind === "reserve" ?
        {kind: "reserved", id: "job"} : {kind: "complete", matches: [{id: "photos/1.png", reason: "Visual similarity 0.78"}], skipped: 0});
      expect((await searchNativePhotos("token", "lake", () => false, () => {})).matches).toHaveLength(1);
    };
    for (const step of ["native", current, old, "native", current] as const) {
      if (step === "native") await native();
      else {
        await step.recovery.recoverInterruptedRestores();
        await sameVectors(step, (await open(step, saved)).archive, saved.archive);
      }
      expect(await dump()).toStrictEqual(written);
    }
  }, 30_000);

  it.each([["current", "0.79.0"], ["0.79.0", "current"]])("restores a backup written by %s in %s with the same ciphertext", async (from, to) => {
    const old = await earlier("0.79.0", files);
    const [writer, reader] = from === "current" ? [current, old] : [old, current];
    expect(to).not.toBe(from);
    // One plain preview, one history backup and one streamed backup.
    for (const kind of ["preview", "history", "stream"]) {
      globalThis.indexedDB = new IDBFactory();
      storage.values.clear();
      const saved = await save(writer);
      const {snapshot} = await open(writer, saved);
      const before = await dump();
      let restore: () => Promise<void>;
      if (kind === "stream") {
        // History without a reader receipt is always exported as a stream.
        await writer.file.exportWorkspaceFile("fictional.offlinevault", robin, snapshot, saved.key);
        const backup = await reader.file.selectBackupFile("fictional.offlinevault");
        expect(backup.recoveryVersion).toBe(6);
        restore = () => reader.file.recoverWorkspaceFile(backup, saved.key, commit => commit());
      } else {
        const text = kind === "preview" ? writer.backup.serializeBackup(robin, snapshot) :
          await writer.historyBackup.prepareWorkspaceBackup(robin, snapshot, saved.key);
        const recovered = await reader.historyBackup.openWorkspaceBackup(reader.backup.parseBackup(text), saved.key);
        restore = () => reader.historyBackup.restoreRecoveredWorkspace(robin.id, recovered, saved.key);
      }
      globalThis.indexedDB = new IDBFactory();
      await restore();
      const after = await dump();
      const stored = (rows: Record<string, unknown>) => Object.fromEntries(Object.entries(rows)
        .filter(([name]) => !name.includes("offline.restored") && (kind !== "preview" || name.startsWith("snapshots"))));
      expect(stored(after.rows)).toStrictEqual(stored(before.rows));
      await sameVectors(current, (await open(current, saved)).archive, saved.archive);
    }
  }, 30_000);

  // Schema 2 ended with 0.32.0 and schema 1 with 0.20.0.
  it.each(["0.32.0", "0.20.0"])("%s refuses the newer database and changes nothing", async version => {
    const old = await earlier(version, {vault: "vault", profiles: "profiles"});
    const saved = await save(current);
    const written = await dump();
    const {snapshot} = saved;
    for (const attempt of [() => old.vault.loadSnapshot(robin.id), () => old.vault.saveSnapshot(robin.id, snapshot, snapshot.revision),
      () => old.vault.saveSnapshot(robin.id, snapshot, null)]) {
      await expect(attempt()).rejects.toMatchObject({name: "VersionError"});
      expect(await dump()).toStrictEqual(written);
    }
    // The list is separate storage. That version still reads it and leaves the profile alone.
    expect(old.profiles.safeLoadProfiles()).toStrictEqual([robin]);
    await sameVectors(current, (await open(current, saved)).archive, saved.archive);
  }, 30_000);

  it.each([["0.79.0", files], ["0.37.0", all]] as const)("loses no data when %s stops in the middle of a deletion", async (version, modules) => {
    const old = await earlier(version, modules);
    const saved = await save(current);
    await save(current, sam, 5);
    // Earlier versions shorten the list first and leave no mark that a deletion was confirmed.
    old.profiles.persistProfileCatalog([sam], sam.id);
    await current.recovery.recoverInterruptedRestores();
    // The profile is listed again. It stays encrypted, and the person can delete it again.
    expect(storage.names()).toStrictEqual(["Fictional Sam", "Fictional Robin"]);
    await sameVectors(current, (await open(current, saved)).archive, saved.archive);
  }, 30_000);

  it.each([
    ["0.79.0", "lost"], ["0.79.0", "started again"], ["0.37.0", "lost"], ["0.37.0", "started again"],
  ])("keeps a profile whose deletion stopped at its mark, was opened in %s, and whose list was then %s", async (version, list) => {
    const old = await earlier(version, version === "0.79.0" ? files : all);
    const saved = await save(current);
    // The app stops right after the mark: nothing else is written until the next start.
    storage.install();
    try {
      storage.stopAt(1, "crash");
      await expect(current.recovery.deleteSavedProfile(robin.id, commit =>
        current.profiles.commitCatalogBackedChange([robin], robin.id, [], "", commit))).rejects.toThrow();
      expect(storage.failed).toBe(true);
    } finally { storage.restart(); storage.uninstall(); }
    const marked = await dump();
    expect(JSON.stringify(marked.rows)).toContain('"deleting"');
    // The earlier version still lists and opens the profile, and never clears the mark.
    if (old.recovery) await old.recovery.recoverInterruptedRestores();
    expect(old.profiles.safeLoadProfiles()).toStrictEqual([robin]);
    await sameVectors(old, (await open(old, saved)).archive, saved.archive);
    expect(await dump()).toStrictEqual(marked);
    storage.values.clear();
    if (list === "started again") old.profiles.persistProfileCatalog([sam], sam.id);

    await current.recovery.recoverInterruptedRestores();
    expect(storage.names()).toStrictEqual([...(list === "lost" ? [] : ["Fictional Sam"]), "Recovered profile"]);
    await sameVectors(current, (await open(current, saved)).archive, saved.archive);
    const snapshots = (rows: Record<string, unknown>) => Object.entries(rows).filter(([name]) => !name.includes("offline.restored"));
    expect(snapshots((await dump()).rows)).toStrictEqual(snapshots(marked.rows));
    expect(JSON.stringify((await dump()).rows)).not.toContain('"deleting"');
  }, 30_000);

  it.each([["0.79.0", files], ["0.37.0", all]] as const)("keeps no name of a profile that %s deleted", async (version, modules) => {
    const old = await earlier(version, modules);
    const {snapshot} = await save(current);
    await save(current, sam, 5);
    const kept = ownedBy(sam.id, await dump());
    old.profiles.persistProfileCatalog([sam], sam.id);
    await old.vault.deleteSnapshot(robin.id, snapshot.revision);
    await current.recovery.recoverInterruptedRestores();
    expect(storage.names()).toStrictEqual(["Fictional Sam"]);
    expect((await dump()).rows).toStrictEqual(kept);
  }, 30_000);
});
