import {useEffect, useMemo, useRef, useState} from "react";
import {CalendarDays, Eye, EyeOff, FileText, LockKeyhole, MessageCircle, Search, ShieldCheck} from "lucide-react";
import {formatNumber} from "../archive";
import {dateLabel} from "../social-model";
import {HISTORY_VISIBLE_RECORDS} from "../history-view";
import type {HistoryWorkspace} from "../history-run";
import type {HistoryStore} from "../history-store";
import type {PreviewSearchKind} from "../preview-search";
import {readSearchPage, revealSearchRecord, scanSearch, searchRows, type SavedSearchIndex,
  type SearchBookmark, type SearchDetail, type SearchRef, type SearchResult} from "../saved-search";
import {timeISOString} from "./Shared";
import {useVisit} from "../recent";
import {useSavedScan} from "./useSavedScan";
import SavedPages from "./SavedPages";
import SearchFilters from "./SearchFilters";

interface Navigation {
  initialSearch?: SearchBookmark;
  onHistory: (target?: SearchBookmark) => void;
}
export interface SearchOptions extends Navigation, HistoryWorkspace {
  saved: boolean;
  onChange: (saved: boolean) => void;
}
interface Filters {
  query: string;
  filter: PreviewSearchKind;
  year: string;
  oldest: boolean;
}
interface Results extends Navigation, Filters {
  rows: SearchRef[];
  index: SavedSearchIndex;
  store: HistoryStore;
  refresh: () => void;
}

function ReadError({refresh}: {refresh: () => void}) {
  return <div role="alert" className="soc-timeline-note">
    <p>Saved results could not be verified. Refresh the search or lock and reopen this profile.</p>
    <button className="soc-timeline-link" type="button" onClick={refresh}>Refresh search</button>
  </div>;
}

export default function SavedSearch(props: SearchOptions & {query:string; sourceSha256?:string}) {
  const {query,initialSearch,onHistory} = props;
  const [filter,setFilter] = useState<PreviewSearchKind>(initialSearch?.filter ?? "all");
  const [year,setYear] = useState(initialSearch?.year ?? "all");
  const [oldest,setOldest] = useState(initialSearch?.oldest ?? false);
  const [restore,setRestore] = useState(initialSearch);
  const {active,refresh} = useSavedScan(props,props.sourceSha256,query,scanSearch);
  useEffect(()=>{ if (active?.scan) setRestore(undefined); },[active?.scan]);
  const scan = active?.scan;
  const index = scan?.index;
  const all = useMemo(()=>index ? searchRows(index,"all",year,oldest) : [],[index,year,oldest]);
  const counts = useMemo(()=>{
    const totals = {all:all.length,post:0,message:0,data:0};
    for (const row of all) totals[row.kind]++;
    return totals;
  },[all]);
  const rows = useMemo(()=>filter==="all" ? all : all.filter(row=>row.kind===filter),[all,filter]);
  return <section className="soc-saved-search" aria-label="Saved library results">
    <div className="soc-timeline-info">
      <span>{index && !index.complete ? "Partial import · Searching committed batches" : "Posts, conversations and account records"}</span>
      <button type="button" className="soc-timeline-link" onClick={()=>onHistory()}>
        {index ? index.complete ? "View import details" : "Continue in Saved history" : "Open saved history"}</button>
    </div>
    {!query.trim() ? <div className="soc-search-intro">
      <Search size={28} aria-hidden="true"/><h2>Search your saved history</h2>
      <p>Press Ctrl K and type a name, phrase or file name. This searches the saved batches in this profile. Account details stay hidden until you reveal a result.</p>
    </div> : active?.error ? <ReadError refresh={refresh}/> :
      !scan ? <p role="status" className="soc-timeline-note">Searching saved batches… {active?.progress}</p> :
      !index ? <p role="status" className="soc-timeline-note">No history has been imported for this profile yet. Open saved history to start an import.</p> : <>
        <SearchFilters counts={counts} filter={filter} year={year} years={index.years} onFilter={setFilter} onYear={setYear}>
          <label className="soc-search-year">Order
            <select value={oldest?"oldest":"newest"} onChange={e=>setOldest(e.target.value==="oldest")}>
              <option value="newest">Newest first</option><option value="oldest">Oldest first</option>
            </select>
          </label>
        </SearchFilters>
        <SearchPages key={JSON.stringify([query,filter,year,oldest,index.checkpoint])}
          store={scan.store} index={index} rows={rows} query={query} filter={filter} year={year} oldest={oldest}
          initialSearch={restore} onHistory={onHistory} refresh={refresh}/>
      </>}
  </section>;
}

