import {savedConversationFolder} from "./saved-conversations";
import type {HistoryCheckpoint, HistoryRecord} from "./history-store";
import type {MatchKind, PreviewSearchKind} from "./preview-search";
import {orderSaved, readSavedPage, savedTimestamp, scanSaved,
  type Position, type Progress, type SavedReader, type SavedReference} from "./saved-pages";
import {yearOf} from "./social-model";
import {findMatchRange, safeEnd, safeStart} from "./search-text";

export interface SearchBookmark extends Position {
  query: string;
  filter: PreviewSearchKind;
  year: string;
  oldest: boolean;
}

export interface SearchRef extends SavedReference {
  kind: MatchKind;
  thread?: number;
  summary?: boolean;
}
export interface SavedSearchIndex {
  checkpoint: HistoryCheckpoint;
  complete: boolean;
  years: string[];
  matches: SearchRef[];
}
export interface SearchDetail {title: string; excerpt: string; source: string}
export interface SearchResult {ref: SearchRef; detail: SearchDetail | null}

const string = (value: unknown) => typeof value === "string" ? value : "";
const object = (value: unknown): Record<string,unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string,unknown> : {};
const includes = (text: string, needle: string) => text.toLocaleLowerCase().includes(needle);

function fields(record: HistoryRecord) {
  const value = record.value;
  if (record.kind === "message") {
    const message = object(value.message);
    const participants = Array.isArray(value.participants) ? value.participants.map(string).filter(Boolean) : [];
    return {title:string(message.sender), body:string(message.text), label:string(value.title),
      participants, source:string(value.sourcePath), timestamp:savedTimestamp(message.timestamp)};
  }
  if (record.kind === "data") {
    const item = object(value.record);
    return {title:string(item.title), body:string(item.detail), label:string(value.categoryLabel),
      participants:[], source:string(item.sourcePath), timestamp:savedTimestamp(item.timestamp)};
  }
  return {title:string(value.author), body:string(value.text), label:"", participants:[],
    source:string(value.sourcePath), timestamp:savedTimestamp(value.timestamp)};
}

/** Scan full saved fields before clipping. Keep only positions, dates and numeric group IDs. */
export async function scanSearch(store: SavedReader, source: string | undefined, query: string,
  signal: AbortSignal, progress: Progress): Promise<SavedSearchIndex | null> {
  const needle = query.trim().toLocaleLowerCase();
  signal.throwIfAborted();
  if (!needle) return null;
  const matches: SearchRef[] = [];
  const years = new Set<string>();
  const folders = new Map<string,number>();
  let nextThread = 0;
  const head = await scanSaved(store,source,signal,progress,(record,batch,row)=>{
    const {title,body,label,participants,source:path,timestamp} = fields(record);
    years.add(yearOf(timestamp));
    const direct = includes(body,needle) || includes(title,needle);
    if (!direct && !includes(label,needle) && !(record.kind === "message"
      ? participants.some(name => includes(name,needle)) : includes(path,needle))) return;
    const ref: SearchRef = {batch,row,timestamp,kind:record.kind,media:false};
    if (record.kind === "message") {
      // Only merge metadata matches when the export confirms the same folder.
      const folder = savedConversationFolder(record.value);
      if (folder) {
        if (!folders.has(folder)) folders.set(folder,nextThread++);
        ref.thread = folders.get(folder)!;
      } else ref.thread = nextThread++;
      ref.summary = !direct;
    }
    matches.push(ref);
  });
  if (!head) return null;
  return {...head,matches,years:[...years].sort((a,b)=>a==="unknown"?1:b==="unknown"?-1:Number(b)-Number(a))};
}

/** Choose one actual source for a matching thread, independent of the requested sort.
 * Apply year first so a message outside that year cannot suppress its summary. */
export function searchRows(index: SavedSearchIndex, filter: PreviewSearchKind, year: string, oldest: boolean) {
  const rows: SearchRef[] = [];
  const direct = new Set<number>();
  const summaries = new Map<number,SearchRef>();
  for (const ref of index.matches) {
    if (filter !== "all" && ref.kind !== filter) continue;
    if (year !== "all" && yearOf(ref.timestamp) !== year) continue;
    if (!ref.summary) {
      rows.push(ref);
      if (ref.thread !== undefined) direct.add(ref.thread);
    } else if (ref.thread !== undefined) {
      const previous = summaries.get(ref.thread);
      if (!previous || (ref.timestamp ?? -1) > (previous.timestamp ?? -1)) summaries.set(ref.thread,ref);
    }
  }
  for (const [id,ref] of summaries) if (!direct.has(id)) rows.push(ref);
  return orderSaved(rows,"all",false,oldest);
}

function excerpt(text: string, needle: string, limit = 260, folded?: string) {
  if (text.length <= limit) return text;
  // Map the lowercased match back to original offsets (İ lowercases to two units).
  const match = findMatchRange(text,needle,folded)?.start ?? -1;
  const start = safeStart(text,Math.max(0,match-75));
  const end = safeEnd(text,Math.min(text.length,start+Math.max(limit,Math.min(needle.length+150,650))));
  return (start ? "…" : "") + text.slice(start,end) + (end < text.length ? "…" : "");
}

function describe(record: HistoryRecord, ref: SearchRef, query: string): SearchDetail {
  const needle = query.trim().toLocaleLowerCase();
  const {title,body,source,label,participants} = fields(record);
  const heading = ref.summary ? label || "Conversation" :
    record.kind === "message" ? [title || "Unknown sender",label].filter(Boolean).join(" · ") :
    title || (record.kind === "post" ? "Saved post" : "Account data record");
  // A metadata match should explain why the result was found without quoting unrelated messages.
  const extra = participants.join(", ");
  const candidates = ref.summary ? [extra] : record.kind === "message" ? [body] : [body,label,source];
  // find() stops at the first hit, so `folded` is that field's fold; reuse it for the excerpt.
  let folded = "";
  const found = candidates.find(field=>(folded = field.toLocaleLowerCase()).includes(needle));
  const context = found ||
    (ref.summary ? extra || "Conversation name matched." : body || label || "No text supplied.");
  return {title:excerpt(heading,needle,140),excerpt:excerpt(context,needle,260,found ? folded : undefined),source};
}

export function readSearchPage(store: SavedReader, checkpoint: HistoryCheckpoint, rows: SearchRef[],
  page: number, query: string, signal: AbortSignal): Promise<SearchResult[]> {
  return readSavedPage(store,checkpoint,rows,page,signal,(record,ref)=>{
    if (record.kind !== ref.kind) throw new Error("Search result changed.");
    return {ref, detail:record.kind === "data" ? null : describe(record,ref,query)};
  });
}

/** Reveal only the chosen record, rechecking the workspace and checkpoint first. */
export async function revealSearchRecord(store: SavedReader, checkpoint: HistoryCheckpoint,
  row: SearchRef, query: string, signal: AbortSignal) {
  const [detail] = await readSavedPage(store,checkpoint,[row],0,signal,(record,ref)=>{
    if (record.kind !== "data" || ref.kind !== "data") throw new Error("Account record changed.");
    return describe(record,ref,query);
  });
  return detail!;
}
