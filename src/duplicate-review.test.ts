import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {readComparisons, scanDuplicates} from "./duplicate-review";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {HISTORY_READER_REVISION, type HistoryReceipt} from "./history-receipt";
import {deleteSnapshot, saveSnapshot, seal} from "./vault";
import {savedStats} from "./dashboard";
import {prepareWorkspaceBackup, openWorkspaceBackup, restoreRecoveredWorkspace} from "./history-backup";
import {parseBackup} from "./backup";
import {PROFILE_COLORS} from "./profiles";

const source = "a".repeat(64);
const profile = {id:"fictional-review",displayName:"Fictional",accent:PROFILE_COLORS[0],createdAt:1};
const signal = new AbortController().signal;
const progress = vi.fn();
const body = "Zoë & 橋 🌿\nDeux";
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); progress.mockClear(); });

function record(path:string, entry:number, ordinal:number, fields = {}): HistoryRecord {
  const id = (entry * 1_000_000 + ordinal).toString(16).padStart(64,"0");
  const common = {id:path+"#"+ordinal,timestamp:1609459200,text:body,mediaPaths:[]};
  const base = {sourcePath:path};
  if (path.startsWith("messages/")) {
    return {kind:"message",id,sourceOrdinal:ordinal,value:{...base,conversationId:path.slice(0,path.lastIndexOf("/")),
      title:"Weekend plans",participants:[],message:{...common,sender:"Renée",attachments:0,...fields}}};
  }
  return {kind:"post",id,sourceOrdinal:ordinal,value:{...base,...common,author:"Renée",mediaCount:0,...fields}};
}
async function setup() {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const owner = profile.id;
  const snapshot = {...await seal(owner,{
    sourceSha256:source,
    report:{archiveName:"fictional.zip",totalFiles:0,totalUncompressedBytes:0,
      displayedFiles:0,entries:[],sections:[],formatHint:"JSON"},
    social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,
      filesSkipped:0,warnings:[],formatHint:"JSON"},
  },key,crypto.getRandomValues(new Uint8Array(16))),credential:"pin" as const};
  await saveSnapshot(owner,snapshot,null);
  const store = await HistoryStore.open(owner,snapshot,key);
  const add = async (entry:number, path:string, rows:HistoryRecord[], done=false) => {
    const head = await store.checkpoint();
    const receipt:HistoryReceipt = {version:1,parserRevision:HISTORY_READER_REVISION,
      requestCursor:head?.manifest.nextCursor ?? null,candidateFiles:20,documentIndex:entry,diagnostic:null,
      document:{entryIndex:entry,sourcePath:path,format:path.endsWith(".json")?"JSON":"HTML"}};
    return store.append(source,head?.checkpoint ?? null,rows,done?null:"cursor"+head?.manifest.pages,receipt);
  };
  return {store,add,snapshot,key,owner};
}
const scan = (store:HistoryStore) => scanDuplicates(store,source,"",signal,progress);
const one="posts/one.json", two="posts/two.json";

