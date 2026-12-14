import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";

// This harness is compiled only into the disposable, in-process WebView2 test.
// The application supplies the importer, AES-GCM storage and native file operations.
const harness = `
  import {readBackupFile,saveBackupFile} from "./src/backup-io";
  import {invoke} from "@tauri-apps/api/core";
  import {deriveKey,loadSnapshot,saveSnapshot,seal} from "./src/vault";
  import {HISTORY_HEADS,openVaultDatabase,VAULT_STORES} from "./src/vault-db";
  import {createProfile} from "./src/profiles";
  import {HistoryStore} from "./src/history-store";
  import {importHistory,historyImportError} from "./src/history-run";
  import {openWorkspaceBackup,prepareWorkspaceBackup,restoreRecoveredWorkspace} from "./src/history-backup";
  import {parseBackup} from "./src/backup";
  const owner="fictional-recovery";
  const secret="Fictional history recovery example";
  let snapshot, key, recovered, saved;
  export async function init(mode,file,backup) {
    snapshot=await loadSnapshot(owner);
    if(mode==="recovery-interrupt"){
      if(snapshot) throw Error("Expected a new test vault");
      localStorage.setItem("fictional-recovery-source","original");
      const result=await invoke("read_profile_archive",{jobId:await invoke("reserve_import"),path:file});
      await invoke("close_media_source",{token:result.token});
      const salt=crypto.getRandomValues(new Uint8Array(16));
      key=await deriveKey(secret,salt);
      snapshot=await seal(owner,result.archive,key,salt);
      await saveSnapshot(owner,snapshot,null);
      await run(file,true);
      const profile=createProfile([],"Fictional Taylor",()=>owner,1);
      const content=await prepareWorkspaceBackup(profile,snapshot,key);
      if(content.includes("Fictional recovery row") || content.includes(file)) throw Error("Unexpected backup text");
      await saveBackupFile(backup,content);
    } else {
      const content=await readBackupFile(backup);
      const portable=parseBackup(content);
      if(portable.profile.id!==owner || portable.recoveryVersion!==4) throw Error("Expected the recovery capsule");
      key=await deriveKey(secret,portable.snapshot.salt);
      recovered=await openWorkspaceBackup(portable,key);
      if(mode==="recovery-restore"){
        // Offline may initialize default profile preferences on first launch.
        if(snapshot || localStorage.getItem("fictional-recovery-source")!==null)
          throw Error("Expected independent storage");
        snapshot=recovered.snapshot;
      } else if(snapshot?.revision!==recovered.snapshot.revision) throw Error("Interrupted vault changed");
    }
    return true;
  }
  export async function counts(){
    const db=await openVaultDatabase();
    try {
      const tx=db.transaction(VAULT_STORES);
      return await Promise.all(VAULT_STORES.map(name=>new Promise((resolve,reject)=>{
        const request=tx.objectStore(name).count();
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      })));
    } finally {db.close()}
  }
  export async function inspect(){
    const store=await HistoryStore.open(owner,snapshot,key);
    const {history,manifest}=await store.captureBackup();
    if(!history) throw Error("Missing recovery checkpoint");
    if(!manifest.completed && recovered && history.head.revision!==recovered.history.head.revision)
      throw Error("The saved revision advanced unexpectedly");
    let ordinal=0;
    const ids=new Set();
    for(let page=0;page<manifest.pages;page++){
      const data=await store.batch(page);
      if(data.receipt?.document?.sourcePath!=="posts/your_posts_1.json") throw Error("Wrong source");
      for(const row of data.records){
        if(row.sourceOrdinal!==ordinal || row.value.text!=="Fictional recovery row "+ordinal ||
            ids.has(row.id)) throw Error("Lost or repeated record");
        ids.add(row.id); ordinal++;
      }
    }
    return [ordinal,manifest.pages,manifest.completed,manifest.nextCursor && JSON.parse(manifest.nextCursor).offset];
  }
  export async function run(file,pause=false){
    saved=[];
    await importHistory({owner,snapshot,workspaceKey:key,path:file,signal:new AbortController().signal,
      pause:()=>pause,progress:manifest=>saved.push(manifest.records)});
    return saved;
  }
  export async function restore(){
    await restoreRecoveredWorkspace(owner,recovered,key);
    return true;
  }
  export async function lowSpace(file) {
    try {
      if(file) await run(file);
      else await restore();
      return {failure:"unexpected success"};
    } catch(error){
      return {failure:error.name,progress:saved??[],notice:file ? historyImportError(error) : error.message};
    }
  }
  export function interrupt(file){
    // Both requests have succeeded, but the transaction has not committed.
    // Keep it active with reads until the test process exits. Bound the hold
    // and roll back if the driver disappears without ending the host.
    const original=IDBObjectStore.prototype.put;
    return new Promise((resolve,reject)=>{
      IDBObjectStore.prototype.put=function(...args){
        const request=original.apply(this,args);
        if(this.name===HISTORY_HEADS){
          IDBObjectStore.prototype.put=original;
          request.addEventListener("success",()=>{
            const deadline=performance.now()+15000;
            const hold=()=>{
              if(performance.now()>=deadline){this.transaction.abort();return;}
              this.getKey(owner).onsuccess=hold;
            };
            hold();
            resolve([this.transaction.durability,saved.length]);
          });
        }
        return request;
      };
      run(file).then(()=>reject(Error("Unexpected commit")),reject);
    });
  }
`;

