import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {describe, expect, it, vi} from "vitest";
import {openVaultDatabase, HISTORY_HEADS} from "./vault-db";
import {HistoryStore} from "./history-store";
import {deleteSnapshot, loadSnapshot, saveSnapshot, seal} from "./vault";
import {openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace} from "./history-backup";
import {parseBackup} from "./backup";
import {packHistory, unpackHistory} from "./history-frames";
import {createProfile} from "./profiles";
import type {ImportedArchive} from "./social-model";
import {HISTORY_READER_REVISION, type HistoryReceipt} from "./history-receipt";

// Small budgets exercise both sides of the format switch without large allocations.
vi.mock("./storage-limits", () => ({
  MAX_HISTORY_BACKUP_PAGES: 2, MAX_HISTORY_BACKUP_BYTES: 4096, MAX_STREAM_BYTES: 4096, LEGACY_HISTORY_BYTES: 1800,
  MAX_CIPHER_BYTES: 90 * 1024 * 1024,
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
  it.each([true,false])("authenticates compact partial backups and resumes them (reader %s)", async reader=>{
    globalThis.indexedDB = new IDBFactory();
    const profile=createProfile([],"Fictional Robin",()=>owner,1);
    const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const snapshot=await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner,snapshot,null);
    const store=await HistoryStore.open(owner,snapshot,key);
    const row={kind:"post" as const,id:"fictional",value:{text:"Private fictional entry".repeat(60)}};
    const first=await store.append(source,null,[row],"1",reader?receipt(0):undefined);
    const captured=(await store.captureBackup()).history!;
    const bytes=packHistory(snapshot,captured,reader);
    expect(unpackHistory(bytes,owner,snapshot).history).toEqual(captured);
    for(const edited of [bytes.slice(0,-1),new Uint8Array([...bytes,0]),bytes.slice().fill(255,0,4)]){
      expect(()=>unpackHistory(edited,owner,snapshot)).toThrow();
    }
    const content=await prepareWorkspaceBackup(profile,snapshot,key);
    expect(content).not.toContain("Private fictional entry");
    const portable=parseBackup(content);
    expect(portable.recoveryVersion).toBe(5);
    await deleteSnapshot(owner,snapshot.revision);
    for(const version of [2,3,4]){
      await expect(openWorkspaceBackup(parseBackup(JSON.stringify({...JSON.parse(content),version})),key)).rejects.toThrow();
    }
    const damaged=structuredClone(portable);
    const cipher=new Uint8Array(damaged.snapshot.ciphertext);
    cipher[0]=cipher[0]!^1;
    await expect(openWorkspaceBackup(damaged,key)).rejects.toThrow();
    expect(await loadSnapshot(owner)).toBeNull();
    const recovered=await openWorkspaceBackup(portable,key);
    expect(recovered.history).toEqual(captured);
    await restoreRecoveredWorkspace(owner,recovered,key);
    const restored=await HistoryStore.open(owner,recovered.snapshot,key);
    expect(await restored.verifyCheckpoint()).toEqual(first);
    const next=await restored.append(source,first.checkpoint,[],null,reader?receipt(1):undefined);
    expect(next.manifest.completed).toBe(true);
    expect(await restored.page(0)).toEqual([row]);
  });

  it("rebuilds counters from a legacy reader checkpoint using bounded verification",async()=>{
    globalThis.indexedDB = new IDBFactory();
    const key=await crypto.subtle.generateKey({name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
    const snapshot=await seal(owner,archive,key,crypto.getRandomValues(new Uint8Array(16)));
    await saveSnapshot(owner,snapshot,null);
    const store=await HistoryStore.open(owner,snapshot,key);
    const first=await store.append(source,null,[],"1",receipt(0));
    const head=(await store.captureBackup()).history!.head;
    const additionalData=new TextEncoder().encode(JSON.stringify(["offline.history.v1",owner,snapshot.epoch,head.runId,"manifest"]));
    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:head.box.iv,additionalData},key,head.box.ciphertext);
    const legacy=JSON.parse(new TextDecoder().decode(plain));
    delete legacy.totals;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},key,
      new TextEncoder().encode(JSON.stringify(legacy)));
    const db=await openVaultDatabase();
    const tx=db.transaction(HISTORY_HEADS,"readwrite");
    tx.objectStore(HISTORY_HEADS).put({...head,box:{iv,ciphertext}},owner);
    await new Promise<void>((resolve,reject)=>{
      tx.oncomplete=()=>resolve();
      tx.onabort=()=>reject(tx.error);
    });
    db.close();
    expect((await store.checkpoint())?.manifest.totals).toBeUndefined();
    const capture=vi.spyOn(store,"captureBackup");
    const next=await store.append(source,first.checkpoint,[],null,receipt(1));
    expect(capture).not.toHaveBeenCalled();
    expect(next.manifest.totals!.pageBytes).toBeGreaterThan(first.manifest.totals!.pageBytes);
    expect(await store.verifyCheckpoint()).toEqual(next);
  });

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
    const larger=await seal(owner,{...archive,social:{...archive.social,warnings:["x".repeat(3500)]}},
      key,snapshot.salt,snapshot.epoch);
    await expect(saveSnapshot(owner,larger,snapshot.revision)).rejects.toThrow(/backup limit/);
    expect((await loadSnapshot(owner))!.revision).toBe(snapshot.revision);
    expect(await store.checkpoint()).toEqual(previous);
    expect((await store.captureBackup()).history?.pages).toHaveLength(previous.manifest.pages);
  });
});
