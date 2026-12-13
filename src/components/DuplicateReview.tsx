import {useEffect, useMemo, useRef, useState} from "react";
import {ArrowLeft, ChevronRight, FileText, MessageSquare, Undo2} from "lucide-react";
import {formatNumber as number} from "../archive";
import {readComparisons, scanDuplicates, type Comparison, type DuplicateGroup,
  type Occurrence, type ReviewIndex} from "../duplicate-review";
import {metrics, metricNames} from "../engagement";
import type {HistoryWorkspace} from "../history-run";
import {HISTORY_VISIBLE_RECORDS as size} from "../history-view";
import type {SavedReader} from "../saved-pages";
import {dateLabel} from "../social-model";
import {useSavedScan} from "./useSavedScan";

export default function DuplicateReview({workspace,source,onClose}: {
  workspace:HistoryWorkspace; source?:string; onClose:()=>void;
}) {
  const {active,refresh} = useSavedScan(workspace,source,"",scanDuplicates);
  const scan = active?.scan;
  const loading = !scan && !active?.error;
  return <section className="soc-content soc-history-page duplicates" aria-labelledby="review-title">
    <header className="soc-page-heading">
      <button type="button" className="review-exit" onClick={onClose} autoFocus>
        <ArrowLeft size={16} aria-hidden="true"/>{loading ? "Cancel review" : "Back to saved history"}
      </button>
      <h1 id="review-title">Possible duplicates<span>.</span></h1>
      <p>Compare posts and messages saved in different files. All originals and dashboard totals stay unchanged.</p>
    </header>
    {loading ? <div role="status">Checking saved history… {active?.progress}
      <progress aria-label="Checking for possible duplicates"/></div> :
      scan?.index ? <Results store={scan.store} index={scan.index} refresh={refresh}/> :
      <Retry refresh={refresh}/>}
  </section>;
}

function Retry({refresh}: {refresh:()=>void}) {
  return <div role="alert"><p>Couldn’t verify this review. Saved history may have changed.</p>
    <button type="button" onClick={refresh}>Scan again</button></div>;
}

interface View {
  page:number;
  selected?:DuplicateGroup;
  source?:Occurrence;
  focus?:string;
}

