import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";

// Runs only in the isolated Windows test host. Keep long operations asynchronous
// so the driver can sample renderer memory while the importer is running.
const harness = `
  import {exportWorkspaceFile,selectBackupFile,recoverWorkspaceFile} from "./src/workspace-file";
  import {invoke} from "@tauri-apps/api/core";
  import {deriveKey,loadSnapshot,saveSnapshot,seal} from "./src/vault";
  import {createProfile,commitCatalogBackedChange,safeLoadProfiles,safeActiveId} from "./src/profiles";
  import {openVaultDatabase,VAULT_STORES,HISTORY_HEADS,HISTORY_PAGES} from "./src/vault-db";
  import {HistoryStore} from "./src/history-store";
  import {importHistory} from "./src/history-run";
  const owner="fictional-large-history";
  const secret="Fictional large history example";
  let snapshot, key, status;
  async function checkTransfer(run, expected, checkSpace){
    const controller=new AbortController();
    let previous=0, final=false, complete=false, space=false;
    const result=await run(controller.signal,event=>{
      if(final || (event.bytes??previous)<previous) throw Error("Transfer progress moved backwards");
      if(event.space?.includes("available on the selected drive")) space=true;
      if(event.bytes) previous=event.bytes;
      if(event.total && event.done===event.total) complete=true;
      final=!!event.final;
    });
    if(!complete || !final || previous!==(expected??result) || (checkSpace&&!space)) throw Error("Missing progress or capacity");
    return result;
  }
  async function cancelTransfer(run){
    const controller=new AbortController();
    try {
      await run(controller.signal,event=>{
        if(event.bytes>24*1024*1024) controller.abort();
      });
    } catch(error){
      if(controller.signal.aborted && error.name==="AbortError") return;
      throw error;
    }
    throw Error("Cancellation did not stop the transfer");
  }
  function publish(profile,commit){
    const before=safeLoadProfiles();
    const next=before.some(p=>p.id===owner)?before:[...before,profile];
    return commitCatalogBackedChange(before,safeActiveId(before),next,owner,commit);
  }
  const actions={
    async preview(file){
      if(await loadSnapshot(owner)) throw Error("Expected an empty workspace");
      const result=await invoke("read_profile_archive",{jobId:await invoke("reserve_import"),path:file});
      await invoke("close_media_source",{token:result.token});
      const salt=crypto.getRandomValues(new Uint8Array(16));
      key=await deriveKey(secret,salt);
      snapshot=await seal(owner,result.archive,key,salt);
      await saveSnapshot(owner,snapshot,null);
      return {previewBytes:snapshot.ciphertext.byteLength};
    },
    async reopen(){
      snapshot=await loadSnapshot(owner);
      key=await deriveKey(secret,snapshot.salt);
      const store=await HistoryStore.open(owner,snapshot,key);
      return (await store.checkpoint()).manifest.records;
    },
    async run(file,target){
      let last=0, firstMs;
      const start=performance.now();
      const result=await importHistory({owner,snapshot,workspaceKey:key,path:file,signal:new AbortController().signal,
        pause:()=>last>=target,
        progress:manifest=>{
          firstMs??=Math.round(performance.now()-start);
          if(manifest.records<last) throw Error("Checkpoint moved backwards");
          last=manifest.records;
        }});
      return {firstMs,records:last,pages:result.pages,completed:result.completed,
        skipped:result.totals.skipped,pageBytes:result.totals.pageBytes};
    },
    async backup(path){
      const profile=createProfile([],"Fictional Robin",()=>owner,1);
      const run=(signal,report)=>exportWorkspaceFile(path,profile,snapshot,key,signal,report);
      await cancelTransfer(run);
      return checkTransfer(run,null,true);
    },
    async counts(){
      const db=await openVaultDatabase();
      try {
        const tx=db.transaction(VAULT_STORES);
        return await Promise.all(VAULT_STORES.map(name=>new Promise((resolve,reject)=>{
          const request=tx.objectStore(name).count(name===HISTORY_HEADS?IDBKeyRange.upperBound([],true):undefined);
          request.onsuccess=()=>resolve(request.result);
          request.onerror=()=>reject(request.error);
        })));
      } finally { db.close(); }
    },
    async interrupt(path){
      const portable=await selectBackupFile(path);
      key=await deriveKey(secret,portable.snapshot.salt);
      let staged=0;
      const add=IDBObjectStore.prototype.add;
      const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
      return new Promise((resolve,reject)=>{
        IDBObjectStore.prototype.add=function(...args){
          if(this.name===HISTORY_PAGES) staged++;
          return add.apply(this,args);
        };
        crypto.subtle.decrypt=async (...args)=>{
          if(staged===8){
            // The next decrypt starts only after the eighth scratch write commits.
            resolve(await actions.counts());
            return new Promise(()=>{});
          }
          return decrypt(...args);
        };
        recoverWorkspaceFile(portable,key,commit=>commit()).then(()=>reject(Error("Unexpected recovery")),reject);
      });
    },
    async pressure(path){
      const portable=await selectBackupFile(path);
      key=await deriveKey(secret,portable.snapshot.salt);
      const add=IDBObjectStore.prototype.add;
      const decrypt=crypto.subtle.decrypt.bind(crypto.subtle);
      let pages=0, held=false;
      IDBObjectStore.prototype.add=function(...args){
        if(this.name===HISTORY_PAGES) pages++;
        return add.apply(this,args);
      };
      crypto.subtle.decrypt=async (...args)=>{
        if(!held && pages===8){
          held=true;
          const counts=await actions.counts();
          await new Promise(resolve=>{resume=resolve;status={waiting:counts}});
        }
        return decrypt(...args);
      };
      try {
        await recoverWorkspaceFile(portable,key,()=>{throw Error("Reached publication on a full drive")});
        throw Error("Unexpected recovery");
      } catch(error){
        if(!held || !/storage|disk space/i.test(error.message)) throw error;
        return {pages,notice:error.message,cause:error.cause?.name};
      } finally {
        IDBObjectStore.prototype.add=add;
        crypto.subtle.decrypt=decrypt;
      }
    },
    async quota(path){
      const portable=await selectBackupFile(path);
      key=await deriveKey(secret,portable.snapshot.salt);
      try {
        await recoverWorkspaceFile(portable,key,commit=>publish(portable.profile,commit));
        throw Error("Unexpected recovery with exhausted quota");
      } catch(error){
        if(error.name!=="QuotaExceededError" || !error.message.includes("Storage is full")) throw error;
        return error.name;
      }
    },
    async commitCrash(path){
      const portable=await selectBackupFile(path);
      key=await deriveKey(secret,portable.snapshot.salt);
      const add=IDBObjectStore.prototype.add;
      return new Promise((resolve,reject)=>{
        IDBObjectStore.prototype.add=function(...args){
          const request=add.apply(this,args);
          if(this.name===HISTORY_HEADS && args[1]===owner){
            IDBObjectStore.prototype.add=add;
            request.addEventListener("success",()=>{
              const deadline=performance.now()+30000;
              const hold=()=>{
                if(performance.now()>=deadline){this.transaction.abort();return;}
                this.getKey(args[1]).onsuccess=hold;
              };
              hold();
              resolve([this.transaction.durability,safeActiveId(safeLoadProfiles())]);
            });
          }
          return request;
        };
        recoverWorkspaceFile(portable,key,commit=>publish(portable.profile,commit))
          .then(()=>reject(Error("Unexpected commit")),reject);
      });
    },
    async loseCatalog(){
      localStorage.removeItem("offline.familyProfiles.v1");
      localStorage.removeItem("offline.activeFamilyProfile.v1");
      return actions.catalog();
    },
    async catalog(){return safeLoadProfiles().map(p=>p.id)},
    async restore(path){
      if(await loadSnapshot(owner)) throw Error("Expected a fresh restore profile");
      const portable=await selectBackupFile(path);
      if(portable.profile.id!==owner || portable.recoveryVersion!==6) throw Error("Expected streamed recovery");
      key=await deriveKey(secret,portable.snapshot.salt);
      const run=(signal,report)=>recoverWorkspaceFile(portable,key,commit=>publish(portable.profile,commit),signal,report);
      await cancelTransfer(run);
      if((await actions.counts()).some(Boolean)) throw Error("Canceled restore left data behind");
      await checkTransfer(run,portable.size,false);
      return (await actions.reopen());
    },
    async verify(){
      const store=await HistoryStore.open(owner,snapshot,key);
      const {manifest}=await store.verifyCheckpoint();
      const seen=new Set(), ids=new Set();
      for(let i=0;i<manifest.pages;i++){
        const {records,receipt}=await store.batch(i);
        for(const row of records){
          const doc=Number(receipt.document.sourcePath.slice(-7,-5));
          const label=doc+"-"+row.sourceOrdinal;
          if(doc<1 || doc>DOCUMENTS || row.sourceOrdinal<0 || row.sourceOrdinal>=1000 ||
            row.value.text!=="Fictional volume "+label+" "+"x".repeat(3950)) throw Error("Wrong source record");
          seen.add(label);
          ids.add(row.id);
        }
      }
      return [manifest.completed, manifest.records, seen.size, ids.size, manifest.totals.skipped];
    },
  };
  export function start(name,...args){
    status=null;
    const start=performance.now();
    actions[name](...args).then(result=>{status={result,ms:Math.round(performance.now()-start)}},
      error=>{status={error:String(error),stack:error?.stack?.slice(0,600)}});
    return true;
  }
  let resume;
  export function proceed(){status=null;resume();return true}
  export const poll=()=>status;
`;

