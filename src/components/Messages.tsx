import {FavoriteButton} from "./Favorites";
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronDown, Image as ImageIcon, LockKeyhole, MessageCircle, MessagesSquare, Search, SlidersHorizontal, X } from "lucide-react";
import { RecentContext, useVisit } from "../recent";
import { formatNumber } from "../archive";
import { availableMessageSenders, availableMessageYears, dateLabel, filterConversations, filterThreadMessages, type Conversation, type ImportedArchive } from "../social-model";
import { Avatar, EmptyState } from "./Shared";
import MessageDays from "./MessageDays";
import SavedMessages, {type SavedMessageOptions} from "./SavedMessages";

export default function Messages({ archive, query, sourceZip, history }: {
  archive: ImportedArchive; query: string; sourceZip: string | null; history?: SavedMessageOptions;
}) {
  const chats = useMemo(() => history?.saved ? [] : filterConversations(archive.social.conversations, query), [archive, query, history?.saved]);
  const {initial} = useContext(RecentContext);
  const [selected, setSelected] = useState<string | null>(initial?.view === "messages" ? initial.id : null);
  const current = chats.find(chat => chat.id === selected) ?? chats[0];
  const messageQuery = query.trim().toLocaleLowerCase();

  return <div className="soc-content soc-messages-page">
    <div className="soc-page-heading"><h1>Conversations<span>.</span></h1>
      {history ? <div className="soc-timeline-source" role="group" aria-label="Conversation source">
        <button type="button" aria-pressed={!history.saved} onClick={()=>history.onChange(false)}>Preview</button>
        <button type="button" aria-pressed={history.saved} onClick={()=>history.onChange(true)}>Saved messages</button>
      </div> : <p>Find your people and revisit messages organized by person and date.</p>}</div>
    {history?.saved ? <SavedMessages {...history} key={history.snapshot.revision} sourceSha256={archive.sourceSha256}
      query={query} sourceZip={sourceZip}/> : <>
    <div className="soc-inbox">
      <aside className="soc-thread-list" aria-label="Conversations">
        <div className="soc-thread-title">{query.trim() ? "Matching conversations" : "All conversations"} <span>{formatNumber(chats.length)}</span></div>
        {chats.map((chat) => {
          const latest = chat.messages[chat.messages.length - 1];
          return <button type="button" key={chat.id} className={"soc-thread " + (current?.id === chat.id ? "active" : "")}
            onClick={() => setSelected(chat.id)} aria-current={current?.id === chat.id ? "true" : undefined}>
            <Avatar name={chat.title}/>
            <span className="soc-thread-info"><span className="soc-thread-line"><strong title={chat.title}>{chat.title}</strong>
              <time>{dateLabel(chat.lastTimestamp)}</time></span>
              <span className="soc-thread-preview">{latest?.text || (latest?.attachments ? "Shared an attachment" : "No readable messages")}</span>
            </span>
          </button>;
        })}
        {chats.length === 0 && <div className="soc-thread-empty"><MessageCircle size={24}/>
          <strong>No conversations found</strong><p>Try another name or import a Facebook HTML or JSON export that includes messages.</p></div>}
      </aside>
      {current ? <ConversationPane key={JSON.stringify([current.id, messageQuery])}
        current={current} query={query} sourceZip={sourceZip}/> :
        <section className="soc-chat" aria-label="Conversation preview">
          <EmptyState icon={MessagesSquare} title="Select a conversation">
            Imported conversations appear here, organized by participant and date.
          </EmptyState>
        </section>}
    </div>
    {archive.social.conversations.length > 0 && <p className="soc-soft-caption">
      Some end-to-end encrypted Messenger history may not be included in a standard Facebook download.</p>}</>}
  </div>;
}

