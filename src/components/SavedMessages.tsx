import {FavoriteButton} from "./Favorites";
import {useContext, useEffect, useMemo, useRef, useState} from "react";
import {ChevronLeft, ChevronRight, Paperclip} from "lucide-react";
import {formatNumber} from "../archive";
import type {HistoryWorkspace} from "../history-run";
import type {HistoryStore} from "../history-store";
import {HISTORY_VISIBLE_RECORDS as size} from "../history-view";
import {dateLabel, yearOf, type ChatMessage} from "../social-model";
import {readMessages, scanConversations, type ConversationIndex, type MessageBookmark,
  type SavedThread} from "../saved-conversations";
import {orderSaved, type SavedReference} from "../saved-pages";
import {Avatar} from "./Shared";
import {RecentContext, useVisit} from "../recent";
import {useSavedScan} from "./useSavedScan";
import MessageDays from "./MessageDays";
import SavedPages from "./SavedPages";

interface Display {
  query: string;
  sourceZip: string | null;
  initialMessage?: MessageBookmark;
  onHistory: (position?: MessageBookmark) => void;
}
export interface SavedMessageOptions extends HistoryWorkspace, Pick<Display,"initialMessage" | "onHistory"> {
  saved: boolean;
  onChange: (saved: boolean) => void;
  clearQuery: () => void;
}
interface Browser extends Display {
  onContext: (position: MessageBookmark) => void;
  store: HistoryStore;
  index: ConversationIndex;
  refresh: () => void;
}

function ReadError({refresh}: {refresh: () => void}) {
  return <div role="alert" className="soc-timeline-note">
    <p>Could not open saved messages. Refresh or lock and reopen this profile if its history changed.</p>
    <button type="button" className="soc-timeline-link" onClick={refresh}>Refresh messages</button>
  </div>;
}

export default function SavedMessages(props: SavedMessageOptions & Display & {sourceSha256?: string}) {
  const {active,refresh} = useSavedScan(props,props.sourceSha256,props.query,scanConversations);
  const [restore,setRestore] = useState(props.initialMessage);
  useEffect(()=>{ if (active?.scan) setRestore(undefined); },[active?.scan]);
  if (active?.error) return <ReadError refresh={refresh}/>;
  if (!active?.scan) return <p role="status" className="soc-timeline-note">Reading saved conversations… {active?.progress}</p>;
  const {store,index} = active.scan;
  return <div className="soc-saved-messages">
    <div className="soc-timeline-info">
      <span>{!index ? "No history has been imported for this profile yet." :
        formatNumber(index.total) + (index.total === 1 ? " saved conversation" : " saved conversations") +
        (index.complete ? "" : " · Partial import")}</span>
      <button type="button" className="soc-timeline-link" onClick={()=>props.onHistory()}>
        {!index ? "Open saved history" : index.complete ? "View import details" : "Continue in Saved history"}</button>
    </div>
    {!!index?.ungrouped && <p className="soc-timeline-note">{formatNumber(index.ungrouped)} messages without a reliable conversation folder can be reviewed in Saved history.</p>}
    {index && (index.threads.length
      ? <Inbox store={store} index={index} refresh={refresh} onHistory={props.onHistory}
          onContext={position=>{
            setRestore({...position,query:"",year:"all",attachments:false});
            props.clearQuery();
          }}
          initialMessage={restore} query={props.query} sourceZip={props.sourceZip}/>
      : <p role="status" className="soc-timeline-note">{index.total ? "No conversations match. Try another name or phrase." :
          "No conversations were found in the saved batches."}</p>)}
    <p className="soc-soft-caption">Read only. Some encrypted Messenger history may be missing from the export.</p>
  </div>;
}

