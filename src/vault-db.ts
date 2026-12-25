import {safeLoadProfiles, sameProfile, type FamilyProfile} from "./profiles";

// Keep the existing database name and snapshot store for legacy compatibility.
export const VAULT_DATABASE = "offline.profile-vaults.v1";
export const SNAPSHOTS = "snapshots";
export const HISTORY_HEADS = "history-heads";
export const HISTORY_PAGES = "history-pages";
// Profile keys are strings. Reserve array keys for restore metadata only.
export const RESTORE_MARK = [0, "offline.pending.v1"];
export const restoreReceipt = (owner:string) => [0, "offline.restored.v1",owner];
/** Plain-text repair row, one for each saved profile. It holds the same fields
 * as the local profile list. Only streamed restores set runId. While a deletion
 * runs, the row holds no profile: only the revision being deleted and the IDs
 * that the profile list keeps afterwards. */
export interface ProfileReceipt { profile?: FamilyProfile; runId?: string; deleting?: string; left?: string[] }

/** Queue a repair row in the transaction that saves or repairs a snapshot. */
export function keepReceipt(tx:IDBTransaction, profile:FamilyProfile) {
  const saved=tx.objectStore(SNAPSHOTS).getKey(profile.id);
  saved.onsuccess=()=>{
    if(saved.result===undefined) return;
    const heads=tx.objectStore(HISTORY_HEADS);
    const row=heads.get(restoreReceipt(profile.id));
    row.onsuccess=()=>{
      const old=row.result as ProfileReceipt | undefined;
      if(old?.profile && sameProfile(old.profile,profile)) return;
      heads.put({profile,...(old?.runId ? {runId:old.runId} : {})},restoreReceipt(profile.id));
    };
  };
}
/** The profile list is always written before a first save or a restore. */
export function keepListedReceipt(tx:IDBTransaction, owner:string) {
  const profile=safeLoadProfiles().find(item=>item.id===owner);
  if(profile) keepReceipt(tx,profile);
}
export function protectRestore(tx:IDBTransaction, owner:string) {
  const request=tx.objectStore(HISTORY_HEADS).get(RESTORE_MARK);
  request.onsuccess=()=>{if(request.result?.owner===owner) tx.abort()};
}
export const VAULT_STORES = [SNAPSHOTS, HISTORY_HEADS, HISTORY_PAGES];

/** A successful write may be the only checkpoint left after an abrupt restart.
 * Ask WebView2 to flush it before reporting transaction completion. */
export function writeVault(db: IDBDatabase) {
  return db.transaction(VAULT_STORES, "readwrite", {durability: "strict"});
}

export function openVaultDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    // Version gate protects receipt-bearing pages from older writers dropping reader metadata.
    const request = indexedDB.open(VAULT_DATABASE, 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SNAPSHOTS)) db.createObjectStore(SNAPSHOTS);
      if (!db.objectStoreNames.contains(HISTORY_HEADS)) db.createObjectStore(HISTORY_HEADS);
      if (!db.objectStoreNames.contains(HISTORY_PAGES)) {
        db.createObjectStore(HISTORY_PAGES).createIndex("owner", "owner");
      }
    };
    request.onsuccess = () => {
      if (blocked) { request.result.close(); return; }
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Close other Offline windows before upgrading local storage."));
    };
  });
}

/** Queue cleanup in the same transaction as replacement/deletion of a snapshot. */
export function deleteOwnerHistory(tx: IDBTransaction, owner: string): void {
  tx.objectStore(HISTORY_HEADS).delete(owner);
  tx.objectStore(HISTORY_HEADS).delete(restoreReceipt(owner));
  const store = tx.objectStore(HISTORY_PAGES);
  const request = store.index("owner").openKeyCursor(IDBKeyRange.only(owner));
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor) { store.delete(cursor.primaryKey); cursor.continue(); }
  };
}
