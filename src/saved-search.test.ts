import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import {readSearchPage, revealSearchRecord, scanSearch, searchRows} from "./saved-search";

const source = "c".repeat(64);
const signal = new AbortController().signal;
const post = (text:string,timestamp:unknown=null):HistoryRecord => ({
  kind:"post",id:"duplicate",value:{author:"Renée",text,timestamp,sourcePath:"posts/trip.json"},
});
const message = (folder:string,text:string,timestamp:number|null,file="message_1.json"):HistoryRecord => ({
  kind:"message",id:"duplicate",value:{conversationId:folder,sourcePath:folder+"/"+file,
    title:"Weekend plans",participants:["Morgan","Zoë"],message:{text,sender:"Jules",timestamp}},
});
const account = (detail:string):HistoryRecord => ({
  kind:"data",id:"duplicate",value:{categoryId:"legacy",categoryLabel:"Account profile",
    record:{title:"Private title",detail,sourcePath:"private/file.json",timestamp:1620000000}},
});

beforeEach(()=>{ globalThis.indexedDB = new IDBFactory(); });

async function setup(owner="fictional-search") {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const snapshot = await seal(owner, {
    report:{archiveName:"fictional.zip",totalFiles:0,totalUncompressedBytes:0,displayedFiles:0,entries:[],sections:[],formatHint:"JSON"},
    social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,filesSkipped:0,warnings:[],formatHint:"JSON"},
  },key,crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(owner,snapshot,null);
  return HistoryStore.open(owner,snapshot,key);
}

const scan = (store:HistoryStore,q="needle")=>scanSearch(store,source,q,signal,vi.fn());