function ConversationPane({ current, query, sourceZip }: {
  current: Conversation;
  query: string;
  sourceZip: string | null;
}) {
  const {initial} = useContext(RecentContext);
  const start = initial?.view === "messages" && initial.id === current.id && initial.query === query
    ? initial.filters : undefined;
  const [messageSearch, setMessageSearch] = useState(start?.messageSearch ?? "");
  const [year, setYear] = useState(start?.year ?? "all");
  const [attachmentsOnly, setAttachmentsOnly] = useState(start?.attachmentsOnly ?? false);
  const [sender, setSender] = useState(start?.sender ?? "all");
  const [fromDate, setFromDate] = useState(start?.fromDate ?? "");
  const [throughDate, setThroughDate] = useState(start?.throughDate ?? "");
  const [showExtra, setShowExtra] = useState(start?.showExtra ?? false);
  const [windowSize, setWindowSize] = useState(250);
  const years = useMemo(() => availableMessageYears(current.messages), [current]);
  const senders = useMemo(() => availableMessageSenders(current.messages), [current]);
  const hasInvalidRange = Boolean(fromDate && throughDate && fromDate > throughDate);
  const advancedCount = Number(sender !== "all") + Number(Boolean(fromDate)) + Number(Boolean(throughDate));
  const searchMatches = useMemo(() => query.trim()
    ? filterThreadMessages(current.messages, query, "all", false) : [], [current.messages, query]);
  // A thread title or participant may match even when none of its messages do.
  const searchableMessages = searchMatches.length > 0 ? searchMatches : current.messages;
  const filtered = useMemo(() => filterThreadMessages(
    searchableMessages, messageSearch, year, attachmentsOnly, {sender, fromDate, throughDate},
  ), [searchableMessages, messageSearch, year, attachmentsOnly, sender, fromDate, throughDate]);
  useVisit(filtered.length ? {view:"messages", id:current.id, title:current.title, query,
    filters:{messageSearch,year,attachmentsOnly,sender,fromDate,throughDate,showExtra}} : undefined);
  const visibleMessages = filtered.slice(-windowSize);
  const scroll = useRef<HTMLDivElement>(null);
  const previousHeight = useRef<number | null>(null);
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [current.id, messageSearch, year, attachmentsOnly, sender, fromDate, throughDate]);
  useLayoutEffect(() => {
    if (previousHeight.current === null || !scroll.current) return;
    const heightBefore = previousHeight.current;
    previousHeight.current = null;
    scroll.current.scrollTop += scroll.current.scrollHeight - heightBefore;
  }, [windowSize, current.id]);

  function clearFilters() {
    setMessageSearch("");
    setYear("all");
    setAttachmentsOnly(false);
    setSender("all");
    setFromDate("");
    setThroughDate("");
    setWindowSize(250);
    previousHeight.current = null;
  }

  function loadOlder() {
    previousHeight.current = scroll.current?.scrollHeight ?? null;
    setWindowSize(current => current + 250);
  }

  return <section className="soc-chat" aria-label={"Conversation: " + current.title}>
    <header className="soc-chat-top"><Avatar name={current.title}/>
      <div><strong>{current.title}</strong><span>{current.participants.length
        ? current.participants.join(", ") : "Participants not included"}</span></div>
      <FavoriteButton target={{kind:"chat",key:current.id,label:current.title || "Conversation"}}/>
      <span className="soc-chat-count">{formatNumber(current.messages.length)} messages</span>
    </header>
    <div className="soc-chat-filters" role="group" aria-label="Filter messages in this conversation">
      <label className="soc-chat-search"><Search size={16} aria-hidden="true"/>
        <span className="sr-only">Search within this conversation</span>
        <input type="search" value={messageSearch} placeholder="Search within conversation"
          onChange={event => { setMessageSearch(event.target.value); setWindowSize(250); }}/>
      </label>
      <label className="soc-chat-year"><CalendarDays size={15} aria-hidden="true"/>
        <span className="sr-only">Filter conversation by year</span>
        <select value={year} onChange={event => { setYear(event.target.value); setWindowSize(250); }}>
          <option value="all">All dates</option>
          {years.map(value => <option value={value} key={value}>
            {value === "unknown" ? "Unknown date" : value}
          </option>)}
        </select>
      </label>
      <label className={"soc-chat-attachments " + (attachmentsOnly ? "selected" : "")}>
        <input type="checkbox" checked={attachmentsOnly}
          onChange={event => { setAttachmentsOnly(event.target.checked); setWindowSize(250); }}/>
        <ImageIcon size={15} aria-hidden="true"/> Attachments
      </label>
      <button type="button" className={"soc-chat-advanced-toggle " + (showExtra ? "active" : "")}
        aria-expanded={showExtra} aria-controls="soc-chat-advanced-filters"
        onClick={() => setShowExtra(value => !value)}>
        <SlidersHorizontal size={15} aria-hidden="true"/>
        More filters{advancedCount ? " (" + advancedCount + ")" : ""}
        <ChevronDown size={14} aria-hidden="true"/>
      </button>
    </div>
    {showExtra && <div id="soc-chat-advanced-filters" className="soc-chat-advanced">
      <label>Participant
        <select value={sender} onChange={event => { setSender(event.target.value); setWindowSize(250); }}>
          <option value="all">All participants</option>
          {senders.map(name => <option key={name} value={name}>{name}</option>)}
        </select>
      </label>
      <label>From date
        <input type="date" value={fromDate}
          onChange={event => { setFromDate(event.target.value); setWindowSize(250); }}/>
      </label>
      <label>Through date
        <input type="date" min={fromDate || undefined} value={throughDate}
          onChange={event => { setThroughDate(event.target.value); setWindowSize(250); }}/>
      </label>
      <button type="button" className="soc-chat-clear" onClick={clearFilters}
        disabled={!messageSearch && year === "all" && !attachmentsOnly && !advancedCount}>
        <X size={14} aria-hidden="true"/> Clear filters
      </button>
    </div>}
    {hasInvalidRange && <p className="soc-chat-filter-error" role="alert">
      The end date must be on or after the start date.
    </p>}
    <div className="soc-chat-filter-status" role="status">
      {formatNumber(filtered.length)} matching messages
      {query.trim() && (searchMatches.length > 0 ? " · Filtered by conversation search" : " · Matched by conversation name or participant")}
      {advancedCount > 0 && !showExtra ? " · " + advancedCount + " extra filters active" : ""}
    </div>
    <div className="soc-chat-messages" ref={scroll} tabIndex={0} role="region" aria-label="Message history">
      {filtered.length > visibleMessages.length && <button type="button" className="soc-chat-load-older"
        onClick={loadOlder}>
        Show {formatNumber(Math.min(250, filtered.length - visibleMessages.length))} older messages
        <span>{formatNumber(filtered.length - visibleMessages.length)} more in this conversation</span>
      </button>}
      {visibleMessages.length === 0 && <EmptyState icon={MessageCircle}
        title={current.messages.length ? "No messages match these filters" : "No readable messages"}>
        {current.messages.length
          ? "Try another keyword, date or attachment filter."
          : "This conversation was exported without messages that Offline can display yet."}
      </EmptyState>}
      <MessageDays messages={visibleMessages} sourceZip={sourceZip}/>
    </div>
    <div className="soc-readonly-compose"><LockKeyhole size={16} aria-hidden="true"/> Archived conversation — read only.</div>
  </section>;
}
