import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {describe, expect, it, vi} from "vitest";
import {HistoryStore} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import type {ImportedArchive} from "./social-model";
import {HISTORY_READER_REVISION, type HistoryReceipt} from "./history-receipt";

// Small budgets exercise real authenticated transactions without allocating 48 MiB per test.
vi.mock("./storage-limits", () => ({
  MAX_HISTORY_BACKUP_PAGES: 2, MAX_HISTORY_BACKUP_BYTES: 4096, MAX_CIPHER_BYTES: 90 * 1024 * 1024,
}));

const owner = "fictional-limits", source = "b".repeat(64);
const archive: ImportedArchive = {
  sourceSha256:source,
  report:{archiveName:"fictional.zip",totalFiles:3,totalUncompressedBytes:1000,displayedFiles:0,
    entries:[],sections:[],formatHint:"JSON"},
  social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,
    filesSkipped:0,warnings:[],formatHint:"JSON"},
};
const receipt = (index:number): HistoryReceipt => ({
  version:1, parserRevision:HISTORY_READER_REVISION, requestCursor:index ? String(index) : null,
  documentIndex:index, candidateFiles:3, diagnostic:null,
  document:{entryIndex:index,sourcePath:"posts/fictional-"+index+".json",format:"JSON"},
});

describe("protecting the saved history recovery budget",()=>{
  it.each(["bytes","pages"])("refuses excess %s without losing the previous recovery point",async cap=>{
    globalThis.indexedDB = new IDBFactory();
    const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const snapshot=await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner,snapshot,null);
    const store=await HistoryStore.open(owner,snapshot,key);
    const row={kind:"post" as const,id:"fictional",value:{text:"example"}};
    const first=await store.append(source,null,[row],"1",receipt(0));
    const previous=cap==="pages"?await store.append(source,first.checkpoint,[row],"2",receipt(1)):first;
    const value={text:cap==="bytes"?"a".repeat(3200):"more"};
    await expect(store.append(source,previous.checkpoint,[{...row,value}],null,receipt(previous.manifest.pages)))
      .rejects.toThrow(/backup limit/);
    expect(await store.checkpoint()).toEqual(previous);
    expect((await store.captureBackup()).history?.pages).toHaveLength(previous.manifest.pages);
  });
});
