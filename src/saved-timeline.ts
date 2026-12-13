import {MAX_HISTORY_BACKUP_PAGES, type HistoryCheckpoint, type HistoryRecord, type HistoryStore} from "./history-store";
import {readerMember} from "./history-receipt";
import {HISTORY_VISIBLE_RECORDS} from "./history-view";
import {yearOf, type FeedPost} from "./social-model";

export const TIMELINE_PAGE_SIZE = HISTORY_VISIBLE_RECORDS;
type Reader = Pick<HistoryStore, "checkpoint" | "batch">;
export interface PostPosition {batch: number; row: number}
export interface TimelineBookmark extends PostPosition {
  year: string;
  mediaOnly: boolean;
  oldest: boolean;
  query: string;
}
interface Reference extends PostPosition {timestamp: number | null; media: boolean}
export interface TimelineIndex {
  checkpoint: HistoryCheckpoint;
  complete: boolean;
  total: number;
  years: string[];
  matches: Reference[];
}
export interface TimelinePost extends PostPosition {post: FeedPost}

const changed = () => new Error("Saved history changed. Refresh the timeline.");
function check(expected: HistoryCheckpoint, actual: HistoryCheckpoint | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (expected.runId !== actual?.runId || expected.revision !== actual.revision) throw changed();
}

// History can include older, less structured records. Never project a message
// or account-data payload into a post, or coerce arbitrary objects into text.
function asPost(record: HistoryRecord): FeedPost {
  if (record.kind !== "post") throw changed();
  const v = record.value;
  const timestamp = typeof v.timestamp === "number" && Number.isSafeInteger(v.timestamp) &&
    v.timestamp >= 0 && v.timestamp <= 253_402_300_799 ? v.timestamp : null;
  const mediaPaths = Array.isArray(v.mediaPaths) ? v.mediaPaths.slice(0, 8).filter(readerMember) : [];
  return {
    id: record.id, timestamp,
    author: typeof v.author === "string" ? v.author : null,
    text: typeof v.text === "string" ? v.text : "",
    sourcePath: readerMember(v.sourcePath) ? v.sourcePath : "",
    mediaCount: typeof v.mediaCount === "number" && Number.isSafeInteger(v.mediaCount) &&
      v.mediaCount >= mediaPaths.length ? v.mediaCount : mediaPaths.length,
    mediaPaths,
  };
}

/** Read one authenticated batch at a time. Retain no post text or media paths in the index. */
export async function scanTimeline(store: Reader, source: string | undefined, query: string,
  signal: AbortSignal, progress: (done: number, pages: number) => void): Promise<TimelineIndex | null> {
  signal.throwIfAborted();
  const head = await store.checkpoint();
  signal.throwIfAborted();
  if (!head) return null;
  const {checkpoint, manifest} = head;
  if ((source && manifest.sourceSha256 !== source) || manifest.pages > MAX_HISTORY_BACKUP_PAGES) throw changed();
  const needle = query.trim().toLocaleLowerCase();
  const matches: Reference[] = [];
  const years = new Set<string>();
  let total = 0, seen = 0;
  for (let batch = 0; batch < manifest.pages; batch++) {
    signal.throwIfAborted();
    const page = await store.batch(batch);
    check(checkpoint, page.checkpoint, signal);
    seen += page.records.length;
    for (const [row, record] of page.records.entries()) {
      if (record.kind !== "post") continue;
      const post = asPost(record);
      total++;
      years.add(yearOf(post.timestamp));
      if (needle && !post.text.toLocaleLowerCase().includes(needle) &&
          !post.author?.toLocaleLowerCase().includes(needle)) continue;
      matches.push({batch, row, timestamp: post.timestamp, media: post.mediaCount > 0});
    }
    progress(batch + 1, manifest.pages);
  }
  check(checkpoint, (await store.checkpoint())?.checkpoint, signal);
  if (seen !== manifest.records) throw changed();
  return {checkpoint, complete: manifest.completed, total, matches,
    years: [...years].sort((a,b) => a === "unknown" ? 1 : b === "unknown" ? -1 : Number(b)-Number(a))};
}

export function orderTimeline(index: TimelineIndex, year: string, mediaOnly: boolean, oldest: boolean) {
  return index.matches.filter(ref => (!mediaOnly || ref.media) && (year === "all" || yearOf(ref.timestamp) === year))
    .sort((a,b) => {
      if (a.timestamp === b.timestamp) return a.batch - b.batch || a.row - b.row;
      if (a.timestamp === null) return 1;
      if (b.timestamp === null) return -1;
      return oldest ? a.timestamp - b.timestamp : b.timestamp - a.timestamp;
    });
}

/** Group just the visible references by batch so each needed page is decrypted once. */
export async function readTimelinePage(store: Reader, checkpoint: HistoryCheckpoint,
  ordered: readonly Reference[], page: number, signal: AbortSignal): Promise<TimelinePost[]> {
  signal.throwIfAborted();
  if (!Number.isSafeInteger(page) || page < 0 || page * TIMELINE_PAGE_SIZE >= ordered.length) throw changed();
  const start = page * TIMELINE_PAGE_SIZE;
  const positions = ordered.slice(start, start + TIMELINE_PAGE_SIZE);
  const output: TimelinePost[] = [];
  for (const batch of new Set(positions.map(ref => ref.batch))) {
    signal.throwIfAborted();
    const data = await store.batch(batch);
    check(checkpoint, data.checkpoint, signal);
    positions.forEach((ref, i) => {
      if (ref.batch !== batch) return;
      const record = data.records[ref.row];
      if (!record) throw changed();
      output[i] = {batch, row: ref.row, post: asPost(record)};
    });
  }
  check(checkpoint, (await store.checkpoint())?.checkpoint, signal);
  return output;
}
