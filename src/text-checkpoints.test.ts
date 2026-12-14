import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseBackup, validateRecoveredArchive } from "./backup";
import { openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace } from "./history-backup";
import { packImageVector } from "./image-checkpoints";
import { HistoryStore } from "./history-store";
import { PROFILE_COLORS } from "./profiles";
import type { ImportedArchive } from "./social-model";
import { buildTextIndex, validateTextIndexes, type SaveIndex } from "./text-checkpoints";
import { fingerprint, packVector, textChunks, validIndex, type TextIndex } from "./text-index";
import { deleteSnapshot, loadSnapshot, saveSnapshot, seal, unseal } from "./vault";

const source = "a".repeat(64), model = "synthetic-v1";
const profile = { id: "fictional-index-owner", displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 123 };
function preview(count = 49): ImportedArchive {
  return {
    sourceSha256: source,
    report: {archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 2000,
      displayedFiles: 0, entries: [], sections: []},
    social: {posts: Array.from({length:count}, (_,i) => ({id:String(i),timestamp:null,author:null,
      text:"Fictional row " + i,sourcePath:"posts.json",mediaCount:0})),
      conversations:[],dataCategories:[],filesRead:1,jsonFilesRead:1,htmlFilesRead:0,filesSkipped:0,
      formatHint:"JSON",warnings:[]},
  };
}
const embed = async (texts: string[]) => ({modelRevision:model,vectors:texts.map(()=>[1,2])});
function options(archive: ImportedArchive, save: SaveIndex) {
  return { archive, save, chunks: textChunks(archive), revision:model, embed,
    active:()=>true, pause:()=>false, progress:vi.fn(), now:()=>0 };
}

async function paused(archive = preview()) {
  const writes: ImportedArchive[] = [];
  let stop = false;
  await buildTextIndex({ ...options(archive,async next=>{writes.push(next);}),
    pause:()=>stop, progress:n=>{if(n===32)stop=true;} });
  expect(writes.map(a=>a.textCheckpoint?.index.vectors.length)).toEqual([16,32]);
  return writes[1]!;
}

