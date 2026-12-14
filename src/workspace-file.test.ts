import "fake-indexeddb/auto";
import {IDBFactory, IDBObjectStore} from "fake-indexeddb";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {invoke} from "@tauri-apps/api/core";
import {exportWorkspaceFile, recoverWorkspaceFile, selectBackupFile} from "./workspace-file";
import {HistoryStore} from "./history-store";
import {createProfile} from "./profiles";
import {deleteSnapshot, loadSnapshot, saveSnapshot, seal} from "./vault";
import {HISTORY_PAGES, openVaultDatabase} from "./vault-db";
import {parseBackup} from "./backup";
import type {ImportedArchive} from "./social-model";

vi.mock("@tauri-apps/api/core", () => ({invoke: vi.fn()}));
const profile = createProfile([], "Fictional Robin", () => "fictional-stream-owner", 1);
const owner = profile.id, source = "c".repeat(64);
const archive: ImportedArchive = {
  sourceSha256: source,
  report: {archiveName:"fictional.zip",totalFiles:3,totalUncompressedBytes:1000,displayedFiles:0,
    entries:[],sections:[],formatHint:"JSON"},
  social: {posts:[],conversations:[],dataCategories:[],filesRead:0,jsonFilesRead:0,htmlFilesRead:0,
    filesSkipped:0,warnings:[],formatHint:"JSON"},
};
const path = "fictional.offlinevault";
const size = (s: string) => new TextEncoder().encode(s).length;
let lines: string[], index: number, pending: string[] | null;
beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal("navigator", {locks:{request: (_: string, _options: unknown, run: (lock: object) => Promise<void>) => run({})}});
  lines = [];
  pending = null;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    const {stream, chunk, offset, commit} = args as {stream?: boolean; chunk?: string; offset:number; commit:boolean};
    if (command === "start_backup_transfer") {
      index = 0;
      pending = stream ? [] : null;
      return ["token",stream ? 352*1024*1024 : size(lines.join("")),true];
    }
    if (command === "transfer_backup_chunk") {
      if (pending && chunk) {
        pending.push(chunk);
        return [offset + size(chunk),""];
      }
      const row = lines[index++]!;
      return [offset + size(row),row];
    }
    if (command !== "end_backup_transfer") throw Error("Unexpected command");
    if (commit && pending) lines = pending;
    pending = null;
  });
});
afterEach(() => {vi.restoreAllMocks(); vi.unstubAllGlobals();});

async function seed() {
  const key = await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
  const snapshot = await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(owner,snapshot,null);
  const store = await HistoryStore.open(owner,snapshot,key);
  let point = null;
  for(let i=0;i<6;i++){
    point = (await store.append(source,point,[{kind:"post",id:String(i),value:{text:"Fictional private entry"}}],String(i))).checkpoint;
  }
  await exportWorkspaceFile(path,profile,snapshot,key);
  return {snapshot,key,point};
}

