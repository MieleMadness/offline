import type {HistoryBackup} from "./history-store";
import {HISTORY_PAGES, openVaultDatabase} from "./vault-db";
import {releaseScratch} from "./vault";

export type PublishRestore = (commit: () => Promise<void>) => Promise<void>;
type Page = HistoryBackup["pages"][number];
type Move = (table: IDBObjectStore, count: number, owner: string, runId: string,
  fail: (reason: Error) => void) => void;

// Regular page keys start with a string owner. A numeric prefix and no
// top-level owner keep temporary encrypted boxes out of all profile queries.
// The origin lock permits reclaiming a crashed restore on the next attempt.
export async function withStagedPages(work: (accept: (page: Page) => Promise<void>, move: Move) => Promise<void>,
  signal?: AbortSignal) {
  await navigator.locks.request("offline.history.restore.v6", {ifAvailable: true}, async lock => {
    if (!lock) throw new Error("Another backup is being restored. Try again when it finishes.");
    signal?.throwIfAborted();
    const db = await openVaultDatabase();
    const prefix = [0, "offline.stream.v6"];
    const range = IDBKeyRange.bound(prefix, [...prefix, []], false, true);
    const write = (action: (table: IDBObjectStore) => void) => new Promise<void>((resolve, reject) => {
      const tx = db.transaction(HISTORY_PAGES, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Could not stage encrypted recovery data."));
      action(tx.objectStore(HISTORY_PAGES));
    });
    const clear = () => write(table => table.delete(range));
    const session = crypto.randomUUID();
    const move: Move = (table, count, owner, runId, fail) => {
      let index = 0;
      const request = table.openCursor(range);
      request.onsuccess = () => {
        try {
          const cursor = request.result;
          if (!cursor) {
            if (index !== count) fail(new Error("Some recovery parts are missing."));
            return;
          }
          const page = cursor.value.page as Page;
          if (!Array.isArray(cursor.key) || cursor.key[2] !== session || cursor.key[3] !== index ||
              page.index !== index || page.runId !== runId || page.owner !== owner || index >= count) {
            throw new Error("The recovery parts changed.");
          }
          table.add(page, [owner, runId, index++]);
          releaseScratch(page.box.ciphertext);
          cursor.delete();
          cursor.continue();
        } catch (error) { fail(error instanceof Error ? error : new Error("Recovery failed.")); }
      };
    };
    try {
      await clear();
      await work(async page => {
        signal?.throwIfAborted();
        await write(table => table.add({page}, [...prefix, session, page.index]));
      }, move);
    } finally {
      // A successful move already removed all scratch rows atomically.
      // Failed cleanup can be retried under the same lock on next restore.
      try { await clear(); } catch { /* No owner records are visible here. */ }
      db.close();
    }
  });
}
