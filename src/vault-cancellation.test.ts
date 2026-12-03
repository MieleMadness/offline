import "fake-indexeddb/auto";
import {IDBFactory, IDBObjectStore} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {loadSnapshot, saveSnapshot, seal} from "./vault";
import {HistoryStore} from "./history-store";
import type {ImportedArchive} from "./social-model";

const owner = "fictional-cancel-owner";
const archive: ImportedArchive = {
  report: {archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 0, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: []},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0, jsonFilesRead: 0,
    htmlFilesRead: 0, filesSkipped: 0, warnings: [], formatHint: "JSON"},
};
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
async function example(id = owner) {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  return {key, snapshot: await seal(id, archive, key, crypto.getRandomValues(new Uint8Array(16)))};
}

describe("cancellable snapshot writes", () => {
  it("refuses a pre-aborted new snapshot without saving anything", async () => {
    const {snapshot} = await example();
    await expect(saveSnapshot(owner, snapshot, null, AbortSignal.abort())).rejects.toMatchObject({name: "AbortError"});
    expect(await loadSnapshot(owner)).toBeNull();
  });
  it("rolls back replacement and history deletion together on in-flight cancellation", async () => {
    const {key, snapshot} = await example(), other = await example("fictional-other-owner");
    await saveSnapshot(owner, snapshot, null); await saveSnapshot("fictional-other-owner", other.snapshot, null);
    const store = await HistoryStore.open(owner, snapshot, key);
    const records = [{kind: "post" as const, id: "fictional", value: {text: "Fictional retained history"}}];
    const checkpoint = await store.append("a".repeat(64), null, records, null);
    const next = await seal(owner, archive, key, snapshot.salt), controller = new AbortController();
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, value: unknown, id?: IDBValidKey) {
      const request = original.call(this, value, id);
      if (this.name === "snapshots" && id === owner) controller.abort();
      return request;
    });
    try {
      await expect(saveSnapshot(owner, next, snapshot.revision, controller.signal)).rejects.toMatchObject({name: "AbortError"});
    } finally { spy.mockRestore(); }
    expect((await loadSnapshot(owner))?.revision).toBe(snapshot.revision);
    expect((await loadSnapshot("fictional-other-owner"))?.revision).toBe(other.snapshot.revision);
    expect(await store.checkpoint()).toEqual(checkpoint); expect(await store.page(0)).toEqual(records);
  });
  it("does not undo an already committed write when cancellation arrives later", async () => {
    const {snapshot} = await example(), controller = new AbortController();
    await saveSnapshot(owner, snapshot, null, controller.signal); controller.abort();
    expect((await loadSnapshot(owner))?.revision).toBe(snapshot.revision);
  });
});
