import {metrics, validEngagement, type PostEngagement} from "./engagement";
import {HISTORY_READER_REVISION, readerInt, readerMember, type HistoryReceipt} from "./history-receipt";
import type {HistoryCheckpoint, HistoryRecord} from "./history-store";
import {savedConversationFolder} from "./saved-conversations";
import {checkSavedCheckpoint, readSavedPage, savedTimestamp, scanSavedBatches,
  type Position, type Progress, type SavedReader} from "./saved-pages";

export interface Occurrence extends Position {
  id: string;
  entry: number;
  ordinal: number;
}
export interface DuplicateGroup {
  timestamp: number;
  rows: Occurrence[];
  differentCounts: boolean;
}
export interface ReviewIndex {
  checkpoint: HistoryCheckpoint;
  complete: boolean;
  groups: DuplicateGroup[];
  batches: number;
  eligible: number;
  total: number;
  limited: boolean;
}

function usable(value: unknown): value is string {
  // Both native readers mark clipped fields with an ellipsis. Skip ambiguous
  // endings too, including HTML where whitespace was trimmed before clipping.
  return typeof value === "string" && !!value.trim() && !value.endsWith("…") &&
    value.length <= 16_000 && (value.length <= 8_000 || Array.from(value).length <= 8_000);
}

function candidate(record: HistoryRecord, receipt: HistoryReceipt | null) {
  const doc = receipt?.document;
  if (!doc || receipt.parserRevision !== HISTORY_READER_REVISION || receipt.diagnostic ||
    !readerInt(doc.entryIndex, 249_999) || !readerMember(doc.sourcePath) ||
    !(doc.format === "JSON" ? /\.json$/i : /\.html?$/i).test(doc.sourcePath) ||
    !readerInt(record.sourceOrdinal, 4 * 1024 * 1024) || !/^[a-f0-9]{64}$/.test(record.id)) return;
  const {value, kind} = record;
  if (value.sourcePath !== doc.sourcePath || (kind !== "post" && kind !== "message")) return;
  const folder = kind === "message" ? savedConversationFolder(value) : null;
  if (kind === "message" && !folder) return;
  const item = kind === "post" ? value : value.message;
  if (!item || typeof item !== "object" || Array.isArray(item)) return;
  const fields = item as Record<string,unknown>;
  if (fields.id !== doc.sourcePath + "#" + record.sourceOrdinal ||
    (kind === "post" ? fields.mediaCount : fields.attachments) !== 0 ||
    !Array.isArray(fields.mediaPaths) || fields.mediaPaths.length) return;
  const person = kind === "post" ? fields.author : fields.sender;
  const timestamp = savedTimestamp(fields.timestamp);
  if (timestamp === null || !usable(person) || !usable(fields.text) ||
    /^unknown(?: sender| author)?$/i.test(person.trim())) return;
  const engagement = kind === "post" && doc.format === "JSON" && validEngagement(fields.engagement)
    ? fields.engagement : undefined;
  return {kind, person, timestamp, text:fields.text, folder, engagement,
    entry:doc.entryIndex, path:doc.sourcePath, format:doc.format, ordinal:record.sourceOrdinal};
}
export type Comparison = NonNullable<ReturnType<typeof candidate>>;

function key({kind, timestamp, person, text, folder}: Comparison) {
  return JSON.stringify([kind, timestamp, person, text, folder]);
}

function verified(record: HistoryRecord, ref: Occurrence, receipt: HistoryReceipt | null) {
  const item = candidate(record, receipt);
  if (!item || record.id !== ref.id || item.entry !== ref.entry || item.ordinal !== ref.ordinal) {
    throw new Error("The source record changed.");
  }
  return item;
}

const encoder = new TextEncoder();
async function digest(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return String.fromCharCode(...new Uint8Array(bytes));
}

const limits = {positions:65_536, comparisonUnits:4_194_304};
class ReviewLimit extends Error {}

