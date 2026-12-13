import {MAX_HISTORY_BACKUP_PAGES, type HistoryBatch, type HistoryCheckpoint, type HistoryRecord, type HistoryStore} from "./history-store";
import {HISTORY_VISIBLE_RECORDS} from "./history-view";
import {yearOf} from "./social-model";

export type SavedReader = Pick<HistoryStore,"checkpoint" | "batch">;
export interface Position {batch: number; row: number}
export interface SavedReference extends Position {timestamp: number | null; media: boolean}
export type Progress = (done: number, pages: number) => void;

const changed = () => new Error("Saved history changed. Refresh the view.");
export function checkSavedCheckpoint(expected: HistoryCheckpoint, actual: HistoryCheckpoint | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (expected.runId !== actual?.runId || expected.revision !== actual.revision) throw changed();
}

export function savedTimestamp(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 &&
    value <= 253_402_300_799 ? value : null;
}

/** Never combine records from different sources or checkpoint revisions. */
export async function scanSaved(store: SavedReader, source: string | undefined, signal: AbortSignal,
  progress: Progress, visit: (record: HistoryRecord, batch: number, row: number) => void) {
  return scanSavedBatches(store, source, signal, progress, (page, batch) => {
    page.records.forEach((record, row) => visit(record, batch, row));
  });
}

export async function scanSavedBatches(store: SavedReader, source: string | undefined, signal: AbortSignal,
  progress: Progress, visit: (page: HistoryBatch, batch: number) => void | Promise<void>) {
  signal.throwIfAborted();
  const head = await store.checkpoint();
  signal.throwIfAborted();
  if (!head) return null;
  const {checkpoint, manifest} = head;
  if ((source && manifest.sourceSha256 !== source) || manifest.pages > MAX_HISTORY_BACKUP_PAGES) throw changed();
  let seen = 0;
  for (let batch = 0; batch < manifest.pages; batch++) {
    signal.throwIfAborted();
    const page = await store.batch(batch);
    checkSavedCheckpoint(checkpoint, page.checkpoint, signal);
    seen += page.records.length;
    await visit(page, batch);
    signal.throwIfAborted();
    progress(batch + 1, manifest.pages);
  }
  checkSavedCheckpoint(checkpoint, (await store.checkpoint())?.checkpoint, signal);
  if (seen !== manifest.records) throw changed();
  return {checkpoint, complete: manifest.completed};
}

export function orderSaved<R extends SavedReference>(rows: readonly R[], year: string, mediaOnly: boolean, oldest: boolean) {
  return rows.filter(ref => (!mediaOnly || ref.media) && (year === "all" || yearOf(ref.timestamp) === year))
    .sort((a,b) => {
      if (a.timestamp === b.timestamp) return a.batch - b.batch || a.row - b.row;
      if (a.timestamp === null) return 1;
      if (b.timestamp === null) return -1;
      return oldest ? a.timestamp - b.timestamp : b.timestamp - a.timestamp;
    });
}

/** Decrypt each batch needed by the current window just once. */
export async function readSavedPage<T, R extends Position>(store: SavedReader, checkpoint: HistoryCheckpoint,
  ordered: readonly R[], page: number, signal: AbortSignal,
  project: (record: HistoryRecord, ref: R, receipt: HistoryBatch["receipt"]) => T): Promise<T[]> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(page) || page < 0 || page * HISTORY_VISIBLE_RECORDS >= ordered.length) throw changed();
  const start = page * HISTORY_VISIBLE_RECORDS;
  const positions = ordered.slice(start, start + HISTORY_VISIBLE_RECORDS);
  const output: T[] = [];
  for (const batch of new Set(positions.map(ref => ref.batch))) {
    signal.throwIfAborted();
    const data = await store.batch(batch);
    checkSavedCheckpoint(checkpoint, data.checkpoint, signal);
    positions.forEach((ref, i) => {
      if (ref.batch !== batch) return;
      const record = data.records[ref.row];
      if (!record) throw changed();
      output[i] = project(record, ref, data.receipt);
    });
  }
  checkSavedCheckpoint(checkpoint, (await store.checkpoint())?.checkpoint, signal);
  return output;
}