function SearchPages(props: Results) {
  const {index,rows,initialSearch,query,store,refresh} = props;
  const [start] = useState(()=>initialSearch && initialSearch.query===query
    ? rows.findIndex(ref=>ref.batch===initialSearch.batch && ref.row===initialSearch.row) : -1);
  const [page,setPage] = useState(Math.max(0,Math.floor(start/HISTORY_VISIBLE_RECORDS)));
  const [result,setResult] = useState<{page:number; hits?: SearchResult[]; error?:boolean}>();
  const top = useRef<HTMLElement>(null);
  const source = useRef<HTMLButtonElement>(null);
  const restore = useRef(start >= 0);
  const current = result?.page===page ? result : undefined;
  useEffect(()=>{
    if (!rows.length) return;
    const controller = new AbortController();
    const {signal} = controller;
    readSearchPage(store,index.checkpoint,rows,page,query,signal).then(hits=>{
      if (!signal.aborted) setResult({page,hits});
    }).catch(()=>{
      if (!signal.aborted) setResult({page,error:true});
    });
    return ()=>controller.abort();
  },[store,index,rows,page,query]);
  useEffect(()=>{
    if (current?.hits && restore.current) {
      restore.current = false;
      source.current?.focus({preventScroll:true});
      source.current?.scrollIntoView({block:"center"});
    }
  },[current]);
  function jump(next: number) {
    restore.current = false;
    setPage(next);
    top.current?.focus({preventScroll:true});
    top.current?.scrollIntoView({block:"start"});
  }
  const row = current?.hits && rows[page*HISTORY_VISIBLE_RECORDS];
  useVisit(row ? {view:"search", query, filter:props.filter, year:props.year,
    saved:{batch:row.batch, row:row.row, query, filter:props.filter, year:props.year, oldest:props.oldest}} : undefined);
  if (current?.error) return <ReadError refresh={refresh}/>;
  if (!rows.length) return <div role="status" className="soc-search-intro">
    <Search size={25} aria-hidden="true"/><h2>No matches in saved history</h2>
    <p>Try a shorter phrase, another category or All years. Only committed records are searchable.</p>
  </div>;
  return <>
    <div className="soc-search-summary" role="status">
      <strong>{formatNumber(rows.length)} {rows.length===1 ? "match" : "matches"}</strong>
      <span>in this profile’s saved history</span>
    </div>
    <SavedPages label="Saved search pages" page={page} length={rows.length} top={top} onPage={jump}/>
    {current?.hits ? <ResultList key={page} offset={page*HISTORY_VISIBLE_RECORDS} {...props} hits={current.hits} focus={rows[start]} source={source}/> :
      <p role="status" className="soc-timeline-note">Opening results…</p>}
    <SavedPages label="Continue saved search" page={page} length={rows.length} compact onPage={jump}/>
  </>;
}

const labels = {post:"Post", message:"Message", data:"Account data"};
const icons = {post:CalendarDays, message:MessageCircle, data:ShieldCheck};

function highlight(value: string, query: string) {
  const folded = value.toLocaleLowerCase();
  const needle = query.trim().toLocaleLowerCase();
  const start = folded.indexOf(needle);
  if (start < 0 || folded.length !== value.length || !needle) return value;
  const end = start + needle.length;
  return <>{value.slice(0,start)}<mark>{value.slice(start,end)}</mark>{value.slice(end)}</>;
}

