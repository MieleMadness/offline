import { useMemo, useRef, useState } from "react";
import { ArrowRight, CalendarDays, ChevronRight, Files, History, Images, MessageCircle, MessagesSquare, Search, ShieldCheck, Shuffle } from "lucide-react";
import { formatNumber as number, formatSize, type ArchiveReport } from "../archive";
import { photoEntries } from "../archive-images";
import { previewStats, savedStats, type ProfileStats, type Counts } from "../dashboard";
import type { HistoryWorkspace } from "../history-run";
import type { FamilyProfile } from "../profiles";
import type { Visit } from "../recent";
import { dateLabel, type ImportedArchive } from "../social-model";
import {Collections} from "./Collections";
import Memories from "./Memories";
import type {PostLocation} from "../engagement";
import EngagementPanel from "./Engagement";
import { ArchivePhoto } from "./ArchivePhoto";
import ImportSummary from "./ImportSummary";
import PhotoViewer from "./PhotoViewer";
import { Avatar } from "./Shared";
import { useSavedScan } from "./useSavedScan";
import "./dashboard.css";

type Open = (view: Visit["view"] | "data" | "history" | "files", saved: boolean, visit?: Visit) => void;
interface Props {
  archive: ImportedArchive;
  profile: FamilyProfile;
  sourceZip: string | null;
  workspace?: HistoryWorkspace;
  saved: boolean;
  onChange: (saved: boolean) => void;
  onOpen: Open;
  recent: Visit[];
  onClear: () => void;
}

const yearName = (year: string) => year === "unknown" ? "Undated" : year === "all" ? "All years" : year;
function describe(visit: Visit) {
  switch (visit.view) {
    case "messages": return [MessageCircle, visit.title || "Conversation", "Messages"] as const;
    case "feed": return [CalendarDays, visit.previewIndex !== undefined ? "Selected post" : visit.mediaOnly ? "Posts with media" : "My timeline", yearName(visit.year)] as const;
    case "photos": return [Images, visit.mode==="albums" ? "Albums" : visit.mode==="videos" ? "Videos" : "Photos", "Page " + number(visit.page + 1)] as const;
    case "search": return [Search, "Last search", yearName(visit.year)] as const;
  }
}

function Recent({recent, onClear, onOpen}: Pick<Props,"recent" | "onClear" | "onOpen">) {
  if (!recent.length) return null;
  return <section aria-label="Recent activity" className="dash-recent">
    <div className="dash-line">
      <h2><History aria-hidden="true" size={19}/>Pick up where you left off</h2>
      <button className="dash-link" type="button" onClick={onClear}>Clear recent</button>
    </div>
    <div className="dash-links">
      {recent.map((visit,i) => {
        const [Icon, title, detail] = describe(visit);
        const saved = "saved" in visit && !!visit.saved;
        return <button key={i} type="button" onClick={()=>onOpen(visit.view,saved,visit)}>
          <Icon size={20} aria-hidden="true"/><span><strong>{title}</strong>
            <small>{saved ? "Saved · " : ""}{detail}{visit.query && visit.view !== "search" && " · Filtered"}</small></span>
          <ChevronRight size={16} aria-hidden="true"/>
        </button>;
      })}
    </div>
  </section>;
}

export default function Dashboard(props: Props) {
  const {archive, profile, workspace, saved, onChange, onOpen} = props;
  const preview = useMemo(()=>previewStats(archive.social),[archive.social]);
  return <div className="soc-content dash">
    <header className="dash-line soc-page-heading">
      <div className="dash-name">
        <span aria-hidden="true" style={{background:profile.accent}}>{profile.displayName.slice(0,1).toUpperCase()}</span>
        <div><h1>{profile.displayName}<span>.</span></h1>
          <p>{saved ? "Saved history" : "Archive preview"} · {archive.report.archiveName}</p></div>
      </div>
      {workspace && <div className="soc-timeline-source" role="group" aria-label="Dashboard source">
        <button type="button" aria-pressed={!saved} onClick={()=>onChange(false)}>Preview</button>
        <button type="button" aria-pressed={saved} onClick={()=>onChange(true)}>Saved batches</button>
      </div>}
    </header>
    <Recent {...props}/>
    <Collections source={props.sourceZip} open={onOpen}/>
    {workspace && saved ? <SavedStats workspace={workspace} source={archive.sourceSha256} onOpen={onOpen}/> :
      <Overview stats={preview} saved={false} onOpen={onOpen} approximate={archive.social.htmlFilesRead > 0}/>}
    <PhotoStrip report={archive.report} source={props.sourceZip} onOpen={onOpen}/>
    <button className="dash-files" type="button" onClick={()=>onOpen("files",false)}>
      <Files size={18} aria-hidden="true"/>{number(archive.report.totalFiles)} archive files · {formatSize(archive.report.totalUncompressedBytes)} uncompressed
      <ChevronRight size={17} aria-hidden="true"/>
    </button>
    {!saved && <ImportSummary archive={archive} ownerName={profile.displayName}/>}
  </div>;
}

