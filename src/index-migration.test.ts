import "fake-indexeddb/auto";
import {IDBFactory, IDBObjectStore} from "fake-indexeddb";
import {invoke} from "@tauri-apps/api/core";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {parseBackup, serializeBackup, validateRecoveredArchive} from "./backup";
import {embeddedModelRevision, type EmbeddedBundle} from "./embedded-ai";
import {searchBundledPhotos} from "./embedded-photo-search";
import {aad, openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace} from "./history-backup";
import {packHistory} from "./history-frames";
import {HISTORY_READER_REVISION} from "./history-receipt";
import {HistoryStore, type HistoryBackup} from "./history-store";
import {packImageVector, unpackImageVector, validateImageIndex} from "./image-checkpoints";
import {searchNativePhotos} from "./native-photo-search";
import {createProfile} from "./profiles";
import type {ImportedArchive} from "./social-model";
import {buildTextIndex, type SaveIndex} from "./text-checkpoints";
import {fingerprint, searchIndex, textChunks, validIndex} from "./text-index";
import {deleteSnapshot, deriveKey, loadSnapshot, saveSnapshot, seal, unseal, type Snapshot} from "./vault";
import {HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_DATABASE} from "./vault-db";
import {exportWorkspaceFile, recoverWorkspaceFile, selectBackupFile} from "./workspace-file";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
// The packaged model's boundary. Text and photos share one 768-value space.
vi.mock("@mediapipe/tasks-retrieval", () => ({
  FilesetResolver: {forRetrievalTasks: async () => ({})},
  UniversalEmbedder: {createFromOptions: async () => ({
    embedText: async (text: string) => ({embeddings: [{floatEmbedding: Float32Array.from(vector(text.length % 7 + 1, 1))}]}),
    embedImage: async (bytes: Uint8Array) => ({embeddings: [{floatEmbedding: Float32Array.from(vector(1, bytes[15]!))}]}),
  })},
}));

const source = "a".repeat(64), token = "fictional-token";
const profile = createProfile([], "Fictional Robin", () => "fictional-owner-a", 1);
const other = createProfile([profile], "Fictional Sam", () => "fictional-owner-b", 2);
const owner = profile.id;
const bundle: EmbeddedBundle = {
  schemaVersion: 1, status: "reviewed-and-pinned", modelId: "google/embeddinggemma-2",
  modelVariant: "text-vision-440m", sdkVersion: "1.2.2", upstreamRevision: "a".repeat(40),
  modelSha256: "b".repeat(64), modelBytes: 380_000_000,
  wasmFiles: [{name: "fictional.wasm", bytes: 1234, sha256: "c".repeat(64)}],
};
const revision = embeddedModelRevision(bundle);
const photos = [1, 2, 3].map(i => ({path: "photos/" + i + ".png", kind: "png", zipIndex: i}));
const png = (last: number) => btoa(String.fromCharCode(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 0, 0, 0, last));
function vector(x: number, y: number, size = 768) { return [x, y, ...Array<number>(size - 2).fill(0.25)]; }