describe("saved library keyword search",()=>{
  it("reads no batches for blank queries, distinguishes absent and partial imports",async()=>{
    const store=await setup();
    expect(await scan(store)).toBeNull();
    await store.append(source,null,[post("Needle")],"more");
    const read=vi.spyOn(store,"batch");
    expect(await scan(store,"   ")).toBeNull();
    expect(read).not.toHaveBeenCalled();
    const partial=await scan(store,"missing");
    expect(partial).toMatchObject({complete:false,matches:[]});
    expect(await scan(store)).toMatchObject({complete:false,matches:[{row:0}]});
  });

  it("finds matches across batches, preserves ties, puts unknown dates last and filters by local year and type",async()=>{
    const store=await setup();
    const a=await store.append(source,null,[post("needle",1620000000),post("needle",null)],"more");
    await store.append(source,a.checkpoint,[account("needle"),message("chat","Needle",1530000000),post("needle","invalid")],null);
    const index=(await scan(store," NEEDLE "))!;
    expect(index.years).toEqual(["2021","2018","unknown"]);
    const rows=(oldest:boolean)=>searchRows(index,"all","all",oldest).map(r=>[r.batch,r.row]);
    expect(rows(false)).toEqual([[0,0],[1,0],[1,1],[0,1],[1,2]]);
    expect(rows(true)).toEqual([[1,1],[0,0],[1,0],[0,1],[1,2]]);
    expect(searchRows(index,"all","2021",false)).toHaveLength(2);
    expect(searchRows(index,"post","unknown",true)).toHaveLength(2);
    expect(searchRows(index,"data","all",false)).toMatchObject([{batch:1,row:0}]);
    expect(searchRows(index,"message","2021",false)).toHaveLength(0);
  });

  it("keeps one title summary per folder, honors years and prefers actual matching messages",async()=>{
    const store=await setup();
    const a=await store.append(source,null,[message("a","irrelevant",1530000000),message("b","private chat",null)],"more");
    await store.append(source,a.checkpoint,[message("a","Weekend plans on Friday",1620000000,"message_2.html"),
      message("b","irrelevant",1620000000,"message_2.html")],null);
    const index=(await scan(store,"Weekend plans"))!;
    const rows=searchRows(index,"all","all",false);
    expect(rows).toMatchObject([{batch:1,row:0,summary:false},{batch:1,row:1,summary:true}]);
    const hits=await readSearchPage(store,index.checkpoint,rows,0,"Weekend plans",signal);
    expect(hits[1]?.detail?.title).toBe("Weekend plans");
    expect(JSON.stringify(hits)).not.toMatch(/irrelevant|private chat/);
    expect(searchRows(index,"message","2018",false)).toMatchObject([{batch:0,row:0,summary:true}]);
    expect((await scan(store,"message_2.html"))?.matches).toHaveLength(0);
    for (const term of ["ZoË","Jules"]) {
      const matching=(await scan(store,term))!;
      expect(searchRows(matching,"message","all",false)).toHaveLength(term==="Jules"?4:2);
    }
  });

  it("matches full saved fields and file names and returns an excerpt around a late match",async()=>{
    const store=await setup();
    const long="x".repeat(8100)+" needle after preview";
    await store.append(source,null,[post(long),message("chat",long,null),account(long)],null);
    const index=(await scan(store))!;
    const hits=await readSearchPage(store,index.checkpoint,index.matches,0,"needle",signal);
    for (const hit of hits.slice(0,2)) {
      expect(hit.detail?.excerpt).toContain("needle after preview");
      expect(hit.detail!.excerpt.length).toBeLessThan(300);
    }
    expect((await scan(store,"legacy"))?.matches).toHaveLength(0);
    for (const term of ["renée","trip.json","profile","private title","private/file.json"]) {
      expect((await scan(store,term))?.matches).toHaveLength(1);
    }
  });

  it("omits all account content until an explicit checked reveal of one record",async()=>{
    const store=await setup();
    await store.append(source,null,[account("needle secret one"),account("needle secret two"),post("needle")],null);
    const index=(await scan(store))!;
    const hits=await readSearchPage(store,index.checkpoint,index.matches,0,"needle",signal);
    expect(hits[0]?.detail).toBeNull();
    expect(JSON.stringify([index,hits])).not.toMatch(/private|secret|legacy|profile/i);
    const detail=await revealSearchRecord(store,index.checkpoint,index.matches[1]!,"needle",signal);
    expect(detail).toEqual({title:"Private title",excerpt:"needle secret two",source:"private/file.json"});
    await expect(revealSearchRecord(store,index.checkpoint,index.matches[2]!,"needle",signal)).rejects.toThrow();
    const cancelled=new AbortController();
    const pending=revealSearchRecord(store,index.checkpoint,index.matches[0]!,"needle",cancelled.signal);
    cancelled.abort();
    await expect(pending).rejects.toThrow();
  });

  it("pages beyond 250 and decrypts each necessary batch only once per window",async()=>{
    const store=await setup();
    const start=await store.append(source,null,Array.from({length:254},(_,i)=>post("needle "+i)),"next");
    await store.append(source,start.checkpoint,[post("needle 254"),post("needle 255")],null);
    const index=(await scan(store))!;
    const read=vi.spyOn(store,"batch");
    const page=(n:number)=>readSearchPage(store,index.checkpoint,index.matches,n,"needle",signal);
    expect(await page(0)).toHaveLength(25);
    expect(read.mock.calls).toEqual([[0]]);
    expect((await page(10)).map(hit=>hit.detail?.excerpt)).toEqual(Array.from({length:6},(_,i)=>"needle "+(250+i)));
    expect(read.mock.calls).toEqual([[0],[0],[1]]);
    await expect(page(11)).rejects.toThrow();
  });

  it("rejects cross-profile, mismatched source, cancelled and stale checkpoint reads",async()=>{
    const a=await setup("owner-a"), b=await setup("owner-b");
    const start=await a.append(source,null,[account("needle")],"next");
    await b.append(source,null,[account("unrelated")],null);
    const index=(await scan(a))!;
    expect((await scan(b))?.matches).toHaveLength(0);
    await expect(scanSearch(a,"f".repeat(64),"needle",signal,vi.fn())).rejects.toThrow();
    await expect(revealSearchRecord(b,index.checkpoint,index.matches[0]!,"needle",signal)).rejects.toThrow();
    const abort=new AbortController();
    await expect(scanSearch(a,source,"needle",abort.signal,()=>abort.abort())).rejects.toThrow();
    const read=a.batch.bind(a);
    vi.spyOn(a,"batch").mockImplementationOnce(async n=>{
      const page=await read(n);
      await a.append(source,start.checkpoint,[post("needle")],null);
      return page;
    });
    await expect(scan(a)).rejects.toThrow(/changed/);
    await expect(readSearchPage(a,index.checkpoint,index.matches,0,"needle",signal)).rejects.toThrow(/changed/);
    await expect(revealSearchRecord(a,index.checkpoint,index.matches[0]!,"needle",signal)).rejects.toThrow(/changed/);
  });
});