function SavedStats({workspace, source, onOpen}: {workspace:HistoryWorkspace; source?:string; onOpen:Open}) {
  const {active,refresh} = useSavedScan(workspace,source,"",savedStats);
  if (active?.error) return <div role="alert">Saved statistics could not be verified. <button className="dash-link" type="button" onClick={refresh}>Try again</button></div>;
  if (!active?.scan) return <p role="status">Counting saved records… {active?.progress}</p>;
  const stats = active.scan.index;
  return <>
    <div className="dash-line">
      <span role="status">{!stats ? "No history imported yet." : stats.complete ? "Counts from saved batches" : "Partial import · Saved batches only"}</span>
      <button type="button" className="dash-link" onClick={()=>onOpen("history",true)}>Open saved history <ArrowRight size={16} aria-hidden="true"/></button>
    </div>
    {stats && <Overview stats={stats} saved onOpen={onOpen} approximate/>}
  </>;
}

interface OverviewProps {stats:ProfileStats; saved:boolean; onOpen:Open; approximate:boolean}
function Overview({stats, saved, onOpen, approximate}: OverviewProps) {
  const {total, top, conversations, records, ungrouped} = stats;
  function openPost(location?:PostLocation) {
    if (location === undefined) return onOpen("feed",saved);
    const filters = {year:"all", mediaOnly:false, query:""};
    onOpen("feed",saved,{view:"feed", ...filters, ...(typeof location === "number"
      ? {previewIndex:location} : {saved:{...location,...filters,oldest:false}})});
  }
  const metrics = [
    [CalendarDays, "Posts", total.posts, "feed"],
    [MessageCircle, "Messages", total.messages, "messages"],
    [MessagesSquare, "Conversations", conversations, "messages"],
    [ShieldCheck, "Account records", records, saved ? "history" : "data"],
  ] as const;
  return <>
    <div className="dash-counts">
      {metrics.map(([Icon, label, count, view])=>
        <button type="button" key={label} onClick={()=>onOpen(view,saved)}>
          <span><Icon size={17} aria-hidden="true"/>{label}</span><strong>{number(count)}</strong>
        </button>)}
    </div>
    <Memories calendar={stats.calendar} open={openPost}/>
    <div className="dash-columns">
      <Activity openPost={openPost} stats={stats} saved={saved} onOpen={onOpen} approximate={approximate}/>
      {!!top.length && <section className="dash-chats">
        <h2>Most active chats</h2>
        <p>By message count</p>
        {top.map(thread=>
          <button key={thread.id} type="button" onClick={()=>onOpen("messages",saved,{
            view:"messages", id:thread.id, title:thread.title, query:"",
          })}>
            <Avatar name={thread.title}/><strong title={thread.title}>{thread.title}</strong>
            <span>{number(thread.count)}<span className="sr-only"> messages</span></span>
            <ChevronRight size={16} aria-hidden="true"/>
          </button>)}
      </section>}
    </div>
    <EngagementPanel stats={stats.engagement} posts={total.posts} onPosts={openPost}/>
    {!!ungrouped && <p>{number(ungrouped)} messages without a verified folder count toward messages only.</p>}
  </>;
}

