import "fake-indexeddb/auto";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HistoryImportSession, type NativeHistoryReader, type NativeHistoryRequest } from "./history-import";
import { HISTORY_READER_REVISION, parseReaderCursor } from "./history-receipt";
import { HistoryStore } from "./history-store";
import { parseBackup } from "./backup";
import { openWorkspaceBackup, prepareWorkspaceBackup, restoreRecoveredWorkspace } from "./history-backup";
import { importHistory, historyImportError } from "./history-run";
import { packImageVector } from "./image-checkpoints";
import { deleteSnapshot, saveSnapshot, seal, loadSnapshot, unseal } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_DATABASE } from "./vault-db";
import { PROFILE_COLORS } from "./profiles";
import type { ImportedArchive } from "./social-model";
import unicodeContract from "../fixtures/history-reader-v2.json";

const owner = "fictional-import-owner", source = "a".repeat(64), path = "C:/fictional-source.zip";
const archive: ImportedArchive = {
  sourceSha256: source,
  report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0, displayedFiles: 0, entries: [], sections: [], formatHint: "JSON"},
  social: {posts: [], conversations: [], dataCategories: [], filesRead: 0, jsonFilesRead: 0, htmlFilesRead: 0, filesSkipped: 0, warnings: [], formatHint: "JSON"},
};
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
async function id(request: NativeHistoryRequest, entry: number, member: string, ordinal: number) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(
    JSON.stringify([HISTORY_READER_REVISION, request.expected, entry, member, ordinal]))));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}
async function batch(request: NativeHistoryRequest) {
  const cursor = parseReaderCursor(request.cursor, request.owner, request.epoch, request.expected);
  const member = cursor.document ? "posts/two.json" : "posts/one.json";
  const entry = cursor.document ? 8 : 4;
  const next = cursor.document ? null : JSON.stringify({...cursor, document: cursor.offset ? 1 : 0, offset: cursor.offset ? 0 : 1});
  return {
    parserRevision: HISTORY_READER_REVISION, owner: request.owner, epoch: request.epoch, sourceSha256: request.expected,
    candidateFiles: 2, documentIndex: cursor.document, document: {entryIndex: entry, sourcePath: member, format: "JSON"},
    records: [{kind: "post", id: await id(request, entry, member, cursor.offset), sourceOrdinal: cursor.offset,
      value: {id: member + "#" + cursor.offset, timestamp: null, author: null, text: "Fictional private post", mediaCount: 0, mediaPaths: [], sourcePath: member}}],
    nextCursor: next, diagnostic: null as string | null,
  };
}
async function setup(reader: NativeHistoryReader = batch) {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const snapshot = {...await seal(owner, archive, key, crypto.getRandomValues(new Uint8Array(16))), credential: "pin" as const};
  await saveSnapshot(owner, snapshot, null);
  const controller = new AbortController();
  return {key, snapshot, controller, store: await HistoryStore.open(owner, snapshot, key),
    session: await HistoryImportSession.open(owner, snapshot, key, controller.signal, reader)};
}
async function raw() {
  const db = await openVaultDatabase();
  try { return await new Promise<unknown[]>((resolve, reject) => {
    const tx = db.transaction(HISTORY_PAGES), request = tx.objectStore(HISTORY_PAGES).getAll();
    tx.oncomplete = () => resolve(request.result); tx.onabort = () => reject(tx.error);
  }); } finally { db.close(); }
}

