import type {HistoryBackup} from "./history-store";
import {deleteSnapshot, loadSnapshot, type Snapshot} from "./vault";
import {HISTORY_HEADS, HISTORY_PAGES, keepReceipt, openVaultDatabase, SNAPSHOTS, writeVault,
  RESTORE_MARK, restoreReceipt, type ProfileReceipt} from "./vault-db";
import {catalogState, deserializeProfiles, persistProfileCatalog, PROFILE_COLORS, safeActiveId, safeLoadProfiles,
  sameProfile, type FamilyProfile} from "./profiles";
import {recoveredProfileName} from "./backup";

export type PublishRestore = (commit: () => Promise<void>) => Promise<void>;
type Page = HistoryBackup["pages"][number];
type Marker = {owner:string; runId:string; session:string};
const lockName = "offline.history.restore.v6";
const deleteLock = "offline.profile.delete.v1";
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
    tx.onabort=()=>reject(failure ?? tx.error ?? changed());
    const request=tx.objectStore(HISTORY_HEADS).get(RESTORE_MARK);
    request.onsuccess=()=>{
      try { work(tx,request.result); }
      catch(error){failure=error;tx.abort();}
    };
  }).catch((error: unknown)=>{
    // WebView2 can close the database on an I/O failure. This also
    // catches synchronous failures creating a transaction or request.
    if(error instanceof RestoreConflict ||
      (error instanceof DOMException && error.name==="QuotaExceededError")) throw error;
    throw new RestoreConflict("Local storage could not save the restore. Check disk space and try again.",{cause:error});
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

// Replace the repair row before the profile list changes. If the app stops
// before the deletion commits, startup finishes it instead of repairing the list,
// but only while the list is exactly the one this deletion leaves behind.
function markDeletion(owner:string, revision:string, undo?:{row?:ProfileReceipt}) {
  const left=catalogState()==="valid" ? safeLoadProfiles().filter(p=>p.id!==owner).map(p=>p.id) : undefined;
  return openVaultDatabase().then(db=>new Promise<ProfileReceipt|undefined>((resolve,reject)=>{
    const tx=writeVault(db);
    const heads=tx.objectStore(HISTORY_HEADS);
    const key=restoreReceipt(owner);
    let before:ProfileReceipt|undefined;
    tx.oncomplete=()=>resolve(before);
    tx.onabort=()=>reject(tx.error ?? new Error("Saved preview changed. Reopen family management before deleting."));
    const saved=tx.objectStore(SNAPSHOTS).get(owner);
    const row=heads.get(key);
    row.onsuccess=()=>{
      before=row.result;
      if(!undo) {
        if(saved.result?.revision!==revision) tx.abort();
        else heads.put({deleting:revision,...(left ? {left} : {})},key);
      } else if(before?.deleting===revision) {
        if(saved.result && undo.row) heads.put(undo.row,key);
        else heads.delete(key);
      }
    };
  }).finally(()=>db.close()));
}

/** Delete one saved profile. The caller updates the profile list around the commit. */
export async function deleteSavedProfile(owner:string, publish:PublishRestore) {
  await navigator.locks.request(deleteLock,{},async()=>{
    const revision=(await loadSnapshot(owner))?.revision ?? null;
    const row=revision===null ? undefined : await markDeletion(owner,revision);
    try { await publish(()=>deleteSnapshot(owner,revision)); }
    catch(error) {
      // Nothing was deleted. Startup also repairs the row of a listed profile.
      if(revision!==null) await markDeletion(owner,revision,{row}).catch(()=>{});
      throw error;
    }
  });
}

interface SavedRow {owner:string; receipt?:ProfileReceipt; runId?:string}
function readSaved(db:IDBDatabase) {
  return new Promise<SavedRow[]>((resolve,reject)=>{
    const tx=db.transaction([HISTORY_HEADS,SNAPSHOTS]);
    const rows:SavedRow[]=[];
    tx.oncomplete=()=>resolve(rows);
    tx.onabort=()=>reject(tx.error);
    const heads=tx.objectStore(HISTORY_HEADS);
    // Keys only. Never load every encrypted archive at startup.
    const owners=tx.objectStore(SNAPSHOTS).getAllKeys();
    owners.onsuccess=()=>{
      for(const owner of owners.result) {
        if(typeof owner!=="string") continue;
        const row:SavedRow={owner};
        rows.push(row);
        const receipt=heads.get(restoreReceipt(owner));
        receipt.onsuccess=()=>{row.receipt=receipt.result};
        const head=heads.get(owner);
        head.onsuccess=()=>{if(head.result?.owner===owner) row.runId=head.result.runId};
      }
    };
  });
}

// Versions before 0.51 delete a saved profile but not its repair row, which
// holds the name in plain text. Check for a snapshot again before each removal.
function removeStrayRows(db:IDBDatabase) {
  return write(db,tx=>{
    const heads=tx.objectStore(HISTORY_HEADS);
    const rows=heads.getAllKeys(range([0,"offline.restored.v1"]));
    rows.onsuccess=()=>{
      for(const key of rows.result) {
        const saved=tx.objectStore(SNAPSHOTS).getKey((key as IDBValidKey[])[2]!);
        saved.onsuccess=()=>{if(saved.result===undefined) heads.delete(key)};
      }
    };
  });
}

// Repair a lost localStorage catalog write for any saved profile. The repair row
// is removed with its snapshot. Never overwrite a later rename, replace a
// malformed catalog or change a valid selected profile.
export async function recoverInterruptedRestores() {
  await navigator.locks.request(lockName,{ifAvailable:true},async lock=>{
    if(!lock) return;
    await navigator.locks.request(deleteLock,{ifAvailable:true},async idle=>{
      if(idle) await repairProfiles();
    });
  });
}

/** The saved list is the one the marked deletion wrote. A lost list, or one started
 * again after a loss, does not show that the deletion got past its mark. */
function listShortened({left}:ProfileReceipt, listed:readonly FamilyProfile[]) {
  return catalogState()==="valid" && Array.isArray(left) &&
    left.length===listed.length && listed.every((p,i)=>p.id===left[i]);
}

async function repairProfiles() {
  const db=await openVaultDatabase();
  const unfinished:[string,string][]=[];
  try {
    await clearInterrupted(db);
    await removeStrayRows(db);
    const saved=await readSaved(db);
    const state=catalogState();
    const before=safeLoadProfiles();
    const next=[...before];
    const add=(value:unknown,owner:string)=>{
      const [profile]=deserializeProfiles(JSON.stringify([value]));
      if(profile?.id===owner && next.length<20) next.push({...profile,displayName:recoveredProfileName(profile,next)});
    };
    const addUnnamed=(owner:string)=>add({id:owner,displayName:"Recovered profile",createdAt:Date.now(),
      accent:PROFILE_COLORS[next.length%PROFILE_COLORS.length]},owner);
    const hidden=saved.filter(({owner})=>!before.some(p=>p.id===owner));
    const unclear:string[]=[];
    for(const {owner,receipt,runId} of hidden) {
      if(typeof receipt?.deleting==="string") {
        if(listShortened(receipt,before)) unfinished.push([owner,receipt.deleting]);
        else unclear.push(owner);
      } else if(receipt && (receipt.runId===undefined || receipt.runId===runId)) add(receipt.profile,owner);
    }
    // Earlier versions saved no repair row. A list that exists but omits the
    // profile can also mean an interrupted deletion, so leave that case alone.
    if(state==="missing") for(const {owner,receipt} of hidden) {
      if(!receipt) addUnnamed(owner);
    }
    // Keep the data of an unclear deletion and list it without its old name. Listing
    // replaces the mark below, so only a new confirmation can delete it. If the list
    // cannot be written or is full, the mark stays and the next start tries again.
    if(state!=="unusable") for(const owner of unclear) addUnnamed(owner);
    if(next.length!==before.length) persistProfileCatalog(next,safeActiveId(next),undefined,before);
    if(state==="unusable") return;
    // Record listed profiles from earlier versions, and any later rename.
    const stale=next.filter(p=>saved.some(({owner,receipt})=>owner===p.id &&
      !(receipt?.profile && sameProfile(receipt.profile,p))));
    if(stale.length) await write(db,tx=>{for(const profile of stale) keepReceipt(tx,profile)});
  } finally {db.close()}
  // The person confirmed these and the list shows it. A newer revision is never deleted.
  for(const [owner,revision] of unfinished) await deleteSnapshot(owner,revision).catch(()=>{});
}