export async function scanDuplicates(store: SavedReader, source: string | undefined, _query: string,
  signal: AbortSignal, progress: Progress, budget = limits, hash = digest): Promise<ReviewIndex | null> {
  if (!source) throw new Error("A verified source is required.");
  const buckets = new Map<string, Occurrence[]>();
  const seen = new Set<string>();
  let batches = 0, total = 0;
  const start = await store.checkpoint();
  signal.throwIfAborted();
  if (!start) return null;
  const {checkpoint, manifest} = start;
  const result = (groups: DuplicateGroup[], limited: boolean): ReviewIndex => ({
    checkpoint, complete:manifest.completed, groups, batches, total, eligible:seen.size, limited,
  });

  try {
    const head = await scanSavedBatches(store, source, signal, progress, async (page,batch) => {
      checkSavedCheckpoint(checkpoint, page.checkpoint, signal);
      const pending: Promise<{ref:Occurrence; digest:string}>[] = [];
      for (const [row,record] of page.records.entries()) {
        const item = candidate(record, page.receipt);
        if (!item) continue;
        const {entry,ordinal} = item;
        const position = entry + "/" + ordinal;
        if (seen.has(position)) continue;
        if (seen.size >= budget.positions) throw new ReviewLimit();
        seen.add(position);
        const ref = {id:record.id, batch,row,entry,ordinal};
        pending.push(hash(key(item)).then(digest => ({ref,digest})));
      }
      // Resolve in source order even when WebCrypto finishes out of order.
      for (const {ref,digest} of await Promise.all(pending)) {
        const bucket = buckets.get(digest);
        if (bucket) bucket.push(ref);
        else buckets.set(digest,[ref]);
      }
      batches++;
      total += page.records.length;
    });
    checkSavedCheckpoint(checkpoint, head?.checkpoint, signal);

    // Only decrypt suspect batches a second time. Exact field equality, never
    // the digest, determines membership. Discard keys before returning.
    const byBatch = new Map<number, Occurrence[]>();
    for (const rows of buckets.values()) {
      if (!rows.some(r => r.entry !== rows[0]!.entry)) continue;
      for (const ref of rows) {
        const refs = byBatch.get(ref.batch);
        if (refs) refs.push(ref);
        else byBatch.set(ref.batch,[ref]);
      }
    }
    buckets.clear();
    const exact = new Map<string, {group:DuplicateGroup; first?:PostEngagement}>();
    let units = 0;
    for (const [batch,refs] of byBatch) {
      signal.throwIfAborted();
      const page = await store.batch(batch);
      checkSavedCheckpoint(checkpoint, page.checkpoint, signal);
      for (const ref of refs) {
        const item = verified(page.records[ref.row]!,ref,page.receipt);
        const match = key(item);
        const found = exact.get(match);
        if (found) {
          found.group.rows.push(ref);
          found.group.differentCounts ||= metrics.some(k => item.engagement?.[k] !== found.first?.[k]);
        } else {
          units += match.length;
          if (units > budget.comparisonUnits) throw new ReviewLimit();
          exact.set(match,{group:{timestamp:item.timestamp,rows:[ref],differentCounts:false}, first:item.engagement});
        }
      }
    }
    checkSavedCheckpoint(checkpoint, (await store.checkpoint())?.checkpoint, signal);
    const groups: DuplicateGroup[] = [];
    for (const {group} of exact.values()) {
      if (!group.rows.some(r => r.entry !== group.rows[0]!.entry)) continue;
      group.rows.sort((a,b) => a.batch-b.batch || a.row-b.row);
      groups.push(group);
    }
    groups.sort((a,b) => b.timestamp-a.timestamp || a.rows[0]!.batch-b.rows[0]!.batch || a.rows[0]!.row-b.rows[0]!.row);
    return result(groups,false);
  } catch (error) {
    if (!(error instanceof ReviewLimit)) throw error;
    checkSavedCheckpoint(checkpoint, (await store.checkpoint())?.checkpoint, signal);
    return result([],true);
  }
}

export async function readComparisons(store: SavedReader, index: ReviewIndex, rows: Occurrence[],
  page: number, signal: AbortSignal) {
  if (!rows.length) {
    checkSavedCheckpoint(index.checkpoint, (await store.checkpoint())?.checkpoint, signal);
    return [];
  }
  return readSavedPage(store,index.checkpoint,rows,page,signal,verified);
}
