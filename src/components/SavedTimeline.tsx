import {useEffect, useMemo, useRef, useState} from "react";
import {ArrowDownUp, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Image as ImageIcon} from "lucide-react";
import {formatNumber} from "../archive";
import {HistoryStore} from "../history-store";
import type {HistoryWorkspace} from "../history-run";
import {orderTimeline, readTimelinePage, scanTimeline, TIMELINE_PAGE_SIZE,
  type TimelineBookmark, type TimelineIndex, type TimelinePost} from "../saved-timeline";
import TimelinePosts from "./TimelinePosts";

interface Display {
  query: string;
  sourceZip: string | null;
  initialPost?: TimelineBookmark;
  onHistory: (position?: TimelineBookmark) => void;
}
type Scan = {store: HistoryStore; index: TimelineIndex | null};

function ScanError({retry}: {retry: () => void}) {
  return <div role="alert" className="soc-timeline-note">
    <p>Could not read this saved timeline. Refresh it or lock and reopen the profile if the workspace changed.</p>
    <button type="button" className="soc-timeline-link" onClick={retry}>Refresh timeline</button>
  </div>;
}

export default function SavedTimeline({owner, snapshot, workspaceKey, sourceSha256, query, sourceZip, initialPost, onHistory}:
  HistoryWorkspace & Display & {sourceSha256?: string}) {
  const [retry, setRetry] = useState(0);
  const [year, setYear] = useState(initialPost?.year ?? "all");
  const [oldest, setOldest] = useState(initialPost?.oldest ?? false);
  const [mediaOnly, setMediaOnly] = useState(initialPost?.mediaOnly ?? false);
  const [restore, setRestore] = useState(initialPost);
  const needle = query.trim().toLocaleLowerCase();
  // Do not render a previous query or owner's results while the next effect starts.
  const task = useMemo(() => ({owner, snapshot, workspaceKey, sourceSha256, needle, retry}),
    [owner, snapshot, workspaceKey, sourceSha256, needle, retry]);
  const [result, setResult] = useState<{task: typeof task; scan?: Scan; error?: boolean; progress?: string}>();
  const active = result?.task === task ? result : undefined;
  const refresh = () => setRetry(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const timer = setTimeout(async () => {
      try {
        const store = await HistoryStore.open(task.owner, task.snapshot, task.workspaceKey, signal);
        const index = await scanTimeline(store, task.sourceSha256, task.needle, signal, (done, pages) => {
          if (done % 16 === 0 && !signal.aborted) setResult({task, progress: formatNumber(done) + " of " + formatNumber(pages) + " batches"});
        });
        if (!signal.aborted) setResult({task, scan: {store, index}});
      } catch {
        if (!signal.aborted) setResult({task, error:true});
      }
    }, task.needle ? 250 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [task]);

  // Page selection consumes the bookmark once. Later searches start on page one.
  useEffect(() => { if (active?.scan) setRestore(undefined); }, [active?.scan]);

  if (active?.error) return <ScanError retry={refresh}/>;
  if (!active?.scan) return <p role="status" className="soc-timeline-note">
    Reading saved posts… {active?.progress}</p>;
  const {store, index} = active.scan;
  if (!index?.total) return <div className="soc-timeline-note">
    <p role="status">{index ? "No posts were found in the saved batches." : "No history has been imported for this profile yet."}</p>
    <button type="button" className="soc-timeline-link" onClick={()=>onHistory()}>Open saved history</button>
  </div>;

  return <div className="soc-saved-timeline">
    <div className="soc-timeline-info">
      <span>{formatNumber(index.total)} {index.total === 1 ? "saved post" : "saved posts"}
        {index.complete ? "" : " · Partial import"}</span>
      <button type="button" className="soc-timeline-link" onClick={()=>onHistory()}>
        {index.complete ? "View import details" : "Continue in Saved history"}</button>
    </div>
    <div className="soc-feed-filters">
      <label className="soc-select-wrap"><CalendarDays size={16} aria-hidden="true"/>
        <select aria-label="Filter saved posts by year" value={year} onChange={event=>setYear(event.target.value)}>
          <option value="all">All years</option>
          {index.years.map(value=><option key={value} value={value}>{value === "unknown" ? "Undated" : value}</option>)}
        </select><ChevronDown size={14} aria-hidden="true"/>
      </label>
      <label className="soc-select-wrap"><ArrowDownUp size={16} aria-hidden="true"/>
        <select aria-label="Sort saved posts" value={oldest ? "oldest" : "newest"}
          onChange={event=>setOldest(event.target.value === "oldest")}>
          <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
        </select><ChevronDown size={14} aria-hidden="true"/>
      </label>
      <label className={"soc-chip" + (mediaOnly ? " selected" : "")}>
        <input type="checkbox" checked={mediaOnly} onChange={event=>setMediaOnly(event.target.checked)}/>
        <ImageIcon size={16} aria-hidden="true"/>Posts with media
      </label>
    </div>
    <TimelinePages key={JSON.stringify([year,mediaOnly,oldest])} store={store} index={index} year={year}
      mediaOnly={mediaOnly} oldest={oldest} initialPost={restore} query={query} sourceZip={sourceZip} onHistory={onHistory} retry={refresh}/>
  </div>;
}

function TimelinePages({store, index, year, mediaOnly, oldest, query, sourceZip, initialPost, onHistory, retry}: Display & {
  store: HistoryStore; index: TimelineIndex; year: string; mediaOnly: boolean; oldest: boolean; retry: () => void;
}) {
  const ordered = useMemo(()=>orderTimeline(index,year,mediaOnly,oldest),[index,year,mediaOnly,oldest]);
  const [start] = useState(() => initialPost && initialPost.query === query
    ? ordered.findIndex(row => row.batch === initialPost.batch && row.row === initialPost.row) : -1);
  const [page,setPage] = useState(Math.max(0,Math.floor(start / TIMELINE_PAGE_SIZE)));
  const [draft,setDraft] = useState(String(page+1));
  const restoreSource = useRef(start >= 0);
  const sourceButton = useRef<HTMLButtonElement>(null);
  const [result,setResult] = useState<{page: number; posts?: TimelinePost[]; error?: boolean}>();
  const top = useRef<HTMLElement>(null);
  const current = result?.page === page ? result : undefined;
  const count = Math.ceil(ordered.length / TIMELINE_PAGE_SIZE);
  const first = page * TIMELINE_PAGE_SIZE;

  useEffect(()=>{
    if (!ordered.length) return;
    const controller = new AbortController();
    const {signal} = controller;
    readTimelinePage(store,index.checkpoint,ordered,page,signal).then(posts=>{
      if (!signal.aborted) setResult({page,posts});
    }).catch(()=>{
      if (!signal.aborted) setResult({page,error:true});
    });
    return ()=>controller.abort();
  },[store,index,ordered,page]);

  useEffect(() => {
    if (current?.posts && restoreSource.current) {
      restoreSource.current = false;
      sourceButton.current?.focus({preventScroll:true});
      sourceButton.current?.scrollIntoView({block:"center"});
    }
  },[current]);

  function jump(next: number) {
    restoreSource.current = false;
    if (!Number.isInteger(next) || next < 0 || next >= count) return;
    setPage(next); setDraft(String(next+1));
    top.current?.focus({preventScroll:true});
    top.current?.scrollIntoView({block:"start"});
  }

  if (!ordered.length) return <p role="status" className="soc-timeline-note">No saved posts match. Try another year, clear the search or turn off the media filter.</p>;
  if (current?.error) return <ScanError retry={retry}/>;
  const controls = <>
    <button type="button" disabled={!page} onClick={()=>jump(page-1)}><ChevronLeft size={16} aria-hidden="true"/>Previous</button>
    <button type="button" disabled={page+1>=count} onClick={()=>jump(page+1)}>Next<ChevronRight size={16} aria-hidden="true"/></button>
  </>;
  const rows = current?.posts;
  return <>
    <nav className="soc-timeline-pages" ref={top} tabIndex={-1} aria-label="Saved timeline pages">
      <span role="status">{formatNumber(first+1)}–{formatNumber(Math.min(first+TIMELINE_PAGE_SIZE, ordered.length))} of {formatNumber(ordered.length)}</span>
      {count>1 && <>
        <form onSubmit={event=>{event.preventDefault();jump(Number(draft)-1);}}>
          <label>Page <input type="number" min={1} max={count} step={1} required value={draft}
            onChange={event=>setDraft(event.target.value)}/></label>
          <span>of {formatNumber(count)}</span><button type="submit">Go</button>
        </form>
        {controls}
      </>}
    </nav>
    {rows ? <div key={page} className="soc-feed-list">
      <TimelinePosts posts={rows.map(row=>row.post)} query={query} sourceZip={sourceZip}
        sourceIndex={start-first} sourceRef={sourceButton}
        onSource={i=>onHistory({batch:rows[i]!.batch,row:rows[i]!.row,year,mediaOnly,oldest,query})}/>
      {count>1 && <nav className="soc-timeline-pages" aria-label="Continue saved timeline">{controls}</nav>}
    </div> : <p role="status">Opening posts…</p>}
  </>;
}