let imageReads: number, file: string[];
const nativeMatch = {id: photos[0]!.path, reason: "Visual similarity 0.78"};
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("document", {baseURI: "http://localhost/"});
  vi.stubGlobal("navigator", {locks: {request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
  imageReads = 0;
  file = [];
  let pending: string[] | null = null, index = 0;
  const size = (text: string) => new TextEncoder().encode(text).length;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const input = args as Record<string, any>;
    if (command === "list_archive_photos") return {entries: photos, total: photos.length, offset: 0};
    if (command === "read_archive_ai_image") { imageReads++; return {mime: "image/png", data: png(input.index)}; }
    if (command === "native_photo_search") {
      return input.request.kind === "reserve" ? {kind: "reserved", id: "job"} :
        {kind: "complete", matches: [nativeMatch], skipped: 0};
    }
    if (command === "start_backup_transfer") {
      index = 0;
      pending = input.stream ? [] : null;
      return ["transfer", input.stream ? 528 * 1024 * 1024 : size(file.join("")), true];
    }
    if (command === "transfer_backup_chunk") {
      if (pending && input.chunk) { pending.push(input.chunk); return [input.offset + size(input.chunk), ""]; }
      const row = file[index++]!;
      return [input.offset + size(row), row];
    }
    if (command !== "end_backup_transfer") throw Error("Unexpected command " + command);
    if (input.commit && pending) file = pending;
    pending = null;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function preview(): ImportedArchive {
  return {
    sourceSha256: source,
    report: {archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 200,
      displayedFiles: 0, entries: [], sections: []},
    social: {posts: Array.from({length: 18}, (_, i) => ({id: String(i), timestamp: null, author: null,
      text: "Fictional row " + "x".repeat(i), sourcePath: "posts.json", mediaCount: 0})),
      conversations: [], dataCategories: [], filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0, filesSkipped: 0,
      formatHint: "JSON", warnings: []},
  };
}
const newKey = () => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
const newSalt = () => crypto.getRandomValues(new Uint8Array(16));
const textOptions = (archive: ImportedArchive, save: SaveIndex) => ({archive, save, chunks: textChunks(archive), revision,
  embed: async (texts: string[]) => ({modelRevision: revision, vectors: texts.map(text => vector(text.length, 1))}),
  active: () => true, pause: () => false, progress: () => {}, now: () => 0});
const photoSearch = (archive: ImportedArchive, save: SaveIndex) => searchBundledPhotos(bundle, token, "fictional lake",
  () => false, () => {}, {sourceSha256: source, index: archive.imageIndex, pause: () => false,
    save: imageIndex => save({...archive, imageIndex})});

/** Build both complete indexes with the shipped builders. */
async function indexed() {
  let archive = preview();
  const keep: SaveIndex = async next => { archive = next; };
  await buildTextIndex(textOptions(archive, keep));
  await photoSearch(archive, keep);
  expect(archive.textIndex).toMatchObject({dimensions: 768, modelRevision: revision});
  expect(archive.textIndex!.vectors).toHaveLength(18);
  expect(archive.textCheckpoint).toBeUndefined();
  expect(archive.imageIndex).toMatchObject({total: 3, modelRevision: revision});
  expect(archive.imageIndex!.slots.map(slot => unpackImageVector(slot!).length)).toEqual([768, 768, 768]);
  imageReads = 0;
  return archive;
}
async function saveIndexed(id = owner, archive?: ImportedArchive) {
  const value = archive ?? await indexed();
  const key = await newKey();
  const snapshot: Snapshot = {...await seal(id, value, key, newSalt()), credential: "pin"};
  await saveSnapshot(id, snapshot, null, undefined, {indexWrite: true});
  return {archive: value, key, snapshot};
}
function sameIndexes(actual: ImportedArchive, expected: ImportedArchive) {
  validateRecoveredArchive(actual);
  expect(actual.textIndex).toEqual(expected.textIndex);
  expect(actual.imageIndex).toEqual(expected.imageIndex);
  expect(actual.textCheckpoint).toBeUndefined();
}

describe("complete saved indexes", () => {
  it("leaves both 768-value indexes alone during a native search, then answers a packaged search without image reads", async () => {
    const {archive, key, snapshot} = await saveIndexed();
    expect(await searchNativePhotos(token, "fictional lake", () => false, () => {})).toEqual({matches: [nativeMatch], skipped: 0});
    const reloaded = (await loadSnapshot(owner))!;
    expect(reloaded).toEqual(snapshot);
    const opened = await unseal(owner, reloaded, key);
    expect(opened).toEqual(archive);
    const save = vi.fn(async () => {});
    const result = await photoSearch(opened, save);
    expect(result.matches.map(match => match.id).sort()).toEqual(photos.map(photo => photo.path));
    expect(imageReads).toBe(0);
    expect(save).not.toHaveBeenCalled();
    expect(await buildTextIndex(textOptions(opened, save))).toBe("current");
    expect(save).not.toHaveBeenCalled();
    expect(await loadSnapshot(owner)).toEqual(snapshot);
  });

  it("refuses 512-value vectors, native labels and a 512-value query without changing its inputs", async () => {
    const archive = await indexed();
    const before = structuredClone(archive);
    const short = vector(1, 2, 512), kept = [...short];
    expect(() => packImageVector(short)).toThrow(/dimensions/);
    const packed = btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(short).buffer)));
    const bad = [
      {...archive.imageIndex!, slots: [packed, ...archive.imageIndex!.slots.slice(1)]},
      ...["native", "native:0.1.18:" + "b".repeat(64), "open-photo:1.2.2:" + "b".repeat(64)]
        .map(modelRevision => ({...archive.imageIndex!, modelRevision})),
    ];
    for (const imageIndex of bad) {
      expect(() => validateImageIndex(imageIndex, source)).toThrow();
      expect(() => validateRecoveredArchive({...archive, imageIndex})).toThrow();
    }
    await expect(searchIndex(archive.textIndex!, textChunks(archive), short, () => false)).rejects.toThrow(/Rebuild/);
    expect(short).toEqual(kept);
    expect(archive).toEqual(before);
  });

  it("keeps the old revision, vectors and history when storage fills during an index save, then retries", async () => {
    const {archive, key, snapshot} = await saveIndexed();
    const store = await HistoryStore.open(owner, snapshot, key);
    const point = await store.append(source, null, [{kind: "post", id: "row", value: {text: "Fictional"}}], "resume");
    const history = (await store.captureBackup()).history;
    const changed: ImportedArchive = {...archive, imageIndex: {...archive.imageIndex!, slots: [packImageVector(vector(9, 9)), null, null]}};
    const next: Snapshot = {...await seal(owner, changed, key, snapshot.salt, snapshot.epoch), credential: "pin"};
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === SNAPSHOTS) throw new DOMException("Fictional full device", "QuotaExceededError");
      return original.apply(this, args);
    });
    await expect(saveSnapshot(owner, next, snapshot.revision, undefined, {indexWrite: true})).rejects.toThrow();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    const saved = (await loadSnapshot(owner))!;
    expect(saved).toEqual(snapshot);
    sameIndexes(await unseal(owner, saved, key), archive);
    expect((await store.captureBackup()).history).toEqual(history);
    await saveSnapshot(owner, next, snapshot.revision, undefined, {indexWrite: true});
    const retried = (await loadSnapshot(owner))!;
    expect(retried).toEqual(next);
    sameIndexes(await unseal(owner, retried, key), changed);
    expect(await (await HistoryStore.open(owner, retried, key)).checkpoint()).toEqual(point);
  });
});