function ResultList({hits,offset,focus,source,index,store,query,filter,year,oldest,onHistory,refresh}: Results & {
  hits: SearchResult[]; offset:number; focus?: SearchRef; source: React.Ref<HTMLButtonElement>;
}) {
  const [selected,setSelected] = useState<SearchRef>();
  const [revealed,setRevealed] = useState<{ref:SearchRef; detail:SearchDetail}>();
  const [failed,setFailed] = useState(false);

  // Only one account record may be open. A new page, query, filter or profile
  // unmounts the disclosure. Never restore a reveal after a source round trip.
  useEffect(()=>{
    if (!selected) return;
    const controller = new AbortController();
    const {signal} = controller;
    const hide = () => {
      controller.abort();
      setSelected(undefined);
      setRevealed(undefined);
    };
    let timer: ReturnType<typeof setTimeout>;
    const fail = () => {
      if (!signal.aborted) { hide(); setFailed(true); }
    };
    const verify = async () => {
      try {
        const head = await store.checkpoint();
        if (signal.aborted) return;
        if (head?.checkpoint.runId !== index.checkpoint.runId ||
            head.checkpoint.revision !== index.checkpoint.revision) return fail();
        timer = setTimeout(verify,2000);
      } catch { fail(); }
    };
    document.addEventListener("visibilitychange",hide);
    revealSearchRecord(store,index.checkpoint,selected,query,signal).then(detail=>{
      if (!signal.aborted) {
        setRevealed({ref:selected,detail});
        timer = setTimeout(verify,2000);
      }
    }).catch(fail);
    return ()=>{controller.abort();clearTimeout(timer);document.removeEventListener("visibilitychange",hide);};
  },[selected,index,store,query]);

  if (failed) return <ReadError refresh={refresh}/>;
  return <div className="soc-search-results">{hits.map(({ref,detail},i)=>{
    const open = selected===ref;
    const display = detail ?? (open && revealed?.ref===ref ? revealed.detail : null);
    const Icon = icons[ref.kind];
    return <article className={"soc-search-hit"+(display ? "" : " is-concealed")} key={ref.batch+"/"+ref.row}
      aria-label={"Result "+formatNumber(offset+i+1)}>
      <div className="soc-search-hit-top">
        <span className="soc-search-type"><Icon size={15} aria-hidden="true"/>{ref.summary ? "Conversation" : labels[ref.kind]}
          {ref.kind==="data" && " · Result "+formatNumber(offset+i+1)}</span>
        {display && (ref.timestamp===null ? <span>Undated</span> :
          <time dateTime={timeISOString(ref.timestamp)}>{dateLabel(ref.timestamp)}</time>)}
      </div>
      {display ? <>
        <h2>{highlight(display.title,query)}</h2>
        <p>{highlight(display.excerpt,query)}</p>
      </> : <p className="soc-concealed"><LockKeyhole size={16} aria-hidden="true"/>
        {open ? "Opening account record…" : "Account details hidden"}</p>}
      <footer className="soc-search-source">
        {display?.source && <><FileText size={14} aria-hidden="true"/><span title={display.source}>{display.source}</span></>}
        {ref.kind==="data" && <button type="button" className="soc-timeline-link" aria-expanded={!!display}
          onClick={()=>{setRevealed(undefined);setSelected(open ? undefined : ref);}}>
          {open ? <EyeOff size={15} aria-hidden="true"/> : <Eye size={15} aria-hidden="true"/>}
          {open ? "Hide details" : "Reveal details"}</button>}
        <button type="button" className="soc-timeline-link" ref={focus===ref ? source : undefined}
          onClick={()=>onHistory({batch:ref.batch,row:ref.row,query,filter,year,oldest})}>View source</button>
      </footer>
    </article>;
  })}</div>;
}
