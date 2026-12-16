import type {HistoryBackup} from "./history-store";
import type {Snapshot} from "./vault";
import {HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, writeVault,
  RESTORE_MARK, restoreReceipt} from "./vault-db";
import {deserializeProfiles, persistProfileCatalog, safeActiveId, safeLoadProfiles, type FamilyProfile} from "./profiles";
import {recoveredProfileName} from "./backup";

export type PublishRestore = (commit: () => Promise<void>) => Promise<void>;
type Page = HistoryBackup["pages"][number];
type Marker = {owner:string; runId:string; session:string};
const lockName = "offline.history.restore.v6";
const range = (prefix: IDBValidKey[]) => IDBKeyRange.bound(prefix, [...prefix, []], false, true);
export class RestoreConflict extends Error {}
const changed = () => new RestoreConflict("This workspace already has saved data or the restore changed. Nothing was replaced.");

// Each callback runs in an active request event. Never wait for I/O or crypto
// inside the transaction. A synchronous failure must also roll back queued adds.
function write(db: IDBDatabase, work: (tx: IDBTransaction, mark?: Marker) => void) {
  return new Promise<void>((resolve,reject)=>{
    const tx=writeVault(db);
    let failure:unknown;
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>{
      // A filesystem failure can surface as UnknownError or AbortError
      // instead of QuotaExceededError. Keep it distinct from a bad password.
      const error=failure ?? tx.error;
      if(error instanceof DOMException && ["UnknownError","AbortError","InvalidStateError"].includes(error.name)){
        reject(new RestoreConflict("Local storage could not save the restore. Check disk space and try again."));
      } else reject(error ?? changed());
    };
    const request=tx.objectStore(HISTORY_HEADS).get(RESTORE_MARK);
    request.onsuccess=()=>{
      try { work(tx,request.result); }
      catch(error){failure=error;tx.abort();}
    };
  });
}

function requireEmpty(request: IDBRequest, tx: IDBTransaction) {
  request.onsuccess=()=>{if(request.result!==undefined) tx.abort()};
}

function clearInterrupted(db: IDBDatabase) {
  return write(db,(tx,mark)=>{
    const pages=tx.objectStore(HISTORY_PAGES);
    // Clean up scratch rows written by 0.48–0.50 as well.
    pages.delete(range([0,"offline.stream.v6"]));
    if(!mark) return;
    const {owner,runId}=mark;
    if(typeof owner!=="string" || typeof runId!=="string" || !/^[a-zA-Z0-9-]{8,100}$/.test(owner) ||
      !/^[a-f0-9-]{36}$/.test(runId)) throw changed();
    const heads=tx.objectStore(HISTORY_HEADS);
    requireEmpty(tx.objectStore(SNAPSHOTS).getKey(owner),tx);
    requireEmpty(heads.getKey(owner),tx);
    pages.delete(range([owner,runId]));
    heads.delete(RESTORE_MARK);
  });
}

// Stage directly under final keys. Without both snapshot and head, the pages
// cannot be opened. The marker reserves the empty slot across strict writes.
export async function withStagedPages(profile:FamilyProfile, snapshot:Snapshot, head:HistoryBackup["head"],
  count:number, verify:(accept:(page:Page)=>Promise<void>)=>Promise<unknown>, publish:PublishRestore,
  signal?:AbortSignal) {
  const {owner,runId}=head;
  await navigator.locks.request(lockName,{ifAvailable:true},async lock=>{
    if(!lock) throw new RestoreConflict("Another backup is being restored. Try again when it finishes.");
    signal?.throwIfAborted();
    const db=await openVaultDatabase();
    const session=crypto.randomUUID();
    let reserved=false;
    try {
      await clearInterrupted(db);
      await write(db,(tx,mark)=>{
        if(mark || profile.id!==owner) throw changed();
        const pages=tx.objectStore(HISTORY_PAGES);
        const heads=tx.objectStore(HISTORY_HEADS);
        requireEmpty(tx.objectStore(SNAPSHOTS).getKey(owner),tx);
        requireEmpty(heads.getKey(owner),tx);
        requireEmpty(pages.index("owner").getKey(owner),tx);
        requireEmpty(pages.getKey(range([owner])),tx);
        heads.add({owner,runId,session},RESTORE_MARK);
      });
      reserved=true;
      await verify(page=>write(db,(tx,mark)=>{
        signal?.throwIfAborted();
        if(mark?.session!==session) throw changed();
        tx.objectStore(HISTORY_PAGES).add(page,[owner,runId,page.index]);
      }));
      await publish(async()=>{
        await write(db,(tx,mark)=>{
          signal?.throwIfAborted();
          if(mark?.session!==session) throw changed();
          const pages=tx.objectStore(HISTORY_PAGES);
          for(const req of [pages.count(range([owner,runId])),pages.count(range([owner])),pages.index("owner").count(owner)]){
            req.onsuccess=()=>{if(req.result!==count) tx.abort()};
          }
          const heads=tx.objectStore(HISTORY_HEADS);
          tx.objectStore(SNAPSHOTS).add(snapshot,owner);
          heads.add(head,owner);
          heads.put({profile,runId},restoreReceipt(owner));
          heads.delete(RESTORE_MARK);
        });
        reserved=false;
      });
    } finally {
      if(reserved) try {await clearInterrupted(db)} catch { /* Retry at startup or next restore. */ }
      db.close();
    }
  });
}

// Repair a lost localStorage catalog write only for a committed large restore.
// A receipt is removed with its history. Never overwrite a later rename,
// replace a malformed catalog or change a valid selected profile.
export async function recoverInterruptedRestores() {
  await navigator.locks.request(lockName,{ifAvailable:true},async lock=>{
    if(!lock) return;
    const db=await openVaultDatabase();
    try {
      await clearInterrupted(db);
      const before=safeLoadProfiles();
      const next=[...before];
      await new Promise<void>((resolve,reject)=>{
        const tx=db.transaction([HISTORY_HEADS,SNAPSHOTS]);
        tx.oncomplete=()=>resolve();
        tx.onabort=()=>reject(tx.error);
        const heads=tx.objectStore(HISTORY_HEADS);
        const cursor=heads.openCursor(range([0,"offline.restored.v1"]));
        cursor.onsuccess=()=>{
          const row=cursor.result;
          if(!row || next.length>=20) return;
          const [profile]=deserializeProfiles(JSON.stringify([row.value?.profile]));
          if(!profile || !Array.isArray(row.key) || row.key[2]!==profile.id || next.some(p=>p.id===profile.id)){
            row.continue();return;
          }
          const saved=tx.objectStore(SNAPSHOTS).getKey(profile.id);
          const head=heads.get(profile.id);
          head.onsuccess=()=>{
            if(saved.result===profile.id && head.result?.owner===profile.id && head.result.runId===row.value.runId)
              next.push({...profile,displayName:recoveredProfileName(profile,next)});
            row.continue();
          };
        };
      });
      if(next.length!==before.length) persistProfileCatalog(next,safeActiveId(before)||next[0]!.id,undefined,before);
    } finally {db.close()}
  });
}