describe("two owners with the same ZIP", () => {
  it("keeps B's ciphertext identical while A saves, changes the PIN and is deleted", async () => {
    const archive = await indexed();
    const a = await saveIndexed(owner, archive), b = await saveIndexed(other.id, archive);
    const history = await (await HistoryStore.open(other.id, b.snapshot, b.key))
      .append(source, null, [{kind: "post", id: "row", value: {text: "Fictional"}}], "resume");
    const unchanged = async () => {
      expect(await loadSnapshot(other.id)).toEqual(b.snapshot);
      const store = await HistoryStore.open(other.id, b.snapshot, b.key);
      expect(await store.verifyCheckpoint()).toMatchObject({checkpoint: history.checkpoint});
    };
    const next: Snapshot = {...await seal(owner, {...archive, textIndex: undefined}, a.key, a.snapshot.salt, a.snapshot.epoch), credential: "pin"};
    await saveSnapshot(owner, next, a.snapshot.revision, undefined, {indexWrite: true});
    await unchanged();
    const pin = await newKey();
    const rotated = await (await HistoryStore.open(owner, next, a.key)).rotateCredentials(pin, newSalt(), "pin");
    await unchanged();
    await deleteSnapshot(owner, rotated.revision);
    expect(await loadSnapshot(owner)).toBeNull();
    await unchanged();
    sameIndexes(await unseal(other.id, b.snapshot, b.key), archive);
  });

  it("refuses swapped snapshots even when both owners use the same PIN and salt", async () => {
    const archive = await indexed(), salt = newSalt();
    const key = await deriveKey("12345678", salt);
    const a = await seal(owner, archive, key, salt), b = await seal(other.id, archive, key, salt);
    await saveSnapshot(owner, b, null);
    await saveSnapshot(other.id, a, null);
    for (const id of [owner, other.id]) {
      const swapped = (await loadSnapshot(id))!;
      await expect(unseal(id, swapped, key)).rejects.toThrow();
      await expect(HistoryStore.open(id, swapped, key)).rejects.toThrow();
    }
    sameIndexes(await unseal(owner, a, key), archive);
  });
});

/** Snapshots before history had no epoch in their authenticated data. */
async function sealLegacy(archive: ImportedArchive, key: CryptoKey): Promise<Snapshot> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return {credential: "pin", revision: crypto.randomUUID(), salt: newSalt(), iv,
    ciphertext: await crypto.subtle.encrypt({name: "AES-GCM", iv,
      additionalData: new TextEncoder().encode(VAULT_DATABASE + "/" + owner)}, key,
    new TextEncoder().encode(JSON.stringify(archive)))};
}
async function oldDatabase(version: 1 | 2, snapshot: Snapshot, history?: HistoryBackup) {
  globalThis.indexedDB = new IDBFactory();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(VAULT_DATABASE, version);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(SNAPSHOTS);
      if (version === 1) return;
      request.result.createObjectStore(HISTORY_HEADS);
      request.result.createObjectStore(HISTORY_PAGES).createIndex("owner", "owner");
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, tx = db.transaction([...db.objectStoreNames], "readwrite");
      tx.objectStore(SNAPSHOTS).put(snapshot, owner);
      if (history) {
        tx.objectStore(HISTORY_HEADS).put(history.head, owner);
        for (const page of history.pages) tx.objectStore(HISTORY_PAGES).put(page, [owner, page.runId, page.index]);
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  });
}