function Inbox(props: Browser) {
  const {threads} = props.index;
  const [bookmark, setBookmark] = useState(props.initialMessage);
  const {initial} = useContext(RecentContext);
  const folder = bookmark?.conversationId ?? (initial?.view === "messages" ? initial.id : undefined);
  const [selected,setSelected] = useState(()=>Math.max(0,threads.findIndex(t=>t.id === folder)));
  const current = threads[selected]!;
  const start = Math.floor(selected/size)*size;
  const list = useRef<HTMLElement>(null);
  const selectedButton = useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if (list.current && selectedButton.current) {
      const offset = selectedButton.current.offsetTop;
      list.current.scrollTop = Math.max(0,offset + selectedButton.current.clientHeight - list.current.clientHeight);
    }
  },[]);
  function choose(i: number) {
    setBookmark(undefined);
    if (Math.floor(i/size) !== Math.floor(selected/size)) list.current?.scrollTo(0,0);
    setSelected(i);
  }
  return <div className="soc-inbox">
    <aside ref={list} className="soc-thread-list" aria-label="Saved conversations">
      <div className="soc-thread-title">
        {threads.length > size && <button type="button" aria-label="Previous conversations" disabled={!start}
          onClick={()=>choose(start-size)}><ChevronLeft size={17}/></button>}
        {props.query.trim() ? "Matching chats" : "All chats"}
        <span>{threads.length > size && formatNumber(start+1)+"–"+formatNumber(Math.min(start+size,threads.length))+" of "}{formatNumber(threads.length)}</span>
        {threads.length > size && <button type="button" aria-label="Next conversations" disabled={start+size >= threads.length}
          onClick={()=>choose(start+size)}><ChevronRight size={17}/></button>}
      </div>
      {threads.slice(start,start+size).map((thread,i)=>
        <button type="button" key={thread.id} className={"soc-thread"+(thread === current ? " active" : "")}
          ref={thread === current ? selectedButton : undefined} onClick={()=>choose(start+i)}
          aria-current={thread === current ? "true" : undefined}>
          <Avatar name={thread.title}/>
          <span className="soc-thread-info">
            <span className="soc-thread-line"><strong title={thread.title}>{thread.title}</strong>
              <time>{dateLabel(thread.lastTimestamp)}</time></span>
            <span className="soc-thread-preview" title={thread.id}>{formatNumber(thread.total)} {thread.total === 1 ? "message" : "messages"} · {thread.id.split("/").pop()}</span>
          </span>
        </button>)}
    </aside>
    <Thread {...props} key={current.id} thread={current} initialMessage={bookmark}/>
  </div>;
}

type ThreadProps = Browser & {thread: SavedThread};
function Thread(props: ThreadProps) {
  const {thread,initialMessage} = props;
  const [year,setYear] = useState(initialMessage?.year ?? "all");
  const [oldest,setOldest] = useState(initialMessage?.oldest ?? true);
  const [attachments,setAttachments] = useState(initialMessage?.attachments ?? false);
  const years = useMemo(()=>[...new Set(thread.rows.map(row=>yearOf(row.timestamp)))]
    .sort((a,b)=>a==="unknown"?1:b==="unknown"?-1:Number(b)-Number(a)),[thread]);
  const ordered = useMemo(()=>orderSaved(thread.rows,year,attachments,oldest),[thread,year,attachments,oldest]);
  const [restore,setRestore] = useState(initialMessage);
  useEffect(()=>setRestore(undefined),[]);
  return <section className="soc-chat" aria-label={"Saved conversation: "+thread.title}>
    <header className="soc-chat-top">
      <Avatar name={thread.title}/>
      <div><strong title={thread.title}>{thread.title}</strong>
        <span title={thread.id}>{thread.participants.length ? thread.participants.join(", ")+" · " : ""}{thread.id}</span>
      </div>
      <FavoriteButton target={{kind:"savedChat",key:thread.id,label:thread.title || "Conversation"}}/>
    </header>
    <div className="soc-feed-filters">
      <label className="soc-select-wrap">
        <select aria-label="Sort saved messages" value={oldest?"oldest":"newest"}
          onChange={e=>setOldest(e.target.value==="oldest")}>
          <option value="oldest">Oldest first</option><option value="newest">Newest first</option>
        </select>
      </label>
      <label className="soc-select-wrap">
        <select aria-label="Filter saved messages by year" value={year} onChange={e=>setYear(e.target.value)}>
          <option value="all">All years</option>
          {years.map(y=><option key={y} value={y}>{y==="unknown"?"Undated":y}</option>)}
        </select>
      </label>
      <label className={"soc-chip"+(attachments?" selected":"")}>
        <input type="checkbox" checked={attachments} onChange={e=>setAttachments(e.target.checked)}/>
        <Paperclip size={14} aria-hidden="true"/>Attachments
      </label>
    </div>
    {props.query.trim() && <div className="soc-chat-filter-status">{thread.rows.length === thread.total
      ? "Showing the matching conversation" : "Showing messages matching your search"}</div>}
    {!ordered.length ? <p className="soc-timeline-note" role="status">No messages match these filters.</p> :
      <MessagePage {...props} key={JSON.stringify([year,oldest,attachments])} initialMessage={restore}
        ordered={ordered} year={year} oldest={oldest} attachments={attachments}/>}
  </section>;
}