describe("resumable saved history", () => {
  it("continues a legacy cursor but refuses to change layouts midway", async () => {
    const {session} = await setup(async request => {
      const page = await batch(request);
      if (page.nextCursor) page.nextCursor = JSON.stringify({...JSON.parse(page.nextCursor), version: request.cursor ? 3 : 2});
      return page;
    });
    await session.step(path);
    await expect(session.step(path)).rejects.toThrow();
    expect(await raw()).toHaveLength(1);
  });

  it.each(["missing","corrupt","orphan"])("stops before opening the ZIP when older history is %s",async fault=>{
    const {session,key,snapshot,store}=await setup();
    await session.step(path);
    const second=await session.step(path);
    const db=await openVaultDatabase();
    try {
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction([HISTORY_PAGES,HISTORY_HEADS],"readwrite");
        const pages=tx.objectStore(HISTORY_PAGES);
        const position=[owner,second.checkpoint.runId,0];
        if(fault==="missing") pages.delete(position);
        else if(fault==="orphan") tx.objectStore(HISTORY_HEADS).delete(owner);
        else {
          const read=pages.get(position);
          read.onsuccess=()=>{
            const page=read.result;
            // Deterministically invalidate the authentication tag.
            const bytes=new Uint8Array(page.box.ciphertext);
            bytes[bytes.length-1]=bytes[bytes.length-1]! ^ 1;
            pages.put(page,position);
          };
        }
        tx.oncomplete=()=>resolve(); tx.onabort=()=>reject(tx.error);
      });
    } finally { db.close(); }
    const prior=await raw(), checkpoint=await store.checkpoint();
    if(fault!=="orphan") expect((await store.batch(1)).records).toHaveLength(1);
    const reader=vi.fn(batch);
    const reopened=await HistoryImportSession.open(owner,snapshot,key,new AbortController().signal,reader);
    const failure=await reopened.step(path).then(()=>null,error=>error);
    expect(historyImportError(failure)).toContain("verify all saved batches");
    expect(reader).not.toHaveBeenCalled();
    expect(await store.checkpoint()).toEqual(checkpoint);
    expect(await raw()).toEqual(prior);
  });

  it("validates the full saved prefix once per session, including after a lost progress notification",async()=>{
    const {key:workspaceKey,snapshot,store}=await setup();
    const capture=vi.spyOn(HistoryStore.prototype,"verifyCheckpoint");
    const reader=vi.fn(batch);
    const args={owner,snapshot,workspaceKey,path,reader,signal:new AbortController().signal,pause:()=>false};
    try {
      await expect(importHistory({...args,progress:()=>{throw Error("Fictional interruption");}})).rejects.toThrow("interruption");
      const prior=(await store.checkpoint())!;
      expect(prior.manifest.records).toBe(1);
      const done=await importHistory({...args,progress:()=>{}});
      expect(done).toMatchObject({records:3,pages:3,completed:true});
      expect(reader.mock.calls[1]![0].cursor).toEqual(prior.manifest.nextCursor);
      expect(reader).toHaveBeenCalledTimes(3);
      expect(capture).toHaveBeenCalledTimes(2);
    } finally { capture.mockRestore(); }
  });

  it.each(["page","manifest","precommit"])("rolls back a failed %s after prior commits and retries exactly once",async fault=>{
    const {session,key:workspaceKey,snapshot,store}=await setup();
    const first=await session.step(path);
    const prior=await store.captureBackup();
    const reader=Object.assign(vi.fn(batch),{close:vi.fn(async()=>{})});
    const progress=vi.fn();
    const options={owner,snapshot,workspaceKey,path,reader,progress,signal:new AbortController().signal,pause:()=>false};
    const quota=()=>new DOMException("Fictional quota failure","QuotaExceededError");
    const {put,add}=IDBObjectStore.prototype;
    const addSpy=vi.spyOn(IDBObjectStore.prototype,"add").mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name===HISTORY_PAGES && fault==="page") throw quota();
      return add.apply(this,args);
    });
    const putSpy=vi.spyOn(IDBObjectStore.prototype,"put").mockImplementation(function(this:IDBObjectStore,...args){
      if(this.name===HISTORY_HEADS && fault==="manifest") throw quota();
      const result=put.apply(this,args);
      if(this.name===HISTORY_HEADS && fault==="precommit") result.onsuccess=()=>this.transaction.abort();
      return result;
    });
    try {
      const result=importHistory(options);
      if(fault==="precommit") await expect(result).rejects.toThrow();
      else await expect(result).rejects.toMatchObject({name:"QuotaExceededError"});
    } finally { addSpy.mockRestore(); putSpy.mockRestore(); }
    expect(progress).not.toHaveBeenCalled();
    expect(reader.close).toHaveBeenCalledOnce();
    expect(await store.captureBackup()).toEqual(prior);
    expect((await importHistory(options)).completed).toBe(true);
    expect(reader.mock.calls.slice(0,2).map(([r])=>r.cursor)).toEqual([first.manifest.nextCursor,first.manifest.nextCursor]);
    expect(progress.mock.calls.map(([m])=>m.records)).toEqual([2,3]);
    expect(await raw()).toHaveLength(3);
  });

  it.each([{}, {views:-1}, {shares:2.5}, {likes:"2"}, {comments:[]}, {likes:1, reach:1}, {views:2**53}])(
    "rejects malformed optional post counters before writing %j", async engagement=>{
      const {session,store}=await setup(async request=>{
        const page=await batch(request);
        Object.assign(page.records[0]!.value,{engagement});
        return page;
      });
      await expect(session.step(path)).rejects.toThrow(/authenticated source/);
      expect(await store.checkpoint()).toBeNull();
    });

  it("drains a paused step and reopens without replaying saved records", async () => {
    const {key:workspaceKey, snapshot, store}=await setup();
    const close=vi.fn(async()=>{});
    const reader=Object.assign(vi.fn(batch),{close});
    const progress=vi.fn();
    const run={owner,snapshot,workspaceKey,path,reader,progress,signal:new AbortController().signal};
    const first=await importHistory({...run,pause:()=>true});
    expect(first).toMatchObject({records:1,pages:1,completed:false,totals:{skipped:0,unsupported:0,candidates:2}});
    expect(close).toHaveBeenCalledTimes(1);
    const completed=await importHistory({...run,pause:()=>false});
    expect(completed).toMatchObject({records:3,pages:3,completed:true});
    expect(reader.mock.calls[1]![0].cursor).toBe(first.nextCursor);
    expect(progress.mock.calls.map(([manifest])=>manifest.records)).toEqual([1,2,3]);
    expect((await store.checkpoint())!.manifest).toEqual(completed);
    await importHistory({...run,pause:()=>false});
    expect(reader).toHaveBeenCalledTimes(3);
  });

  it("cancels an in-flight step without publishing it or any late progress", async () => {
    const {key:workspaceKey,snapshot,controller,store}=await setup();
    const progress=vi.fn(),close=vi.fn(async()=>{});
    const reader=Object.assign(async(request:NativeHistoryRequest)=>{
      if(request.cursor) controller.abort();
      return batch(request);
    },{close});
    await expect(importHistory({owner,snapshot,workspaceKey,path,reader,progress,signal:controller.signal,
      pause:()=>false})).rejects.toThrow();
    expect(progress).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalled();
    expect((await store.checkpoint())!.manifest.records).toBe(1);
  });

  it("counts document warnings only once and restores them through version 4",async()=>{
    const {key:workspaceKey,snapshot,controller}=await setup();
    const reader=async(request:NativeHistoryRequest)=>{
      const value=await batch(request);
      value.records=[];
      if(!request.cursor) {
        value.nextCursor=JSON.stringify({...JSON.parse(value.nextCursor!),document:1,offset:0});
        value.diagnostic="invalid-json";
      } else value.diagnostic="unsupported-html-encoding";
      return value;
    };
    const end=await importHistory({owner,snapshot,workspaceKey,path,reader,signal:controller.signal,
      progress:()=>{},pause:()=>false});
    expect(end).toMatchObject({completed:true,records:0,totals:{candidates:2,skipped:1,unsupported:1}});
    const profile={id:owner,displayName:"Fictional",accent:PROFILE_COLORS[0],createdAt:1};
    const content=await prepareWorkspaceBackup(profile,snapshot,workspaceKey);
    const saved=await openWorkspaceBackup(parseBackup(content),workspaceKey);
    expect((await HistoryStore.verifyBackup(owner,snapshot,workspaceKey,saved.history!)).totals).toEqual(end.totals);
  });

  it("resumes a partial v4 backup after an image save invalidates the old import session",async()=>{
    const reader=vi.fn(batch);
    const {key,snapshot,session,controller}=await setup(reader);
    const first=await session.step(path);
    const imageIndex={version:1 as const,modelRevision:"mediapipe:1.2.2:"+"c".repeat(64),sourceSha256:source,
      selectionSha256:"b".repeat(64),total:4,slots:[packImageVector(Array(768).fill(0.5)),null]};
    const next={...await seal(owner,{...archive,imageIndex},key,snapshot.salt,snapshot.epoch),credential:snapshot.credential};
    await saveSnapshot(owner,next,snapshot.revision,undefined,{indexWrite:true});
    await expect(session.step(path)).rejects.toThrow(/changed/);
    controller.abort();
    const profile={id:owner,displayName:"Fictional",accent:PROFILE_COLORS[0],createdAt:1};
    const content=await prepareWorkspaceBackup(profile,next,key);
    expect(JSON.parse(content).version).toBe(4);
    const recovered=await openWorkspaceBackup(parseBackup(content),key);
    await deleteSnapshot(owner,next.revision);
    await restoreRecoveredWorkspace(owner,recovered,key);
    const restored=(await loadSnapshot(owner))!;
    const end=await importHistory({owner,snapshot:restored,workspaceKey:key,path,reader,signal:new AbortController().signal,
      progress:()=>{},pause:()=>false});
    expect(end).toMatchObject({completed:true,records:3});
    expect(reader).toHaveBeenCalledTimes(3);
    expect(reader.mock.calls[1]![0].cursor).toEqual(first.manifest.nextCursor);
    expect((await unseal(owner,restored,key)).imageIndex).toEqual(imageIndex);
  });

  it("keeps paths out of error guidance",()=>{
    expect(historyImportError("C:/fixture/private/filename")).not.toContain("private");
    expect(historyImportError("This ZIP does not match the workspace's verified original.")).toContain("differs");
    expect(historyImportError(new DOMException("","QuotaExceededError"))).toContain("Free space");
  });
});

