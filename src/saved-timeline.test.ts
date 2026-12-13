import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import {orderTimeline, readTimelinePage, scanTimeline} from "./saved-timeline";

const owner = "fictional-timeline", digest = "a".repeat(64);
const signal = new AbortController().signal;
const post = (id: string, timestamp: unknown, fields = {}): HistoryRecord =>
  ({kind:"post", id, value:{timestamp, text:id, ...fields}});
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function setup() {
  const key = await crypto.subtle.generateKey({name:"AES-GCM", length:256}, false, ["encrypt","decrypt"]);
  const snapshot = await seal(owner, {
    report: {archiveName:"fictional.zip", totalFiles:0, totalUncompressedBytes:0,
      displayedFiles:0, entries:[], sections:[], formatHint:"JSON"},
    social: {posts:[], conversations:[], dataCategories:[], filesRead:0, jsonFilesRead:0,
      htmlFilesRead:0, filesSkipped:0, warnings:[], formatHint:"JSON"},
  }, key, crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(owner, snapshot, null);
  return {store: await HistoryStore.open(owner, snapshot, key), snapshot};
}

describe("encrypted saved timeline", () => {
  it("orders across batches in both directions, preserving ties and undated source order", async () => {
    const {store} = await setup();
    const progress = vi.fn();
    expect(await scanTimeline(store, digest, "", signal, progress)).toBeNull();
    const first = await store.append(digest, null, [
      post("first tie", 1620000000, {mediaPaths:["photos/a.jpg","../invalid.jpg"]}),
      {kind:"data", id:"private", value:{text:"secret"}},
      post("undated", null), post("oldest", 1520000000)
    ], "more");
    expect(await scanTimeline(store, digest, "", signal, progress)).toMatchObject({total:3,complete:false});
    await store.append(digest, first.checkpoint, [
      post("second tie", 1620000000), post("latest", 1720000000),
      {kind:"message", id:"thread", value:{text:"secret"}}, post("invalid", "tomorrow")
    ], null);
    const index = (await scanTimeline(store, digest, "", signal, progress))!;
    expect(progress).toHaveBeenLastCalledWith(2,2);
    expect(index).toMatchObject({total:6,complete:true,years:["2024","2021","2018","unknown"]});
    expect(JSON.stringify(index)).not.toMatch(/secret|tie|photos|latest/);
    const rows = (oldest:boolean, year="all", media=false) =>
      readTimelinePage(store,index.checkpoint,orderTimeline(index,year,media,oldest),0,signal);
    expect((await rows(false)).map(r=>r.post.id)).toEqual(["latest","first tie","second tie","oldest","undated","invalid"]);
    expect((await rows(true)).map(r=>r.post.id)).toEqual(["oldest","first tie","second tie","latest","undated","invalid"]);
    expect(await rows(false,"2021",true)).toMatchObject([{batch:0,row:0,post:{mediaPaths:["photos/a.jpg"]}}]);
    expect((await rows(false,"unknown")).map(r=>r.row)).toEqual([2,3]);
    expect((await scanTimeline(store,digest,"secret",signal,vi.fn()))?.matches).toHaveLength(0);
  });

  it("searches full text and author and reads only the batches needed for each page", async () => {
    const {store} = await setup();
    const first = await store.append(digest,null,Array.from({length:27},(_,i)=>post("row "+i,1600000000+i)), "more");
    await store.append(digest,first.checkpoint,[
      post("long",null,{text:"x".repeat(8100)+"Needle"}), post("author",null,{author:"Fictional Needle"})
    ],null);
    expect((await scanTimeline(store,digest," NEEDLE ",signal,vi.fn()))?.matches.map(r=>r.row)).toEqual([0,1]);
    const index = (await scanTimeline(store,digest,"",signal,vi.fn()))!;
    const sorted = orderTimeline(index,"all",false,false);
    const batch = vi.spyOn(store,"batch");
    expect(await readTimelinePage(store,index.checkpoint,sorted,0,signal)).toHaveLength(25);
    expect(batch.mock.calls).toEqual([[0]]);
    expect((await readTimelinePage(store,index.checkpoint,sorted,1,signal)).map(r=>r.post.id))
      .toEqual(["row 1","row 0","long","author"]);
    expect(batch.mock.calls).toEqual([[0],[0],[1]]);
    await expect(readTimelinePage(store,index.checkpoint,sorted,2,signal)).rejects.toThrow();
  });

  it("rejects mismatched sources, keys and changes during or after scanning", async () => {
    const {store,snapshot} = await setup();
    const first = await store.append(digest,null,[post("saved",null)],"more");
    await expect(scanTimeline(store,"b".repeat(64),"",signal,vi.fn())).rejects.toThrow();
    const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    await expect(HistoryStore.open(owner,snapshot,key).then(s=>scanTimeline(s,digest,"",signal,vi.fn()))).rejects.toThrow();
    const index = (await scanTimeline(store,digest,"",signal,vi.fn()))!;
    const read = store.batch.bind(store);
    vi.spyOn(store,"batch").mockImplementationOnce(async i=>{
      const data = await read(i);
      await store.append(digest,first.checkpoint,[post("new",null)],null);
      return data;
    });
    await expect(scanTimeline(store,digest,"",signal,vi.fn())).rejects.toThrow(/changed/);
    await expect(readTimelinePage(store,index.checkpoint,index.matches,0,signal)).rejects.toThrow(/changed/);
  });

  it("cancels between batches and discards a page cancelled during decryption", async () => {
    const {store} = await setup();
    const first = await store.append(digest,null,[post("saved",null)],"more");
    await store.append(digest,first.checkpoint,[post("new",null)],null);
    const index = (await scanTimeline(store,digest,"",signal,vi.fn()))!;
    const controller = new AbortController();
    const batch = vi.spyOn(store,"batch");
    await expect(scanTimeline(store,digest,"",controller.signal,()=>controller.abort())).rejects.toThrow();
    expect(batch).toHaveBeenCalledTimes(1);
    const page = new AbortController();
    const pending = readTimelinePage(store,index.checkpoint,index.matches,0,page.signal);
    page.abort();
    await expect(pending).rejects.toThrow();
    expect(batch).toHaveBeenCalledTimes(2);
  });
});