describe("text indexing checkpoints", () => {
  beforeEach(()=>{globalThis.indexedDB=new IDBFactory();});

  it("keeps a complete index separate until the last batch commits", async () => {
    const archive=preview();
    const old: TextIndex={version:1,fingerprint:await fingerprint(textChunks(archive)),modelRevision:"older",
      dimensions:2,vectors:Array(49).fill(packVector([1,0]))};
    const saved=await paused({...archive,textIndex:old});
    expect(saved.textIndex).toBe(old);
    expect(validIndex(saved.textCheckpoint!.index,old.fingerprint,model,49)).toBe(false);
    const calls=vi.fn(embed), persist=vi.fn(async (_a: ImportedArchive)=>{});
    await buildTextIndex({...options(saved,persist),embed:calls});
    expect(calls.mock.calls.map(([texts])=>texts[0])).toEqual(["Fictional row 32","Fictional row 48"]);
    expect(persist).toHaveBeenCalledTimes(1);
    const final=persist.mock.calls[0]![0];
    expect(final.textCheckpoint).toBeUndefined();
    expect(validIndex(final.textIndex,old.fingerprint,model,49)).toBe(true);
    expect(saved.textCheckpoint!.index.vectors).toHaveLength(32);
  });

  it.each(["source","text","model","total"] as const)("restarts from zero for changed %s", async change=>{
    const archive=await paused();
    if(change==="source") archive.sourceSha256="b".repeat(64);
    if(change==="text") archive.social.posts[0]!.text="Different section";
    if(change==="model") archive.textCheckpoint!.index.modelRevision="earlier";
    if(change==="total") archive.textCheckpoint!.total=50;
    const calls=vi.fn(embed);
    await buildTextIndex({...options(archive,async()=>{}),embed:calls});
    expect(calls.mock.calls[0]![0][0]).toBe(archive.social.posts[0]!.text);
  });

  it("rejects invalid partial metadata, vector data and ZIP identity on recovery",async()=>{
    const saved=await paused();
    const cp=saved.textCheckpoint!;
    for(const bad of [{...cp,sourceSha256:"b".repeat(64)}, {...cp,total:32}, {...cp,version:2},
      ...["!!","AAA=","fwB="].map(badVector=>({...cp,index:{...cp.index,vectors:[badVector]}}))]) {
      expect(()=>validateRecoveredArchive({...saved,textCheckpoint:bad})).toThrow();
    }
    expect(()=>validateRecoveredArchive(saved)).not.toThrow();
    expect(()=>validateTextIndexes(undefined,cp,undefined)).toThrow();
  });

  it("uses one encoded size limit across the finished index and checkpoint", async()=>{
    const cp=(await paused()).textCheckpoint!;
    const packed=packVector(Array(4096).fill(1));
    const large={...cp.index,dimensions:4096,vectors:Array(4700).fill(packed)};
    expect(()=>validateTextIndexes(large,{...cp,total:5000,index:large},source)).toThrow(/combined/);
  });

  it("flushes on elapsed time and bounded intervals without changing earlier saves",async()=>{
    const counts:number[]=[];
    let now=0;
    await buildTextIndex({...options(preview(305),async next=>{counts.push((next.textCheckpoint?.index??next.textIndex!).vectors.length);}),
      now:()=>now, progress:n=>{if(n===32)now=60_000;}});
    expect(counts).toEqual([16,32,288,305]);
  });

  it.each(["short","dimension","revision","nan"])("discards a faulty %s batch",async kind=>{
    const save=vi.fn();
    await expect(buildTextIndex({...options(preview(),save),embed:async texts=>{
      const result=await embed(texts);
      if(kind==="short")result.vectors.pop();
      if(kind==="dimension")result.vectors[1]=[1];
      if(kind==="revision")result.modelRevision="different";
      if(kind==="nan")result.vectors[0]=[1,NaN];
      return result;
    }})).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });

  it("never commits a late batch after the active profile closes",async()=>{
    let live=true;
    const save=vi.fn();
    await buildTextIndex({...options(preview(),save),active:()=>live,embed:async texts=>{
      live=false; return embed(texts);
    }});
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps the previous checkpoint intact if storage rejects an update", async()=>{
    const saved=await paused();
    const before=structuredClone(saved);
    await expect(buildTextIndex(options(saved,async()=>{throw Error("storage full");}))).rejects.toThrow("storage full");
    expect(saved).toEqual(before);
  });

  it("allows a legacy preview to finish without writing an unbound checkpoint",async()=>{
    const save=vi.fn();
    const old=preview();delete old.sourceSha256;
    await buildTextIndex(options(old,save));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]![0].textIndex.vectors).toHaveLength(49);
  });

  it.each([false,true])("protects an index through PIN rotation and backup recovery, history=%s",async history=>{
    const owner=profile.id, archive=preview();
    const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const initial=await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner,initial,null);
    if(history) {
      const store=await HistoryStore.open(owner,initial,key);
      await store.append(source,null,[{kind:"post",id:"row",value:{text:"private"}}],"history-cursor");
    }
    const candidate=await paused(archive);
    candidate.imageIndex = {
      version: 1, sourceSha256: source, selectionSha256: "b".repeat(64),
      modelRevision: "mediapipe:1.2.2:" + "c".repeat(64), total: 4,
      slots: [packImageVector(Array(768).fill(0.5)), null],
    };
    expect(() => validateRecoveredArchive({...candidate, imageIndex: {...candidate.imageIndex, slots: ["bad"]}})).toThrow();
    const next=await seal(owner,candidate,key,initial.salt,initial.epoch);
    const oversized={...next,ciphertext:new ArrayBuffer((history?88:90)*1024*1024+1)};
    await expect(saveSnapshot(owner,oversized,initial.revision,undefined,{indexWrite:true})).rejects.toThrow(/backup limit/);
    expect((await loadSnapshot(owner))!.revision).toBe(initial.revision);
    const cancelled=new AbortController();cancelled.abort();
    await expect(saveSnapshot(owner,next,initial.revision,cancelled.signal,{indexWrite:true})).rejects.toThrow();
    expect((await loadSnapshot(owner))!.revision).toBe(initial.revision);
    await saveSnapshot(owner,next,initial.revision,undefined,{indexWrite:true});
    await expect(saveSnapshot(owner,initial,initial.revision,undefined,{indexWrite:true})).rejects.toThrow();
    await expect(unseal("other-profile",next,key)).rejects.toThrow();
    await expect(unseal(owner,{...next,epoch:crypto.randomUUID()},key)).rejects.toThrow();
    const store=await HistoryStore.open(owner,next,key);
    const changed=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const rotated=await store.rotateCredentials(changed,crypto.getRandomValues(new Uint8Array(16)),"pin");
    await expect(unseal(owner,rotated,key)).rejects.toThrow();
    const backup=await prepareWorkspaceBackup(profile,rotated,changed);
    expect(backup).not.toContain(model);
    const recovered=await openWorkspaceBackup(parseBackup(backup),changed);
    await deleteSnapshot(owner,rotated.revision);
    await restoreRecoveredWorkspace(owner,recovered,changed);
    const saved=(await loadSnapshot(owner))!;
    const restored=await unseal(owner,saved,changed);
    expect(restored.imageIndex).toEqual(candidate.imageIndex);
    expect(restored.textCheckpoint).toEqual(candidate.textCheckpoint);
    const again=await HistoryStore.open(owner,saved,changed);
    expect((await again.checkpoint())?.manifest.nextCursor).toBe(history?"history-cursor":undefined);
    const calls=vi.fn(embed);
    await buildTextIndex({...options(restored,async()=>{}),embed:calls});
    expect(calls.mock.calls[0]![0][0]).toBe("Fictional row 32");
  });
});