function Activity({stats, saved, onOpen, approximate, openPost}: OverviewProps & {openPost:(location:PostLocation)=>void}) {
  const {years, first, last, undated} = stats;
  const [selection,setSelection] = useState("all");
  const year = years.find(y=>y.year === selection);
  const [metric,setMetric] = useState<keyof Counts | "both">("both");
  const value = (n: Counts) => metric === "both" ? n.posts + n.messages : n[metric];
  const month = new Intl.DateTimeFormat(undefined,{month:"short"});
  const bars = year ? year.months.map((m,i)=>({...m,label:month.format(new Date(2000,i,1))}))
    : years.map(y=>({...y,label:y.year}));
  const yearSelect = useRef<HTMLSelectElement>(null);
  const busiest = years.reduce<{label:string; count:number} | undefined>((best,y) => {
    if (year && y !== year) return best;
    y.months.forEach((m,i)=>{
      const count = value(m);
      if (count && count > (best?.count ?? 0)) best = {label:month.format(new Date(2000,i,1))+" "+y.year,count};
    });
    return best;
  }, undefined);
  const peak = bars.reduce((max,bar)=>Math.max(max,value(bar)),0);
  const missing = value(undated);
  return <section className="dash-activity">
    <div className="dash-line">
      <h2>Activity over time</h2>
      {!!years.length && <select ref={yearSelect} aria-label="Activity year" value={selection} onChange={e=>setSelection(e.target.value)}>
        <option value="all">All years</option>
        {years.map(y=><option key={y.year} value={y.year}>{y.year}</option>)}
      </select>}
    </div>
    {first === null ? <p>No dated posts or messages in this {saved ? "history" : "preview"}.</p> : <>
      <p>{year ? number(year.posts)+" posts · "+number(year.messages)+" messages" :
        dateLabel(first) + (dateLabel(first) === dateLabel(last) ? "" : " – " + dateLabel(last))}</p>
      <div className="dash-legend" role="group" aria-label="Activity series">
        {(["both","posts","messages"] as const).map(key=>
          <button key={key} type="button" aria-pressed={metric === key} onClick={()=>setMetric(key)}>
            {key !== "both" && <i className={"dash-"+key} aria-hidden="true"/>}
            {key === "both" ? "Both" : key === "posts" ? "Posts" : "Messages"}
          </button>)}
      </div>
      <div className={year ? "dash-bars monthly" : "dash-bars"} key={selection} role="group" aria-label={year ? "Monthly counts in "+selection : "Annual counts"}>
        {bars.map((bar,i)=>{
          const label = bar.label + " · " + [
            metric !== "messages" && number(bar.posts)+" posts",
            metric !== "posts" && number(bar.messages)+" messages",
          ].filter(Boolean).join(" · ");
          const content = <>
            <span className="dash-track">
              <b>{number(value(bar))}</b>
              {metric !== "posts" && bar.messages > 0 && <i className="dash-messages" style={{height:(bar.messages/(peak||1)*100)+"%"}}/>}
              {metric !== "messages" && bar.posts > 0 && <i className="dash-posts" style={{height:(bar.posts/(peak||1)*100)+"%"}}/>}
            </span>
            <span>{bar.label}</span>
          </>;
          const memory = year?.highlights[i];
          if (memory && metric !== "messages") return <button key={i} type="button"
            aria-label={"Open first post · "+label} title={"Open first post · "+label}
            onClick={()=>openPost(memory.location)}>{content}</button>;
          return year ? <div key={i} role="img" title={label} aria-label={label}>{content}</div> :
            <button key={i} type="button" aria-label={"Explore " + label} title={label} onClick={()=>{setSelection(bar.label); yearSelect.current?.focus({preventScroll:true});}}>{content}</button>;
        })}
      </div>
    </>}
    {year && year.posts > 0 && metric !== "messages" && <p>
      {year.highlights.filter(Boolean).length} of 12 months have posts. Choose a month with posts to revisit its first one.
    </p>}
    {busiest && <p className="dash-peak">Busiest month <strong>{busiest.label}</strong> · {number(busiest.count)} {metric === "both" ? "posts and messages" : metric}</p>}
    {year && year.posts > 0 && <button type="button" className="dash-link" onClick={()=>onOpen("feed",saved,
      {view:"feed",year:selection,mediaOnly:false,query:""})}>View posts from {selection} <ArrowRight size={16} aria-hidden="true"/></button>}
    {((!year && !!missing) || approximate) && <p className="dash-foot">{!year && !!missing && number(missing)+" undated entries excluded. "}{approximate && "HTML dates may be approximate."}</p>}
  </section>;
}

function PhotoStrip({report,source,onOpen}: {report: ArchiveReport; source:string | null; onOpen:Open}) {
  const photos = useMemo(()=>photoEntries(report),[report]);
  const [start,setStart] = useState(0);
  const [index,setIndex] = useState<number | null>(null);
  if (!photos.length) return null;
  const sample = Array.from({length:Math.min(5,photos.length)},(_,i)=>(start+i)%photos.length);
  return <section className="dash-photos">
    <div className="dash-line">
      <h2>From your photographs</h2>
      {source && photos.length > sample.length && <button type="button" className="dash-link"
        onClick={()=>setStart((start+1+Math.floor(Math.random()*(photos.length-1)))%photos.length)}>
        <Shuffle size={16} aria-hidden="true"/>Shuffle</button>}
      <button type="button" className="dash-link" onClick={()=>onOpen("photos",false)}>
        {number(photos.length)} in preview <ArrowRight size={16} aria-hidden="true"/>
      </button>
    </div>
    {source ? <div className="dash-strip">
      {sample.map(i=><button type="button" key={i} aria-label={"Open preview photo " + number(i+1)} onClick={()=>setIndex(i)}>
        <ArchivePhoto sourceToken={source} member={photos[i]!.path} compact/>
      </button>)}
    </div> : <p>Connect the original ZIP in Photos &amp; videos to see the images.</p>}
    {index !== null && source && <PhotoViewer index={index} total={photos.length} loading={false}
      entry={photos[index]!} sourceToken={source} onNavigate={step=>setIndex(index+step)} onClose={()=>setIndex(null)}/>}
  </section>;
}