function MessagePage({thread,store,index,initialMessage,ordered,year,oldest,attachments,query,sourceZip,onHistory,onContext,refresh}:
  ThreadProps & {ordered: SavedReference[]; year: string; oldest: boolean; attachments: boolean}) {
  const [position] = useState(()=>initialMessage && query===initialMessage.query
    ? ordered.findIndex(r=>r.batch===initialMessage.batch && r.row===initialMessage.row) : -1);
  const [page,setPage] = useState(Math.max(0,Math.floor(position/size)));
  const [result,setResult] = useState<{page: number; messages?: ChatMessage[]; error?: boolean}>();
  const top = useRef<HTMLElement>(null);
  const focus = useRef(position >= 0);
  const source = useRef<HTMLButtonElement>(null);
  const current = result?.page===page ? result : undefined;
  useEffect(()=>{
    const controller = new AbortController();
    const {signal} = controller;
    readMessages(store,index.checkpoint,thread.id,ordered,page,signal).then(messages=>{
      if (!signal.aborted) setResult({page,messages});
    }).catch(()=>{
      if (!signal.aborted) setResult({page,error:true});
    });
    return ()=>controller.abort();
  },[store,index,thread,ordered,page]);
  useEffect(()=>{
    if (current?.messages && focus.current) {
      focus.current = false;
      source.current?.focus({preventScroll:true});
      source.current?.scrollIntoView({block:"center"});
    }
  },[current]);
  const row = current?.messages && ordered[page*size];
  useVisit(row ? {view:"messages", id:thread.id, title:thread.title, query,
    saved:{batch:row.batch, row:row.row, conversationId:thread.id, year, oldest, attachments, query}} : undefined);
  if (current?.error) return <ReadError refresh={refresh}/>;
  const rows = current?.messages;
  return <>
    <SavedPages label="Saved message pages" top={top} page={page} length={ordered.length}
      onPage={next=>{focus.current=false;setPage(next);top.current?.focus();}}/>
    {rows ? <div key={page} className="soc-chat-messages" tabIndex={0} role="region" aria-label="Saved message history">
      <MessageDays messages={rows} sourceZip={sourceZip} action={message=>{
        const i = page*size + rows.indexOf(message);
        const {batch,row} = ordered[i]!;
        const target = {batch,row,conversationId:thread.id,year,oldest,attachments,query};
        return <span className="soc-message-actions">
          {query.trim() && <button type="button" className="soc-timeline-link"
            onClick={()=>onContext(target)}>Show in conversation</button>}
          <button type="button" ref={position===i ? source : undefined} className="soc-timeline-link"
            onClick={()=>onHistory(target)}>View source</button>
        </span>;
      }}/>
    </div> : <p role="status" className="soc-timeline-note">Opening messages…</p>}
  </>;
}
