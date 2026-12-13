import type {HistoryCheckpoint, HistoryRecord} from "./history-store";
import {readerInt, readerMember} from "./history-receipt";
import {readSavedPage, savedTimestamp, scanSaved,
  type Position, type Progress, type SavedReader, type SavedReference} from "./saved-pages";
import type {ChatMessage} from "./social-model";

export interface MessageBookmark extends Position {
  conversationId: string;
  year: string;
  attachments: boolean;
  oldest: boolean;
  query: string;
}

export interface SavedThread {
  id: string;
  title: string;
  participants: string[];
  lastTimestamp: number | null;
  rows: SavedReference[];
  total: number;
}
export interface ConversationIndex {
  checkpoint: HistoryCheckpoint;
  complete: boolean;
  threads: SavedThread[];
  total: number;
  ungrouped: number;
}

const text = (value: unknown) => typeof value === "string" ? value : "";

// Legacy records without reliable folder identity remain available by source.
// Never guess a conversation from its display name or sender.
export function savedConversationFolder({conversationId, sourcePath}: HistoryRecord["value"]) {
  if (!readerMember(sourcePath)) return;
  const split = sourcePath.lastIndexOf("/");
  const folder = split < 0 ? sourcePath : sourcePath.slice(0,split);
  return folder && conversationId === folder ? folder : undefined;
}
function decode(record: HistoryRecord, batch: number, row: number) {
  if (record.kind !== "message") return;
  const {message} = record.value;
  const folder = savedConversationFolder(record.value);
  if (!folder || !message || typeof message !== "object" || Array.isArray(message)) return;
  const value = message as Record<string, unknown>;
  const mediaPaths = Array.isArray(value.mediaPaths) ? value.mediaPaths.slice(0,8).filter(readerMember) : [];
  const chat: ChatMessage = {
    id: batch + "/" + row, sender: text(value.sender).trim() || "Unknown sender",
    timestamp: savedTimestamp(value.timestamp), text: text(value.text), mediaPaths,
    attachments: readerInt(value.attachments,4194304) ? Math.max(value.attachments,mediaPaths.length) : mediaPaths.length,
  };
  return {folder, chat};
}

/** Only the directory, conversation labels and compact positions survive a scan. */
export async function scanConversations(store: SavedReader, source: string | undefined, query: string,
  signal: AbortSignal, progress: Progress): Promise<ConversationIndex | null> {
  const needle = query.trim().toLocaleLowerCase();
  const includes = (s: string) => s.toLocaleLowerCase().includes(needle);
  const groups = new Map<string, SavedThread & {byName: boolean; hits: SavedReference[]}>();
  let ungrouped = 0;
  const head = await scanSaved(store, source, signal, progress, (record,batch,row) => {
    if (record.kind !== "message") return;
    const item = decode(record,batch,row);
    if (!item) { ungrouped++; return; }
    const {folder,chat} = item;
    const title = text(record.value.title).trim();
    const names = record.value.participants;
    const participants = Array.isArray(names) ? names.slice(0,30).map(text).filter(Boolean) : [];
    let thread = groups.get(folder);
    if (!thread) {
      thread = {id:folder, title:title || folder.split("/").pop() || "Conversation", participants,
        lastTimestamp:null, rows:[], total:0, byName:!needle || includes(folder), hits:[]};
      groups.set(folder,thread);
    }
    if (!thread.participants.length && participants.length) thread.participants = participants;
    if (!thread.byName && (includes(title) || participants.some(includes))) thread.byName = true;
    if (chat.timestamp !== null && (thread.lastTimestamp === null || chat.timestamp > thread.lastTimestamp)) {
      thread.lastTimestamp = chat.timestamp;
    }
    const ref = {batch,row,timestamp:chat.timestamp,media:chat.attachments > 0};
    thread.rows.push(ref);
    thread.total++;
    if (needle && (includes(chat.sender) || includes(chat.text))) thread.hits.push(ref);
  });
  if (!head) return null;
  const threads: SavedThread[] = [];
  for (const {hits,byName,...thread} of groups.values()) {
    if (!byName && !hits.length) continue;
    if (hits.length) thread.rows = hits;
    threads.push(thread);
  }
  threads.sort((a,b) => (b.lastTimestamp ?? -1) - (a.lastTimestamp ?? -1));
  return {...head,threads,total:groups.size,ungrouped};
}

export function readMessages(store: SavedReader, checkpoint: HistoryCheckpoint, folder: string,
  ordered: SavedReference[], page: number, signal: AbortSignal) {
  return readSavedPage(store,checkpoint,ordered,page,signal,(record,{batch,row}) => {
    const item = decode(record,batch,row);
    if (!item || item.folder !== folder) throw new Error("The saved conversation changed.");
    return item.chat;
  });
}