describe("encrypted native history import coordination", () => {
  it("upgrades a version-2 vault without rewriting ciphertext and blocks older writers", async () => {
    const {key, snapshot, store} = await setup();
    await store.append(source, null, [], "legacy");
    const captured = await store.captureBackup();
    globalThis.indexedDB = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(VAULT_DATABASE, 2);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(SNAPSHOTS);
        request.result.createObjectStore(HISTORY_HEADS);
        request.result.createObjectStore(HISTORY_PAGES).createIndex("owner", "owner");
      };
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction([SNAPSHOTS, HISTORY_HEADS, HISTORY_PAGES], "readwrite");
        tx.objectStore(SNAPSHOTS).put(snapshot, owner);
        tx.objectStore(HISTORY_HEADS).put(captured.history!.head, owner);
        for (const page of captured.history!.pages) tx.objectStore(HISTORY_PAGES).put(page, [owner, page.runId, page.index]);
        tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => { db.close(); reject(tx.error); };
      };
      request.onerror = () => reject(request.error);
    });
    const upgraded = await HistoryStore.open(owner, snapshot, key);
    const after = await upgraded.captureBackup();
    expect(after.snapshot).toEqual(snapshot); expect(after.history).toEqual(captured.history);
    const db = await openVaultDatabase(); expect(db.version).toBe(3); db.close();
    await expect(new Promise((resolve, reject) => {
      const request = indexedDB.open(VAULT_DATABASE, 2);
      request.onsuccess = () => { request.result.close(); resolve(undefined); };
      request.onerror = () => reject(request.error);
    })).rejects.toMatchObject({name: "VersionError"});
  });

  it("accepts the Unicode record-identity fixture also checked by Rust", async () => {
    const {session, store} = await setup(async request => ({...structuredClone(unicodeContract), owner: request.owner, epoch: request.epoch}));
    expect((await session.step(path)).manifest.completed).toBe(true);
    expect((await store.page(0))[0]!.id).toBe(unicodeContract.records[0]!.id);
  });

  it.each(["message", "data"])("accepts canonical %s envelopes from the native protocol", async kind => {
    const {session, store} = await setup(async request => {
      const result = await batch(request);
      const member = kind === "message" ? "messages/inbox/fictional/message_1.html" : "personal_information/profile.json";
      result.document = {entryIndex: 4, sourcePath: member, format: kind === "message" ? "HTML" : "JSON"};
      const value = kind === "message"
        ? {conversationId: "messages/inbox/fictional", title: "Fictional", participants: [], sourcePath: member,
          message: {id: member + "#0", sender: "Fictional", text: "Hello", timestamp: null, attachments: 0, mediaPaths: []}}
        : {categoryId: "personal", categoryLabel: "Account & profile", record: {title: "Fictional", detail: "Example", timestamp: null, sourcePath: member}};
      return {...result, records: [{kind, sourceOrdinal: 0, id: await id(request, 4, member, 0), value}]};
    });
    await session.step(path); expect((await store.page(0))[0]!.kind).toBe(kind);
  });

  it("stores an explicit empty-candidate completion without reading again", async () => {
    const {session, store} = await setup(async request => ({...await batch(request), candidateFiles: 0, document: null, records: [], nextCursor: null}));
    expect((await session.step(path)).manifest.records).toBe(0);
    expect((await store.receipt(0))!.candidateFiles).toBe(0);
    expect((await session.step(path)).manifest.completed).toBe(true);
  });

  it("prevents generic append from bypassing an established reader checkpoint", async () => {
    const {session, store} = await setup();
    const saved = await session.step(path);
    await expect(store.append(source, saved.checkpoint, [], "unrelated")).rejects.toThrow("authenticated reader checkpoint");
    expect(await store.checkpoint()).toEqual({checkpoint: saved.checkpoint, manifest: saved.manifest});
  });

  it("resumes from authenticated checkpoints and preserves diagnostics through version-4 recovery", async () => {
    let reads = 0;
    const reader: NativeHistoryReader = async request => {
      reads++;
      const result = await batch(request);
      if (result.documentIndex === 1) { result.records = []; result.diagnostic = "invalid-json"; }
      return result;
    };
    const {key, snapshot, store, session, controller} = await setup(reader);
    const first = await session.step(path);
    expect(first.manifest.records).toBe(1);
    const reopened = await HistoryImportSession.open(owner, snapshot, key, controller.signal, reader);
    await reopened.step(path);
    const end = await reopened.step(path);
    expect(end.manifest.completed).toBe(true); expect(end.manifest.records).toBe(2);
    expect(end.manifest.readerRevision).toBe(HISTORY_READER_REVISION);
    expect((await store.receipt(2))!.diagnostic).toBe("invalid-json");
    expect(JSON.stringify(await raw())).not.toMatch(/invalid-json|Fictional private post|posts\/one/);
    expect(JSON.stringify(await store.checkpoint())).not.toContain("keyHex");
    const profile = {id: owner, displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1};
    const content = await prepareWorkspaceBackup(profile, snapshot, key);
    expect(JSON.parse(content).version).toBe(4);
    for (const version of [2, 3]) {
      const edited = JSON.parse(content); edited.version = version;
      await expect(openWorkspaceBackup(parseBackup(JSON.stringify(edited)), key)).rejects.toThrow();
    }
    const recovered = await openWorkspaceBackup(parseBackup(content), key);
    await deleteSnapshot(owner, snapshot.revision);
    await restoreRecoveredWorkspace(owner, recovered, key);
    const restored = await HistoryStore.open(owner, recovered.snapshot, key);
    expect(await restored.receipt(2)).toEqual(end.receipt);
    const after = await HistoryImportSession.open(owner, recovered.snapshot, key, controller.signal, reader);
    expect((await after.step(path)).manifest.completed).toBe(true); expect(reads).toBe(3);
  });

  it.each([
    ["owner", (b: any) => { b.owner = "fictional-other-owner"; }],
    ["generation", (b: any) => { b.epoch = crypto.randomUUID(); }],
    ["source", (b: any) => { b.sourceSha256 = "b".repeat(64); }],
    ["parser", (b: any) => { b.parserRevision = "unsupported"; }],
    ["position", (b: any) => { b.documentIndex = 1; }],
    ["empty candidates", (b: any) => { b.candidateFiles = 0; }],
    ["premature end", (b: any) => { b.nextCursor = null; }],
    ["repeated cursor", (b: any) => { const c = JSON.parse(b.nextCursor); c.offset = 0; b.nextCursor = JSON.stringify(c); }],
    ["duplicate IDs", (b: any) => { b.records.push(structuredClone(b.records[0])); }],
    ["forged ID", (b: any) => { b.records[0].id = "0".repeat(64); }],
    ["wrong ordinal", (b: any) => { b.records[0].sourceOrdinal = 1; }],
    ["legacy ID", (b: any) => { b.records[0].value.id = "unrelated"; }],
    ["invalid date", (b: any) => { b.records[0].value.timestamp = -1; }],
    ["external media", (b: any) => { b.records[0].value.mediaPaths = ["https://example.invalid/private.jpg"]; }],
    ["diagnostic with records", (b: any) => { b.diagnostic = "invalid-json"; }],
    ["unsafe document", (b: any) => { b.document.sourcePath = "../private.json"; }],
    ["unknown field", (b: any) => { b.unrecognized = true; }],
  ] as const)("rejects %s before writing", async (_name, edit) => {
    const {session, store} = await setup(async request => { const result = await batch(request); edit(result); return result; });
    await expect(session.step(path)).rejects.toThrow();
    expect(await store.checkpoint()).toBeNull(); expect(await raw()).toEqual([]);
  });

  it("refuses a replayed earlier response after committing its checkpoint", async () => {
    let previous: unknown;
    const {session, store} = await setup(async request => previous ??= await batch(request));
    await session.step(path);
    await expect(session.step(path)).rejects.toThrow();
    expect((await store.checkpoint())!.manifest.records).toBe(1);
  });

  it("compares resumed document fields independently of JSON property order", async () => {
    const {session} = await setup(async request => {
      const result = await batch(request);
      if (request.cursor) result.document = {format: result.document.format, sourcePath: result.document.sourcePath, entryIndex: result.document.entryIndex};
      return result;
    });
    await session.step(path); expect((await session.step(path)).manifest.records).toBe(2);
  });

  it("does not commit a late native result after lock/switch cancellation", async () => {
    let finish!: (value: unknown) => void, requested!: NativeHistoryRequest, ready!: () => void;
    const started = new Promise<void>(resolve => { ready = resolve; });
    const {session, store, controller} = await setup(request => { requested = request; ready(); return new Promise(resolve => { finish = resolve; }); });
    const result = session.step(path); await started; controller.abort(); finish(await batch(requested));
    await expect(result).rejects.toThrow(); expect(await store.checkpoint()).toBeNull();
  });

  it("retries the same source position after quota failure without duplicating records", async () => {
    const {session, store} = await setup();
    const original = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function(this: IDBObjectStore, ...args) {
      if (this.name === HISTORY_HEADS) throw new DOMException("Fictional quota failure", "QuotaExceededError");
      return original.apply(this, args);
    });
    try { await expect(session.step(path)).rejects.toThrow("Fictional quota"); } finally { spy.mockRestore(); }
    expect(await raw()).toEqual([]); expect(await store.checkpoint()).toBeNull();
    await session.step(path);
    expect((await store.checkpoint())!.manifest.records).toBe(1);
    expect((await store.page(0))[0]!.sourceOrdinal).toBe(0);
  });

  it("permits only one commit when separate sessions request the same checkpoint", async () => {
    let release!: () => void, calls = 0;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reader: NativeHistoryReader = async request => { if (++calls === 2) release(); await gate; return batch(request); };
    const {session, key, snapshot, controller, store} = await setup(reader);
    const second = await HistoryImportSession.open(owner, snapshot, key, controller.signal, reader);
    const results = await Promise.allSettled([session.step(path), second.step(path)]);
    expect(results.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect((await store.checkpoint())!.manifest.records).toBe(1);
  });

  it("rejects overlapping operations on one session", async () => {
    let release!: () => void, ready!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { ready = resolve; });
    const {session} = await setup(async request => { ready(); await gate; return batch(request); });
    const first = session.step(path); await started;
    await expect(session.step(path)).rejects.toThrow("already in progress"); release(); await first;
  });

  it("refuses a legacy generic checkpoint rather than rewriting or extending it", async () => {
    const {session, store} = await setup();
    const saved = await store.append(source, null, [], "legacy-opaque-cursor");
    await expect(session.step(path)).rejects.toThrow(); expect(await store.checkpoint()).toEqual(saved);
  });

  it("does not write when source reading fails or the saved generation changes", async () => {
    const {session, store, key, snapshot} = await setup(async () => { throw new Error("ZIP fingerprint mismatch"); });
    await expect(session.step(path)).rejects.toThrow("fingerprint mismatch");
    expect(await store.checkpoint()).toBeNull();
    const replacement = await seal(owner, archive, key, snapshot.salt);
    await saveSnapshot(owner, replacement, snapshot.revision);
    await expect(session.step(path)).rejects.toThrow(); expect(await raw()).toEqual([]);
  });

  it("cannot be retargeted to a replacement by mutating the caller's snapshot object", async () => {
    let reads = 0;
    const {session, key, snapshot} = await setup(async request => { reads++; return batch(request); });
    const replacement = await seal(owner, {...archive, sourceSha256: "b".repeat(64)}, key, snapshot.salt);
    await saveSnapshot(owner, replacement, snapshot.revision);
    Object.assign(snapshot, replacement);
    await expect(session.step(path)).rejects.toThrow(); expect(reads).toBe(0);
    expect(await (await HistoryStore.open(owner, replacement, key)).checkpoint()).toBeNull();
  });

  it("refuses unverified snapshots and owner relabelling before source access", async () => {
    const {key, snapshot, controller} = await setup();
    await expect(HistoryImportSession.open("fictional-other-owner", snapshot, key, controller.signal)).rejects.toThrow();
    const missing = {...archive}; delete missing.sourceSha256;
    const next = await seal(owner, missing, key, snapshot.salt);
    await saveSnapshot(owner, next, snapshot.revision);
    await expect(HistoryImportSession.open(owner, next, key, controller.signal)).rejects.toThrow("verified source");
  });

  it("enforces the UTF-8 record budget before writing", async () => {
    const {session, store} = await setup(async request => {
      const result = await batch(request), first = result.records[0]!;
      const cursor = JSON.parse(result.nextCursor!); cursor.offset = 500; result.nextCursor = JSON.stringify(cursor);
      result.records = await Promise.all(Array.from({length: 500}, async (_, index) => ({...first, sourceOrdinal: index,
        id: await id(request, 4, "posts/one.json", index), value: {...first.value, id: "posts/one.json#" + index, text: "🦊".repeat(2000)}})));
      return result;
    });
    await expect(session.step(path)).rejects.toThrow(); expect(await store.checkpoint()).toBeNull();
  });
});