describe("read-only duplicate review",()=>{
  it.each(["json","html","mixed"])("keeps all 507 paired %s records and finds only the dated message pair after reopening",async format=>{
    const {store,add,snapshot,key,owner}=await setup();
    const ext = format==="html"?"html":"json";
    const path = "posts/one."+ext;
    const first = "messages/inbox/湖/message_1."+(format==="mixed"?"html":ext);
    const last = "messages/inbox/湖/message_2."+ext;
    const comments = "comments/comments."+ext;
    const pair=(file:string,n:number)=>[record(file,n,0),record(file,n,1,{timestamp:null,text:"Note 1"})];
    await add(0,path,[...pair(path,0),...Array.from({length:498},(_,i)=>record(path,0,i+2,{timestamp:null}))]);
    await add(0,path,[record(path,0,500,{timestamp:null})]);
    await add(1,first,pair(first,1));
    await add(2,comments,pair(comments,2).map(row=>({...row,kind:"data" as const})));
    const head=await add(3,last,pair(last,3),true);
    const reopened=await HistoryStore.open(owner,snapshot,key);
    const index=(await scan(reopened))!;
    expect(index).toMatchObject({complete:true,limited:false,total:507,eligible:3,batches:5});
    expect(index.groups).toHaveLength(1);
    expect(index.groups[0]!.rows.map(r=>[r.entry,r.ordinal])).toEqual([[1,0],[3,0]]);
    expect(JSON.stringify(index)).not.toMatch(/Renée|Zoë|messages|Deux/);
    expect(await store.checkpoint()).toEqual(head);
    expect(progress).toHaveBeenLastCalledWith(5,5);
  });

  it("preserves repeats within a file, handles missing versus zero and restores the same encrypted checkpoint",async()=>{
    const {store,add,owner,key,snapshot}=await setup();
    await add(0,one,[record(one,0,0,{engagement:{views:0}}),record(one,0,1)]);
    await add(0,one,[record(one,0,2),record(one,0,1)]);
    expect((await scan(store))!.groups).toEqual([]);
    const head=await add(1,two,[record(two,1,0,{engagement:{views:12}})]);
    const before=await store.captureBackup();
    const stats=()=>savedStats(store,source,"",signal,progress);
    const original=await stats();
    const index=(await scan(store))!;
    expect(index.complete).toBe(false);
    const group=index.groups[0]!;
    expect(group.differentCounts).toBe(true);
    expect(group.rows).toHaveLength(4);
    const items=await readComparisons(store,index,group.rows,0,signal);
    expect(items.map(item=>item.engagement?.views)).toEqual([0,undefined,undefined,12]);
    expect(await stats()).toEqual(original);
    expect(await store.captureBackup()).toEqual(before);
    const recovered=await openWorkspaceBackup(parseBackup(await prepareWorkspaceBackup(profile,snapshot,key)),key);
    await deleteSnapshot(owner,snapshot.revision);
    await restoreRecoveredWorkspace(owner,recovered,key);
    const restored=await HistoryStore.open(owner,recovered.snapshot,key);
    expect(await restored.checkpoint()).toEqual(head);
    expect((await scan(restored))!.groups).toEqual(index.groups);
  });

  it("rejects same-file matches across the 500-row boundary and compares full fields even on a forced collision",async()=>{
    const {store,add}=await setup();
    const a="messages/first/one.json", b="messages/second/two.json";
    await add(0,one,Array.from({length:500},(_,i)=>record(one,0,i)));
    await add(0,one,[record(one,0,500)]);
    await add(1,two,[{text:body+" "},{text:body.toUpperCase()},{author:"Renee"},{timestamp:1609459201},
      {timestamp:null},{text:""},{mediaCount:1},{mediaPaths:["pic.png"]},{author:"Unknown sender"},
      {text:"X".repeat(8000)+"…"},{text:"clipped…"},{id:"wrong"}].map((fields,i)=>record(two,1,i,fields)));
    await add(2,a,[record(a,2,0)]);
    await add(3,b,[record(b,3,0),record(b,3,1,{attachments:1})],true);
    const index=await scanDuplicates(store,source,"",signal,progress,undefined,async()=>"collision");
    expect(index?.eligible).toBe(507);
    expect(index?.groups).toEqual([]);
  });

  it("sorts by date and pages occurrences, then refuses stale results, changed sources and aborted reads",async()=>{
    const {store,add}=await setup();
    await add(0,one,[record(one,0,0),record(one,0,1,{timestamp:1700000000})]);
    await add(1,two,[...Array.from({length:26},(_,i)=>record(two,1,i)),record(two,1,26,{timestamp:1700000000})]);
    const index=(await scan(store))!;
    expect(index.groups.map(g=>g.rows.length)).toEqual([2,27]);
    const rows=index.groups[1]!.rows;
    expect((await readComparisons(store,index,rows,1,signal)).map(row=>row.ordinal)).toEqual([24,25]);
    await expect(readComparisons(store,index,[{...rows[0]!,id:"wrong"}],0,signal)).rejects.toThrow();
    await expect(scanDuplicates(store,"b".repeat(64),"",signal,progress)).rejects.toThrow();
    const stop=new AbortController();
    const delayed={checkpoint:()=>store.checkpoint(),batch:async(n:number)=>{const data=await store.batch(n);stop.abort();return data;}};
    await expect(scanDuplicates(delayed,source,"",stop.signal,progress)).rejects.toThrow();
    await add(2,"posts/three.json",[],true);
    await expect(readComparisons(store,index,rows,0,signal)).rejects.toThrow();
    await expect(readComparisons(store,index,[],0,signal)).rejects.toThrow();
  });

  it("reports both memory limits and never claims an empty review is complete",async()=>{
    const {store,add}=await setup();
    await add(0,one,[record(one,0,0)]);
    await add(1,two,[record(two,1,0)],true);
    for(const [positions,comparisonUnits,batches] of [[1,100,1],[2,2,2]] as const){
      const index=await scanDuplicates(store,source,"",signal,progress,{positions,comparisonUnits});
      expect(index).toMatchObject({limited:true,batches,groups:[]});
    }
  });
  it("excludes legacy pages without a receipt",async()=>{
    const {store}=await setup();
    await store.append(source,null,[record(one,0,0),record(two,1,0)],null);
    expect(await scan(store)).toMatchObject({eligible:0,groups:[]});
  });
});
