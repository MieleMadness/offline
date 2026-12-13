import "fake-indexeddb/auto";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HistoryStore, type HistoryRecord } from "../history-store";
import { saveSnapshot, seal } from "../vault";
import { previewStats, savedStats } from "../dashboard";
import { remember, type Visit } from "../recent";
import type { ImportedArchive } from "../social-model";
import Dashboard from "./Dashboard";

const when = new Date(2024,0,1,0,15).valueOf()/1000;
const earlier = when - 3600;
const archive: ImportedArchive = {
  report: {archiveName:"demo.zip", formatHint:"JSON", totalFiles:1, totalUncompressedBytes:220, displayedFiles:1,
    entries:[{path:"photo.jpg", bytes:220, section:"photos", kind:"image"}], sections:[]},
  social: {
    filesRead:1, jsonFilesRead:1, htmlFilesRead:0, filesSkipped:0, warnings:[], formatHint:"JSON",
    posts:[when,null].map((timestamp,i)=>({id:String(i),timestamp,author:null,text:"post body",mediaCount:0,sourcePath:"posts.json"})),
    dataCategories:[{id:"personal",label:"Profile",fileCount:1,records:[
      {title:"Sensitive", detail:"private detail", sourcePath:"personal.json", timestamp:0},
    ]}],
    conversations:[1,3,2,4,5].map(count=>({
      id:String(count),title:"<Weekend>",participants:[],lastTimestamp:when,
      messages:Array.from({length:count},(_,i)=>({id:String(i),sender:"sender",text:"chat body",
        timestamp:i ? when : earlier, attachments:0})),
    })),
  },
};

describe("profile dashboard",()=>{
  it("uses local calendar boundaries and counts undated posts without inventing dates",()=>{
    const stats = previewStats(archive.social);
    expect(stats).toMatchObject({first:earlier,last:when,records:1,conversations:5,
      total:{posts:2,messages:15}, undated:{posts:1,messages:0}});
    expect(stats.years.map(y=>y.year)).toEqual(["2023","2024"]);
    expect(stats.years[0]?.months[11]).toEqual({messages:5,posts:0});
    expect(stats.years[1]?.months[0]).toEqual({messages:10,posts:1});
    expect(stats.top.map(t=>t.id)).toEqual(["5","4","3","2"]);
  });

  it("does not count missing content or placeholder account records",()=>{
    const stats = previewStats({...archive.social,
      posts:archive.social.posts.map(post=>({...post,text:" "})),
      dataCategories:archive.social.dataCategories.map(category=>({...category, records:category.records.map(record=>(
        {...record,detail:"Structured export data available in this file."}
      ))})),
    });
    expect(stats).toMatchObject({records:0,total:{posts:0,messages:15}});
  });

  it("aggregates committed batches independently, validates folders and aborts stale reads",async()=>{
    const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const owner = "fictional-dashboard", source = "b".repeat(64);
    const snapshot = await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner,snapshot,null);
    const store = await HistoryStore.open(owner,snapshot,key);
    const run = (signal = new AbortController().signal, digest = source)=>savedStats(store,digest,"",signal,vi.fn());
    expect(await run()).toBeNull();
    const message = (folder:string, id:string, timestamp:unknown):HistoryRecord => ({
      id,kind:"message",value:{conversationId:folder,sourcePath:"messages/"+id+".json",title:"Same",
        message:{timestamp,text:"private body"}},
    });
    const head = await store.append(source,null,[message("messages","a",when),
      {kind:"post",id:"1",value:{timestamp:null}},message("unverified","b",-1)],"next");
    expect(await run()).toMatchObject({complete:false,ungrouped:1,conversations:1,total:{messages:2,posts:1}});
    await store.append(source,head.checkpoint,[message("messages","c",earlier),
      {id:"2",kind:"data",value:{record:{detail:"private detail"}}}],null);
    const stats = await run();
    expect(stats).toMatchObject({complete:true, top:[{count:2}], records:1,undated:{posts:1,messages:1}});
    expect(JSON.stringify(stats)).not.toContain("private");
    await expect(run(undefined,"a".repeat(64))).rejects.toThrow();
    const controller = new AbortController();
    controller.abort();
    await expect(run(controller.signal)).rejects.toThrow();
  });

  it("keeps just three recent destinations and replaces a repeat with the latest position",()=>{
    const chat: Visit = {view:"messages",id:"1",title:"Chat",query:""};
    const photos: Visit = {view:"photos",page:3,query:""};
    const visits = remember([chat,photos,{...chat,id:"2"}],{...photos,page:6});
    expect(visits).toEqual([{...photos,page:6},chat,{...chat,id:"2"}]);
    expect(remember(visits,{...chat,id:"3"})).toEqual([{...chat,id:"3"},visits[0],chat]);
  });

  const render = (data:ImportedArchive) => renderToStaticMarkup(<Dashboard archive={data}
    sourceZip={null} profile={{id:"test",displayName:"Demo",accent:"#3B748B",createdAt:0}}
    saved={false} onOpen={vi.fn()} onClear={vi.fn()} onChange={vi.fn()}
    recent={[{view:"search",query:"private query",filter:"all",year:"all"}]}/>);
  it("shows shortcuts without echoing queries or content, and handles disconnected photos",()=>{
    const html = render(archive);
    expect(html).toContain("Last search");
    expect(html).toContain("&lt;Weekend&gt;");
    expect(html).toContain("Connect the original ZIP");
    expect(html).not.toMatch(/private|Sensitive|post body|chat body|<img/);
  });
  it("renders an honest empty state for a media-only inventory",()=>{
    const html = render({...archive,social:{...archive.social,posts:[],conversations:[],dataCategories:[]}});
    expect(html).toContain("No dated posts or messages");
    expect(html).not.toContain("Most active chats");
    expect(html).not.toContain("1970");
  });
});