describe("complete indexes from earlier storage", () => {
  it.each([1, 2] as const)("opens them unchanged after an upgrade from database schema %i", async version => {
    const archive = await indexed(), key = await newKey();
    let snapshot = await sealLegacy(archive, key), history: HistoryBackup | undefined;
    if (version === 2) {
      const saved = await saveIndexed(owner, archive);
      const store = await HistoryStore.open(owner, saved.snapshot, saved.key);
      await store.append(source, null, [{kind: "post", id: "row", value: {text: "Fictional"}}], "resume");
      history = (await store.captureBackup()).history!;
      await oldDatabase(version, saved.snapshot, history);
      const upgraded = await HistoryStore.openWithArchive(owner, saved.snapshot, saved.key);
      expect((await upgraded.store.captureBackup()).history).toEqual(history);
      sameIndexes(upgraded.archive, archive);
      snapshot = saved.snapshot;
    } else {
      await oldDatabase(version, snapshot);
      sameIndexes(await unseal(owner, (await loadSnapshot(owner))!, key), archive);
    }
    expect(await loadSnapshot(owner)).toEqual(snapshot);
    const db = await openVaultDatabase();
    expect(db.version).toBe(3);
    db.close();
  });

  it.each([1, 2, 3, 4, 5, 6] as const)("restores them unchanged from backup version %i", async version => {
    const archive = await indexed(), key = await newKey();
    const snapshot: Snapshot = version === 1 ? await sealLegacy(archive, key) :
      {...await seal(owner, archive, key, newSalt()), credential: "pin"};
    await saveSnapshot(owner, snapshot, null, undefined, {indexWrite: true});
    if (version >= 3) {
      const store = await HistoryStore.open(owner, snapshot, key);
      const receipt = version === 4 ? {version: 1 as const, parserRevision: HISTORY_READER_REVISION, requestCursor: null,
        documentIndex: 0, candidateFiles: 2, document: {entryIndex: 1, sourcePath: "posts.json", format: "JSON" as const},
        diagnostic: null} : undefined;
      await store.append(source, null, [{kind: "post", id: "row", value: {text: "Fictional"}}], "resume", receipt);
    }
    let restore: () => Promise<void>;
    if (version === 6) {
      await exportWorkspaceFile("fictional.offlinevault", profile, snapshot, key);
      const backup = await selectBackupFile("fictional.offlinevault");
      expect(backup.recoveryVersion).toBe(6);
      restore = () => recoverWorkspaceFile(backup, key, commit => commit());
    } else {
      let text = version <= 2 ? serializeBackup(profile, snapshot) : "";
      if (version === 3 || version === 4) text = await prepareWorkspaceBackup(profile, snapshot, key);
      if (version === 5) {
        // The app writes version 5 only above 48 MiB. Use its codec directly.
        const {history} = await (await HistoryStore.open(owner, snapshot, key)).captureBackup();
        const capsule: Snapshot = {...snapshot, revision: crypto.randomUUID(), iv: crypto.getRandomValues(new Uint8Array(12))};
        capsule.ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv: capsule.iv,
          additionalData: aad(owner, capsule, 5)}, key, packHistory(snapshot, history!, false));
        text = serializeBackup(profile, capsule, 5);
      }
      expect(JSON.parse(text).version).toBe(version);
      const recovered = await openWorkspaceBackup(parseBackup(text), key);
      restore = () => restoreRecoveredWorkspace(owner, recovered, key);
    }
    await deleteSnapshot(owner, snapshot.revision);
    await restore();
    const saved = (await loadSnapshot(owner))!;
    expect(saved.ciphertext).toEqual(snapshot.ciphertext);
    const opened = await unseal(owner, saved, key);
    sameIndexes(opened, archive);
    const chunks = textChunks(opened);
    expect(validIndex(opened.textIndex, await fingerprint(chunks), revision, chunks.length)).toBe(true);
    if (version >= 3) expect((await (await HistoryStore.open(owner, saved, key)).checkpoint())?.manifest.nextCursor).toBe("resume");
    await photoSearch(opened, async () => { throw Error("Nothing to save"); });
    expect(imageReads).toBe(0);
  });
});