async function count() {
  const db = await openVaultDatabase();
  try {
    const tx = db.transaction(HISTORY_PAGES);
    const req = tx.objectStore(HISTORY_PAGES).count();
    return await new Promise<number>((resolve,reject)=>{
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {db.close();}
}

describe("authenticated streamed recovery",()=>{
  it("selects just the descriptor and installs only after exact EOF, then resumes",async()=>{
    const capture = vi.spyOn(HistoryStore.prototype,"captureBackup");
    const {snapshot,key,point} = await seed();
    expect(capture).not.toHaveBeenCalled();
    expect(lines.length).toBe(8);
    expect(lines.join("")).not.toContain("Fictional private entry");
    expect(()=>parseBackup(lines[0]!.slice(9))).toThrow();
    const backup = await selectBackupFile(path);
    expect(index).toBe(1);
    await expect(recoverWorkspaceFile(backup,key,commit=>commit())).rejects.toThrow(/already has/);
    expect(await count()).toBe(6);
    await deleteSnapshot(owner,snapshot.revision);
    await recoverWorkspaceFile(backup,key,async commit=>{
      expect(index).toBe(lines.length);
      expect(await loadSnapshot(owner)).toBeNull();
      await commit();
    });
    const store = await HistoryStore.open(owner,(await loadSnapshot(owner))!,key);
    expect(await store.verifyCheckpoint()).toMatchObject({checkpoint:point,manifest:{records:6}});
    expect((await store.append(source,point,[],null)).manifest.completed).toBe(true);
  });

  it.each(["missing","order","mixed","extra","header","wrong key","damage"])("rejects %s before catalog publication",async fault=>{
    const {snapshot,key} = await seed();
    const prior = lines;
    await exportWorkspaceFile(path,profile,snapshot,key);
    const backup = await selectBackupFile(path);
    await deleteSnapshot(owner,snapshot.revision);
    const publish = vi.fn(async (commit:()=>Promise<void>)=>commit());
    if(fault==="missing") lines.pop();
    if(fault==="order") [lines[5],lines[6]]=[lines[6]!,lines[5]!];
    if(fault==="mixed") lines[6]=prior[6]!;
    if(fault==="extra") lines.push(lines[6]!);
    if(fault==="header") lines[0]=prior[0]!;
    if(fault==="damage") lines[6]=(lines[6]![0]==="A"?"B":"A")+lines[6]!.slice(1);
    const secret = fault==="wrong key" ? await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["decrypt"]) : key;
    await expect(recoverWorkspaceFile(backup,secret,publish)).rejects.toThrow();
    expect(publish).not.toHaveBeenCalled();
    expect(await loadSnapshot(owner)).toBeNull();
    expect(await count()).toBe(0);
  });

  it("reclaims abandoned scratch pages when storage runs out during staging and cleanup",async()=>{
    const {snapshot,key} = await seed();
    const backup = await selectBackupFile(path);
    await deleteSnapshot(owner,snapshot.revision);
    const publish = vi.fn(async (commit:()=>Promise<void>)=>commit());
    const originalAdd = IDBObjectStore.prototype.add;
    const originalDelete = IDBObjectStore.prototype.delete;
    let full=false;
    const quota = new DOMException("Fictional full device","QuotaExceededError");
    const add = vi.spyOn(IDBObjectStore.prototype,"add").mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name===HISTORY_PAGES && Array.isArray(args[1]) && args[1][0]===0 && args[1][3]===3){
        full=true;
        throw quota;
      }
      return originalAdd.apply(this,args);
    });
    const remove = vi.spyOn(IDBObjectStore.prototype,"delete").mockImplementation(function(this:IDBObjectStore,...args){
      if(full && this.name===HISTORY_PAGES) throw quota;
      return originalDelete.apply(this,args);
    });
    try {
      await expect(recoverWorkspaceFile(backup,key,publish)).rejects.toThrow("Storage is full");
      expect(publish).not.toHaveBeenCalled();
      expect(await loadSnapshot(owner)).toBeNull();
      expect(await count()).toBe(3);
    } finally {add.mockRestore();remove.mockRestore();}
    await recoverWorkspaceFile(backup,key,publish);
    expect(publish).toHaveBeenCalledOnce();
    expect(await count()).toBe(6);
  });

  it("rolls back a quota failure midway through the final move and permits retry",async()=>{
    const {snapshot,key} = await seed();
    const backup = await selectBackupFile(path);
    await deleteSnapshot(owner,snapshot.revision);
    const original = IDBObjectStore.prototype.add;
    const spy = vi.spyOn(IDBObjectStore.prototype,"add").mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name===HISTORY_PAGES && Array.isArray(args[1]) && args[1][0]===owner && args[1][2]===3)
        throw new DOMException("Fictional failure","QuotaExceededError");
      return original.apply(this,args);
    });
    try {
      await expect(recoverWorkspaceFile(backup,key,commit=>commit())).rejects.toThrow("Storage is full");
    } finally {spy.mockRestore();}
    expect(await loadSnapshot(owner)).toBeNull();
    expect(await count()).toBe(0);
    await recoverWorkspaceFile(backup,key,commit=>commit());
    expect(await count()).toBe(6);
  });

  it("cancels a transfer before the commit and keeps the previous file",async()=>{
    const {snapshot,key} = await seed();
    const prior = lines;
    const controller = new AbortController();
    const implementation = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation(async (...args)=>{
      const result = await implementation(...args);
      if(pending?.length===4) controller.abort();
      return result;
    });
    await expect(exportWorkspaceFile(path,profile,snapshot,key,controller.signal)).rejects.toMatchObject({name:"AbortError"});
    expect(lines).toBe(prior);
    expect(pending).toBeNull();
  });
});