export async function checkLargeHistory({mode,evaluate,command,fixture,build,root}) {
  const file=path.join(path.dirname(fixture),"large.zip");
  // Each synthetic ZIP member occupies 4 MiB plus a small amount of ZIP metadata.
  const documents=Math.floor((await fs.stat(file)).size/(4*1024*1024))-1;
  assert.ok(documents===25 || documents===90);
  const total=documents*1000, paused=total-1000;
  const backup=path.join(path.dirname(fixture),"large.offlinevault");
  const fingerprint=async()=>{
    const hash=createHash("sha256");
    for await (const chunk of createReadStream(backup)) hash.update(chunk);
    return hash.digest("hex");
  };
  // Application startup runs recovery before rendering the profile picker.
  for(let n=0;n<200 && !await evaluate("!!document.getElementById('root')?.childElementCount");n++)
    await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(await evaluate("!!document.getElementById('root')?.childElementCount"));
  const heapLimit=await evaluate("performance.memory?.jsHeapSizeLimit");
  console.error(JSON.stringify({mode,heapLimit}));
  // The 128 MiB old generation excludes young-generation space. Verify the total separately.
  if(process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS?.includes("--max-old-space-size=128"))
    assert.ok(heapLimit>0 && heapLimit<=224*1024*1024,"WebView2 did not apply the requested heap constraint");
  const bundle=await build({define:{DOCUMENTS:String(documents)},stdin:{contents:harness,resolveDir:root,loader:"ts"},bundle:true,write:false,
    format:"iife",globalName:"Large",platform:"browser"});
  await evaluate(bundle.outputFiles[0].text+"\n;true");
  // Track logical file lengths in the isolated WebView2 IndexedDB directory.
  // Include LevelDB logs and external blob files, even when obsolete data
  // from an earlier interrupted restore has not yet been compacted.
  const database=path.join(path.dirname(fixture),"isolated-large-restore","EBWebView","Default","IndexedDB");
  async function footprint(){
    let size=0;
    try {
      for(const entry of await fs.readdir(database,{recursive:true,withFileTypes:true})){
        if(!entry.isFile()) continue;
        try {size+=(await fs.stat(path.join(entry.parentPath,entry.name))).size}
        catch(error){if(error.code!=="ENOENT") throw error}
      }
    } catch(error){if(error.code!=="ENOENT") throw error}
    return size;
  }
  // Only run against the verified fixed VHD that also contains the test
  // profile. Refuse a host disk even if an environment variable is stale.
  async function pressure(){
    const volume=process.env.OFFLINE_TEST_VOLUME;
    assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
    assert.equal(process.env.GITHUB_ACTIONS,"true");
    assert.equal(path.parse(await fs.realpath(database)).root.toLowerCase(),volume.toLowerCase());
    assert.notEqual(volume.slice(0,2).toLowerCase(),process.env.SystemDrive.toLowerCase());
    const MiB=1024*1024;
    async function free(){
      const info=await fs.statfs(volume);
      const size=info.blocks*info.bsize;
      assert.ok(size>1400*MiB && size<=1536*MiB);
      return info.bavail*info.bsize;
    }
    const original=await fingerprint();
    await evaluate("Large.start('pressure',"+JSON.stringify(backup)+")");
    async function waitForResult(){
      for(let n=0;n<450;n++){
        const result=await evaluate("Large.poll()");
        if(result?.error) throw Error(result.error);
        if(result) return result;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error("Timed out waiting for constrained restore");
    }
    assert.deepEqual((await waitForResult()).waiting,[0,0,8]);
    const reserve=path.join(path.dirname(fixture),"reserved-space.bin");
    const before=await free();
    assert.ok(before>128*MiB && before<1536*MiB);
    const handle=await fs.open(reserve,"wx");
    let remaining, failure;
    try {
      await handle.truncate(before-16*MiB);
      remaining=await free();
      assert.ok(remaining>0 && remaining<24*MiB);
      await evaluate("Large.proceed()");
      failure=(await waitForResult()).result;
      const after=await free();
      console.error(JSON.stringify({mode,before,remaining,after,failure}));
      assert.ok(after<2*MiB || failure.notice.includes("Storage is full") ||
        failure.notice.includes("Local storage"),"Expected a database failure or measured NTFS exhaustion");
    } finally {
      await handle.close();
      await fs.unlink(reserve);
    }
    assert.ok(failure.pages>=9);
    assert.deepEqual(await measure("catalog"),[]);
    assert.equal(await fingerprint(),original);
  }
  async function measure(action,...args){
    const track=action==="restore" || action==="commitCrash";
    const initial=track?await footprint():0;
    let peak=initial;
    await evaluate("Large.start(..."+JSON.stringify([action,...args])+")");
    let peakHeap=0, peakBacking=0, samples=0;
    for(;;){
      const memory=await command("Runtime.getHeapUsage",{});
      peakHeap=Math.max(peakHeap,memory.usedSize);
      peakBacking=Math.max(peakBacking,memory.backingStorageSize??0);
      samples++;
      if(track) peak=Math.max(peak,await footprint());
      const status=await evaluate("Large.poll()");
      if(status){
        if(status.error) throw Error(action+" "+status.error+" "+status.stack);
        if(track){
          const end=await footprint();
          const fileBytes=(await fs.stat(backup)).size;
          console.error(JSON.stringify({action,initial,peak:Math.max(peak,end),end,fileBytes,estimate:2*fileBytes}));
        }
        console.error(JSON.stringify({mode,action,...status,samples,peakHeap,peakBacking}));
        return status.result;
      }
      await new Promise(resolve=>setTimeout(resolve,125));
    }
  }
  if(mode==="large-start"){
    await measure("preview",file);
    const first=await measure("run",file,12000);
    assert.equal(first.records,12000);
  } else if(mode==="large-resume"){
    assert.equal(await measure("reopen"),12000);
    for(const target of [14000,16000,17000,paused]){
      const partial=await measure("run",file,target);
      assert.equal(partial.records,target);
      assert.equal(partial.completed,false);
      assert.ok(partial.pageBytes>48*1024*1024);
    }
    const length=await measure("backup",backup);
    assert.equal(length,(await fs.stat(backup)).size);
    assert.ok(length>(documents===90?490:128)*1024*1024 && length<528*1024*1024);
  } else if(mode==="large-interrupt"){
    const original=await fingerprint();
    assert.deepEqual(await measure("interrupt",backup),[0,0,8]);
    assert.equal(await fingerprint(),original);
    process.exitCode=73;
  } else if(mode==="large-pressure"){
    await pressure();
  } else if(mode==="large-commit"){
    const original=await fingerprint();
    const origin=await evaluate("location.origin");
    await command("Storage.overrideQuotaForOrigin",{origin,quotaSize:1});
    try {
      assert.equal(await measure("quota",backup),"QuotaExceededError");
    } finally {await command("Storage.overrideQuotaForOrigin",{origin})}
    assert.deepEqual(await measure("catalog"),[]);
    const rows=await measure("counts");
    assert.deepEqual(rows.slice(0,2),[0,0]);
    assert.equal(rows[2],0);
    assert.deepEqual(await measure("commitCrash",backup),["strict","fictional-large-history"]);
    assert.equal(await fingerprint(),original);
    process.exitCode=73;
  } else if(mode==="large-restore"){
    const original=await fingerprint();
    const found=await measure("counts");
    assert.deepEqual(found.slice(0,2),[0,0]);
    assert.equal(found[2],0);
    assert.equal(await measure("restore",backup),paused);
    assert.deepEqual(await measure("counts"),[1,1,(documents-1)*5]);
    assert.deepEqual(await measure("catalog"),["fictional-large-history"]);
    // Model loss of just the localStorage writes after a durable vault commit.
    assert.deepEqual(await measure("loseCatalog"),[]);
    assert.equal(await fingerprint(),original);
  } else {
    assert.equal(mode,"large-reopen");
    const original=await fingerprint();
    assert.deepEqual(await measure("catalog"),["fictional-large-history"]);
    assert.equal(await measure("reopen"),paused);
    assert.deepEqual(await measure("counts"),[1,1,(documents-1)*5]);
    const done=await measure("run",file,total+1);
    assert.ok(done.completed);
    const reopened=await measure("run",file,total+1);
    assert.deepEqual({...reopened,firstMs:0},{...done,firstMs:0});
    assert.deepEqual(await measure("verify"),[true,total,total,total,1]);
    assert.equal(await fingerprint(),original);
  }
  console.error(JSON.stringify({mode,fictionalDataOnly:true},null,2));
}
