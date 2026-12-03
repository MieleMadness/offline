import { serializeBackup } from "./backup";
import type { FamilyProfile } from "./profiles";
import type { Snapshot } from "./vault";
import { HISTORY_HEADS, HISTORY_PAGES, openVaultDatabase, SNAPSHOTS, VAULT_STORES } from "./vault-db";

export class HistoryBackupRequired extends Error {
  constructor() { super("This workspace has additional history that preview backups cannot include. Nothing was exported."); }
}

/** Capture a coherent preview-only backup. This format cannot carry history pages.
 * Read the saved revision and history existence in one transaction so a competing
 * append/replacement cannot make an incomplete export look like a complete copy.
 * The returned ciphertext is a point-in-time copy; later writes are not included.
 */
export async function preparePreviewBackup(profile: FamilyProfile,
  expected: Pick<Snapshot, "revision" | "epoch">, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const db = await openVaultDatabase();
  let snapshot: Snapshot;
  try {
    signal?.throwIfAborted();
    snapshot = await new Promise<Snapshot>((resolve, reject) => {
      const tx = db.transaction(VAULT_STORES, "readonly");
      let saved: Snapshot | undefined;
      let hasHistory = false;
      let failure: unknown;
      const abort = () => { try { tx.abort(); } catch { /* Already completed. */ } };
      const clean = () => signal?.removeEventListener("abort", abort);
      tx.onabort = () => {
        clean(); reject(failure ?? signal?.reason ?? tx.error ?? new Error("Could not inspect the saved workspace."));
      };
      tx.oncomplete = () => {
        clean();
        if (signal?.aborted) { reject(signal.reason); return; }
        if (!saved || saved.revision !== expected.revision || saved.epoch !== expected.epoch) {
          reject(new Error("This workspace changed. Reopen it before creating a backup.")); return;
        }
        if (hasHistory) {
          reject(new HistoryBackupRequired()); return;
        }
        resolve(saved);
      };
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try {
        const request = tx.objectStore(SNAPSHOTS).get(profile.id);
        request.onsuccess = () => { saved = request.result; };
        // Existence probes stay bounded and do not decrypt or enumerate history.
        const head = tx.objectStore(HISTORY_HEADS).getKey(profile.id);
        head.onsuccess = () => { hasHistory ||= head.result !== undefined; };
        const pages = tx.objectStore(HISTORY_PAGES);
        const indexed = pages.index("owner").getKey(profile.id);
        indexed.onsuccess = () => { hasHistory ||= indexed.result !== undefined; };
        // Also detect orphaned/mislabelled pages by their owner/run/index key.
        const keyed = pages.getKey(IDBKeyRange.bound([profile.id], [profile.id, []], false, true));
        keyed.onsuccess = () => { hasHistory ||= keyed.result !== undefined; };
      } catch (cause) { failure = cause; abort(); }
    });
  } finally { db.close(); }
  signal?.throwIfAborted();
  const contents = serializeBackup(profile, snapshot);
  signal?.throwIfAborted();
  return contents;
}