export async function checkRecovery({mode,evaluate,command,fixture,build,root}) {
  const file=path.join(path.dirname(fixture),"recovery.zip");
  const backup=path.join(path.dirname(fixture),"checkpoint.offlinevault");
  const bundle=await build({stdin:{contents:harness,resolveDir:root,loader:"ts"},bundle:true,write:false,
    format:"iife",globalName:"Recovery",platform:"browser"});
  await evaluate(bundle.outputFiles[0].text+"\n;true");
  const call=(method,...args)=>evaluate("Recovery."+method+"("+args.map(x=>JSON.stringify(x)).join(",")+")");
  const restore=mode==="recovery-restore";
  const partial=[500,1,false,500];
  // The clean restore process receives only the backup until recovery succeeds.
  await call("init",mode,restore ? null : file,backup);
  if(mode==="recovery-interrupt"){
    assert.deepEqual(await call("inspect"),partial);
    assert.deepEqual(await call("interrupt",file),["strict",0]);
    console.error(JSON.stringify({mode,uncommittedBatch:2,fictionalDataOnly:true},null,2));
    process.exitCode=73;
    return;
  }
  const fingerprint=async()=>createHash("sha256").update(await fs.readFile(backup)).digest("hex");
  const original=await fingerprint();
  const baseline=restore ? [0,0,0] : [1,1,1];
  assert.deepEqual(await call("counts"),baseline);
  if(!restore) assert.deepEqual(await call("inspect"),partial);
  const origin=await evaluate("location.origin");
  await command("Storage.overrideQuotaForOrigin",{origin,quotaSize:1});
  try {
    const result=await call("lowSpace",restore ? null : file);
    assert.equal(result.failure,"QuotaExceededError");
    assert.deepEqual(result.progress,[]);
    assert.match(result.notice,restore ? /Free space.*restore/ : /Free space.*resume/);
    assert.deepEqual(await call("counts"),baseline);
  } finally {
    await command("Storage.overrideQuotaForOrigin",{origin});
  }
  if(restore) await call("restore");
  assert.deepEqual(await call("inspect"),partial);
  assert.deepEqual(await call("run",file),[1000,1003]);
  assert.deepEqual(await call("inspect"),[1003,3,true,null]);
  assert.deepEqual(await call("run",file),[1003]);
  assert.deepEqual(await call("counts"),[1,1,3]);
  assert.equal(await fingerprint(),original);
  console.error(JSON.stringify({mode,quotaRollback:true,records:1003,fictionalDataOnly:true},null,2));
}
