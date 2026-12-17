import {rememberDate, type Calendar, type Memory} from "./memories";
import { countPost, engagementSummary, isInteraction, type PostLocation } from "./engagement";
import { savedTimestamp, scanSaved, type Progress, type SavedReader } from "./saved-pages";
import { savedConversationFolder } from "./saved-conversations";
import { readablePost, readableMessage, readableRecord } from "./import-health";
import type { SocialArchive } from "./social-model";

export interface Counts { posts: number; messages: number }
export interface Year extends Counts { year: string; months: Counts[]; highlights: (Memory | undefined)[] }
interface Thread { id: string; title: string; count: number }

function counts(): Counts { return {posts: 0, messages: 0}; }

// Retain calendar totals and thread labels only. Account fields, message bodies
// and attachments never enter the dashboard, even during a saved scan.
function collector() {
  const calendar:Calendar = new Map();
  const today = new Date();
  const years = new Map<string, Year>();
  const threads = new Map<string, Thread>();
  const total = counts(), undated = counts();
  const engagement = engagementSummary();
  let first: number | null = null, last: number | null = null, records = 0, ungrouped = 0;
  function add(kind: keyof Counts, timestamp: number | null) {
    total[kind]++;
    if (timestamp === null) { undated[kind]++; return; }
    const date = new Date(timestamp * 1000);
    if (first === null || timestamp < first) first = timestamp;
    if (last === null || timestamp > last) last = timestamp;
    const year = String(date.getFullYear());
    let entry = years.get(year);
    if (!entry) {
      entry = {year, ...counts(), months: Array.from({length: 12}, counts), highlights: Array(12).fill(undefined)};
      years.set(year, entry);
    }
    entry[kind]++;
    entry.months[date.getMonth()]![kind]++;
  }
  return {
    post(timestamp: unknown, values: unknown, location: PostLocation) {
      const date = savedTimestamp(timestamp);
      add("posts", date);
      rememberDate(calendar, date, location, today);
      if (date !== null) {
        const local = new Date(date*1000);
        const highlights = years.get(String(local.getFullYear()))!.highlights;
        const month = local.getMonth();
        if (!highlights[month] || date < highlights[month].timestamp) {
          highlights[month] = {timestamp:date,location};
        }
      }
      countPost(engagement, values, date, location);
    },
    account(category: unknown, record: unknown) {
      records++;
      if (category !== "engagement" || !record || typeof record !== "object") return;
      if (!("detail" in record) || typeof record.detail !== "string" || !readableRecord({detail:record.detail})) return;
      const action = "interaction" in record ? record.interaction : undefined;
      engagement.activity[isInteraction(action) ? action : "unclassified"]++;
    },
    message(timestamp: unknown, id: string | undefined, title: unknown) {
      add("messages", savedTimestamp(timestamp));
      if (!id) { ungrouped++; return; }
      const thread = threads.get(id);
      if (thread) thread.count++;
      else threads.set(id, {id, count: 1, title: typeof title === "string" && title.trim()
        ? title.trim().slice(0,120) : "Conversation"});
    },
    finish() {
      return {calendar, total, engagement, records, first, last, undated, ungrouped, conversations: threads.size,
        years: [...years.values()].sort((a,b) => Number(a.year) - Number(b.year)),
        top: [...threads.values()].sort((a,b) => b.count - a.count).slice(0,4)};
    },
  };
}

export function previewStats(social: SocialArchive) {
  const stats = collector();
  for (const [index,post] of social.posts.entries()) {
    if (readablePost(post)) stats.post(post.timestamp, post.engagement, index);
  }
  for (const chat of social.conversations) {
    for (const message of chat.messages) {
      if (readableMessage(message)) stats.message(message.timestamp, chat.id, chat.title);
    }
  }
  for (const category of social.dataCategories) {
    for (const record of category.records) if (readableRecord(record)) stats.account(category.id, record);
  }
  return stats.finish();
}

export type ProfileStats = ReturnType<typeof previewStats>;

export async function savedStats(store: SavedReader, source: string | undefined, _query: string,
  signal: AbortSignal, progress: Progress) {
  const stats = collector();
  const head = await scanSaved(store, source, signal, progress, (record,batch,row) => {
    const value = record.value;
    if (record.kind === "data") stats.account(value.categoryId, value.record);
    else if (record.kind === "post") stats.post(value.timestamp, value.engagement, {batch,row});
    else {
      const message = value.message;
      const valid = message && typeof message === "object" && !Array.isArray(message);
      stats.message(valid ? (message as Record<string,unknown>).timestamp : null,
        valid ? savedConversationFolder(value) : undefined, value.title);
    }
  });
  return head && {...stats.finish(), complete: head.complete};
}
