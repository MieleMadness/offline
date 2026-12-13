import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import {orderSaved} from "./saved-pages";
import {readMessages, scanConversations} from "./saved-conversations";

const digest = "a".repeat(64);
const signal = new AbortController().signal;
const first = "messages/inbox/fictional_1", second = "messages/inbox/fictional_2";
const message = (folder:string, body:string, timestamp:unknown, fields={}, file="message_1.json"): HistoryRecord =>
  ({kind:"message",id:"deliberately repeated",value:{
    sourcePath:folder+"/"+file, conversationId:folder,title:"Weekend plans",participants:["Zoë","Morgan"],
    message:{timestamp,text:body,sender:"Jamie",...fields},
  }});

beforeEach(()=>{ globalThis.indexedDB = new IDBFactory(); });

async function setup(owner="fictional-owner") {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const snapshot = await seal(owner, {
    report:{archiveName:"fictional.zip",totalFiles:0,totalUncompressedBytes:0,displayedFiles:0,entries:[],sections:[],formatHint:"JSON"},
    social:{posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,filesSkipped:0,warnings:[],formatHint:"JSON"},
  },key,crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(owner,snapshot,null);
  return HistoryStore.open(owner,snapshot,key);
}

const scan = (store:HistoryStore,query="")=>scanConversations(store,digest,query,signal,vi.fn());

describe("saved conversations",()=>{
  it("joins split files by folder, keeps identical titles separate and orders tied and unknown dates",async()=>{
    const store=await setup();
    expect(await scan(store)).toBeNull();
    const start=await store.append(digest,null,[
      message(first,"first tie",1620000000),message(first,"undated",null),message(second,"another folder",1530000000)
    ],"next");
    expect(await scan(store)).toMatchObject({total:2,complete:false});
    await store.append(digest,start.checkpoint,[
      message(first,"oldest",1510000000,{},"message_2.html"),
      message(first,"second tie",1620000000,{attachments:2,mediaPaths:["photos/test.jpg","../invalid.jpg"]}),
      message(first,"invalid",900000000000),message(first,"newest",1710000000)
    ],null);
    const index=(await scan(store))!;
    expect(index.complete).toBe(true);
    expect(index.threads.map(t=>t.id)).toEqual([first,second]);
    const thread=index.threads[0]!;
    const page=(oldest:boolean,year="all",media=false)=>readMessages(store,index.checkpoint,first,
      orderSaved(thread.rows,year,media,oldest),0,signal);
    expect((await page(true)).map(m=>m.text)).toEqual(["oldest","first tie","second tie","newest","undated","invalid"]);
    expect((await page(false)).map(m=>m.text)).toEqual(["newest","first tie","second tie","oldest","undated","invalid"]);
    expect(await page(false,"2021",true)).toMatchObject([{id:"1/1",text:"second tie",mediaPaths:["photos/test.jpg"]}]);
    expect(await page(true,"unknown")).toHaveLength(2);
    expect(JSON.stringify(index)).not.toMatch(/first tie|another folder|test.jpg/);
    await expect(readMessages(store,index.checkpoint,second,thread.rows,0,signal)).rejects.toThrow(/changed/);
  });

  it("finds full text, sender, participant and folder without projecting other records or guessing legacy identities",async()=>{
    const store=await setup();
    const bad=message(first,"needle",null);
    bad.value.conversationId=second;
    await store.append(digest,null,[
      message(first,"x".repeat(8100)+"Needle",null,{sender:"Taylor"}),message(first,"other",null),
      message(second,"filtered",null),bad,{kind:"post",id:"p",value:{text:"needle"}},
      {kind:"data",id:"d",value:{message:{text:"needle"}}},
      {kind:"message",id:"old",value:{message:{text:"needle"},title:"Weekend plans"}},
    ],null);
    const index=(await scan(store," NEEDLE "))!;
    expect(index.ungrouped).toBe(2);
    expect(index.threads).toMatchObject([{id:first,total:2,rows:[{row:0}]}]);
    expect((await scan(store,"taylor"))?.threads[0]?.rows).toHaveLength(1);
    expect((await scan(store,"Zoë"))?.threads).toHaveLength(2);
    expect((await scan(store,"fictional_2"))?.threads).toMatchObject([{id:second}]);
    expect((await scan(store,"weekend"))?.threads[0]?.rows).toHaveLength(2);
    expect((await scan(store,"unknown"))?.threads).toHaveLength(0);
  });

  it("loads just the needed batches for 25-row pages, rejecting a stale selection after resume",async()=>{
    const store=await setup();
    const start=await store.append(digest,null,Array.from({length:26},(_,n)=>message(first,String(n),n)),"next");
    const index=(await scan(store))!;
    const read=(page:number)=>readMessages(store,index.checkpoint,first,index.threads[0]!.rows,page,signal);
    const batch=vi.spyOn(store,"batch");
    expect(await read(0)).toHaveLength(25);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(await read(1)).toMatchObject([{text:"25"}]);
    await expect(read(2)).rejects.toThrow();
    await store.append(digest,start.checkpoint,[message(first,"more",27)],null);
    await expect(read(0)).rejects.toThrow(/changed/);
  });

  it("isolates profiles with the same folder and drops cancelled or mismatched reads",async()=>{
    const a=await setup("fictional-a"), b=await setup("fictional-b");
    await a.append(digest,null,[message(first,"secret",0)],null);
    await b.append(digest,null,[message(first,"other",0)],null);
    const index=(await scan(a))!;
    expect((await scan(b,"secret"))?.threads).toHaveLength(0);
    await expect(readMessages(b,index.checkpoint,first,index.threads[0]!.rows,0,signal)).rejects.toThrow();
    await expect(scanConversations(a,"b".repeat(64),"",signal,vi.fn())).rejects.toThrow();
    const controller=new AbortController();
    await expect(scanConversations(a,digest,"",controller.signal,()=>controller.abort())).rejects.toThrow();
    const page=new AbortController();
    const pending=readMessages(a,index.checkpoint,first,index.threads[0]!.rows,0,page.signal);
    page.abort();
    await expect(pending).rejects.toThrow();
  });
});
