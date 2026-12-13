import type {HistoryCheckpoint, HistoryRecord} from "./history-store";
import {orderSaved, readSavedPage, savedTimestamp, scanSaved,
  type SavedReader, type SavedReference, type Position, type Progress} from "./saved-pages";
import {validEngagement} from "./engagement";
import {readerMember} from "./history-receipt";
import {HISTORY_VISIBLE_RECORDS} from "./history-view";
import {yearOf, type FeedPost} from "./social-model";

export const TIMELINE_PAGE_SIZE = HISTORY_VISIBLE_RECORDS;
export type PostPosition = Position;
export interface TimelineBookmark extends PostPosition {
  year: string;
  mediaOnly: boolean;
  oldest: boolean;
  query: string;
}
export interface TimelineIndex {
  checkpoint: HistoryCheckpoint;
  complete: boolean;
  total: number;
  years: string[];
  matches: SavedReference[];
}
export interface TimelinePost extends PostPosition {post: FeedPost}

// History can include older, less structured records. Never project a message
// or account-data payload into a post, or coerce arbitrary objects into text.
function asPost(record: HistoryRecord): FeedPost {
  if (record.kind !== "post") throw new Error("Expected a saved post.");
  const v = record.value;
  const timestamp = savedTimestamp(v.timestamp);
  const mediaPaths = Array.isArray(v.mediaPaths) ? v.mediaPaths.slice(0, 8).filter(readerMember) : [];
  return {
    id: record.id, timestamp,
    author: typeof v.author === "string" ? v.author : null,
    text: typeof v.text === "string" ? v.text : "",
    sourcePath: readerMember(v.sourcePath) ? v.sourcePath : "",
    mediaCount: typeof v.mediaCount === "number" && Number.isSafeInteger(v.mediaCount) &&
      v.mediaCount >= mediaPaths.length ? v.mediaCount : mediaPaths.length,
    mediaPaths,
    ...(validEngagement(v.engagement) ? {engagement:v.engagement} : {}),
  };
}

export async function scanTimeline(store: SavedReader, source: string | undefined, query: string,
  signal: AbortSignal, progress: Progress): Promise<TimelineIndex | null> {
  const needle = query.trim().toLocaleLowerCase();
  const matches: SavedReference[] = [];
  const years = new Set<string>();
  let total = 0;
  const head = await scanSaved(store, source, signal, progress, (record,batch,row) => {
    if (record.kind !== "post") return;
    const post = asPost(record);
    total++;
    years.add(yearOf(post.timestamp));
    if (needle && !post.text.toLocaleLowerCase().includes(needle) &&
        !post.author?.toLocaleLowerCase().includes(needle)) return;
    matches.push({batch, row, timestamp: post.timestamp, media: post.mediaCount > 0});
  });
  if (!head) return null;
  return {...head, total, matches,
    years: [...years].sort((a,b) => a === "unknown" ? 1 : b === "unknown" ? -1 : Number(b)-Number(a))};
}

export function orderTimeline(index: TimelineIndex, year: string, mediaOnly: boolean, oldest: boolean) {
  return orderSaved(index.matches, year, mediaOnly, oldest);
}

export function readTimelinePage(store: SavedReader, checkpoint: HistoryCheckpoint,
  ordered: readonly SavedReference[], page: number, signal: AbortSignal): Promise<TimelinePost[]> {
  return readSavedPage(store,checkpoint,ordered,page,signal,(record,{batch,row}) => ({batch,row,post:asPost(record)}));
}