function Results({store,index,refresh}: {store:SavedReader; index:ReviewIndex; refresh:()=>void}) {
  const [dismissed, setDismissed] = useState<DuplicateGroup[]>([]);
  const [view, setView] = useState<View>({page:0});
  const {selected, source, page} = view;
  const groups = useMemo(() => {
    const hidden = new Set(dismissed);
    return index.groups.filter(group => !hidden.has(group));
  }, [index,dismissed]);
  const rows = useMemo(() => source ? [source] : selected ? selected.rows : groups.map(g=>g.rows[0]!),
    [groups,selected,source]);
  const [result,setResult] = useState<{view:View; items?:Comparison[]}>();
  const items = result?.view === view ? result.items : undefined;
  const region = useRef<HTMLDivElement>(null);
  const offset = page * size;
  const pages = Math.ceil(rows.length / size);

  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    void readComparisons(store,index,rows,source ? 0 : page,signal).then(items => {
      if (!signal.aborted) setResult({view,items});
    }).catch(() => { if (!signal.aborted) setResult({view}); });
    return () => controller.abort();
  }, [store,index,rows,source,page,view]);

  useEffect(() => {
    if (!items || !region.current) return;
    const target = view.focus && document.getElementById(view.focus);
    const element = target || region.current.querySelector("h2");
    element?.focus({preventScroll:true});
    element?.scrollIntoView({block:"nearest"});
  }, [items,view]);

  function backToList(group:DuplicateGroup) {
    setView({page:Math.floor(groups.indexOf(group)/size), focus:group.rows[0]!.id});
  }
  function keep(group:DuplicateGroup) {
    setDismissed([...dismissed,group]);
    setView({page:Math.max(0,Math.floor(Math.min(groups.indexOf(group),groups.length-2)/size)),focus:"review-undo"});
  }
  function undo() {
    const group = dismissed[dismissed.length-1]!;
    const restored = dismissed.slice(0,-1);
    const hidden = new Set(restored);
    const at = index.groups.filter(g=>!hidden.has(g)).indexOf(group);
    setDismissed(restored);
    setView({page:Math.floor(at/size),focus:group.rows[0]!.id});
  }

  if (result?.view === view && !items) return <Retry refresh={refresh}/>;
  if (!items) return <p role="status">Opening verified records…</p>;
  const first = items[0];
  return <div ref={region}>
    {!index.complete && <p className="review-note">Partial import · Only saved batches are included. Resume the import to check more records.</p>}
    {index.limited ? <div role="alert"><h2 tabIndex={-1}>Review incomplete</h2>
      <p>Offline reached the review memory limit after checking {number(index.batches)} batches. No suggestions are shown.</p></div> :
      selected && first ? <>
        <div className="review-bar">
          <button type="button" onClick={() => source ? setView({selected,page,focus:source.id}) : backToList(selected)}>
            <ArrowLeft size={16} aria-hidden="true"/>{source ? "Back to comparison" : "All matches"}
          </button>
          {!source && <button type="button" onClick={()=>keep(selected)}>Keep separate</button>}
        </div>
        <h2 tabIndex={-1}>{source ? "Saved source" : first.kind === "message" ? "Matching messages" : "Matching posts"}</h2>
        {!source && <p>Same {first.kind === "message" ? "sender, conversation folder" : "author"}, text and time to the second.
          {" "}HTML dates may be approximate. Repeats can be intentional.</p>}
        <article className="review-content" data-review-source={source ? true : undefined}>
          <strong dir="auto">{first.person}</strong> · {dateLabel(first.timestamp,"full")}
          <p className="soc-history-body" dir="auto">{first.text}</p>
        </article>
        {source ? <h3>Batch {number(source.batch+1)} · Row {number(source.row+1)}</h3> : <>
          <h3>{number(selected.rows.length)} occurrences</h3>
          {selected.differentCounts && <p className="review-note">Engagement counts differ or are missing on some posts.</p>}
        </>}
        <ol className="review-list" start={source ? 1 : offset+1}>
          {items.map((item,i) => {
            const ref = source ?? rows[offset+i]!;
            return <li key={ref.id} className="review-file">
              <div><strong dir="auto">{item.path}</strong>
                <small>{item.format} · ZIP entry {number(item.entry+1)} · Record {number(item.ordinal+1)}</small>
                {item.kind === "post" && <Counts item={item}/>}
              </div>
              {!source && <button type="button" id={ref.id} onClick={()=>setView({selected,source:ref,page})}
                aria-label={"View source for occurrence "+(offset+i+1)}>View source</button>}
            </li>;
          })}
        </ol>
        {!source && <p>Keep separate dismisses this match until you leave the review. You can undo it.</p>}
      </> : <>
        <h2 tabIndex={-1}>{number(groups.length)} {groups.length === 1 ? "possible match" : "possible matches"}</h2>
        <p>{number(index.eligible)} of {number(index.total)} records compared. Account data, attachments and records without a reliable date, name, text or source are excluded.</p>
        {dismissed.length > 0 && <div className="review-bar review-note">
          <span role="status">{number(dismissed.length)} kept separate for this review</span>
          <button type="button" id="review-undo" onClick={undo}><Undo2 size={16} aria-hidden="true"/>Undo</button>
        </div>}
        {!groups.length && <p role="status">{dismissed.length ? "All suggestions dismissed." : "No matches found in the records checked."}</p>}
        <ol className="review-list">
          {items.map((item,i) => {
            const group = groups[offset+i]!;
            const Icon = item.kind === "post" ? FileText : MessageSquare;
            return <li key={group.rows[0]!.id}>
              <button type="button" className="review-row" id={group.rows[0]!.id} onClick={()=>setView({selected:group,page:0})}>
                <Icon size={20} aria-hidden="true"/>
                <span><strong dir="auto">{item.person}</strong>
                  <small>{item.kind === "post" ? "Post" : "Message"} · {dateLabel(item.timestamp,"full")}</small>
                  <span dir="auto" className="review-excerpt">{item.text.slice(0,160)}</span>
                </span>
                <span>{number(group.rows.length)} occurrences</span><ChevronRight size={18} aria-hidden="true"/>
              </button>
            </li>;
          })}
        </ol>
      </>}
    {pages > 1 && <nav className="soc-history-windows" aria-label={selected ? "Occurrence pages" : "Match pages"}>
      <button type="button" disabled={!page} onClick={()=>setView({selected,page:page-1})}>Previous</button>
      <span>Page {number(page+1)} of {number(pages)}</span>
      <button type="button" disabled={page+1 >= pages} onClick={()=>setView({selected,page:page+1})}>Next</button>
    </nav>}
  </div>;
}

function Counts({item}: {item:Comparison}) {
  if (!item.engagement) return <small>No engagement counts reported</small>;
  return <ul className="soc-post-counts" aria-label="Post engagement">
    {metrics.map(metric => {
      const count = item.engagement?.[metric];
      return count === undefined ? null : <li key={metric}>{metricNames[metric]} <strong>{number(count)}</strong></li>;
    })}
  </ul>;
}
