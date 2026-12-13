import { useContext, useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronDown, Image as ImageIcon, LockKeyhole, Sparkles } from "lucide-react";
import { RecentContext, useVisit } from "../recent";
import { formatNumber } from "../archive";
import { availableYears, filterPosts, type ImportedArchive } from "../social-model";
import { EmptyState } from "./Shared";
import TimelinePosts from "./TimelinePosts";
import SavedTimeline from "./SavedTimeline";
import type {HistoryWorkspace} from "../history-run";
import type {TimelineBookmark} from "../saved-timeline";

export default function Feed({archive, query, sourceZip, workspace, saved, onChange, initialPost, onHistory}: {
  archive: ImportedArchive; query: string; sourceZip: string | null; workspace?: HistoryWorkspace;
  saved: boolean; onChange: (saved: boolean) => void; initialPost?: TimelineBookmark; onHistory: (post?: TimelineBookmark) => void;
}) {
  const {initial} = useContext(RecentContext);
  const start = initial?.view === "feed" ? initial : undefined;
  const [year, setYear] = useState(start?.year ?? "all");
  const [mediaOnly, setMediaOnly] = useState(start?.mediaOnly ?? false);
  const [selection,setSelection] = useState(start?.previewIndex);
  const selected = !query && !saved && selection !== undefined ? archive.social.posts[selection] : undefined;
  useEffect(()=>{ if (query || saved) setSelection(undefined); },[query,saved]);
  const [visibleCount, setVisibleCount] = useState(80);
  const years = useMemo(() => availableYears(archive.social.posts), [archive]);
  const posts = useMemo(
    () => saved ? [] : filterPosts(archive.social.posts, query, year, mediaOnly),
    [archive, query, year, mediaOnly, saved],
  );
  useVisit(posts.length ? {view:"feed", year, mediaOnly, query, previewIndex:selected ? selection : undefined} : undefined);
  const visiblePosts = posts.slice(0, visibleCount);
  return <div className="soc-content soc-feed-layout">
    <section className="soc-feed-main" aria-labelledby="feed-title">
      <div className="soc-page-heading"><h1 id="feed-title">Your timeline<span>.</span></h1>
        {workspace ? <div className="soc-timeline-source" role="group" aria-label="Timeline source">
          <button type="button" aria-pressed={!saved} onClick={()=>onChange(false)}>Preview</button>
          <button type="button" aria-pressed={saved} onClick={()=>onChange(true)}>Saved posts</button>
        </div> : <p>Revisit posts and moments included in your download, newest first.</p>}</div>
      {saved && workspace ? <SavedTimeline key={workspace.snapshot.revision} {...workspace}
        initialPost={initialPost} sourceSha256={archive.sourceSha256} query={query} sourceZip={sourceZip} onHistory={onHistory}/> : selected ? <>
        <button type="button" className="soc-timeline-link" onClick={()=>setSelection(undefined)}>Show all posts</button>
        <TimelinePosts posts={[selected]} sourceZip={sourceZip}/>
      </> : <>
      <div className="soc-feed-filters">
        <label className="soc-select-wrap"><CalendarDays size={15} aria-hidden="true"/>
          <span className="sr-only">Filter by year</span>
          <select value={year} onChange={(event) => setYear(event.target.value)}>
            <option value="all">All years</option>
            {years.map((value) => <option key={value} value={value}>{value === "unknown" ? "Unknown date" : value}</option>)}
          </select><ChevronDown size={14} aria-hidden="true"/>
        </label>
        <label className={"soc-chip " + (mediaOnly ? "selected" : "")}>
          <input type="checkbox" checked={mediaOnly} onChange={(e) => setMediaOnly(e.target.checked)}/>
          <ImageIcon size={15} aria-hidden="true"/> Posts with media
        </label>
        <span className="soc-result-count">{formatNumber(posts.length)} posts</span>
      </div>
      {posts.length === 0 ? <EmptyState icon={CalendarDays} title={archive.social.posts.length ? "No posts match those filters" : "Your timeline is ready"}>
        {archive.social.posts.length
          ? "Try another year, clear the search, or show posts without attachments."
          : "We couldn't find supported Facebook post records in this ZIP. Export posts as HTML or JSON, with your complete date range, to build your timeline."}
      </EmptyState> : <div className="soc-feed-list"><TimelinePosts posts={visiblePosts} sourceZip={sourceZip}/>{visiblePosts.length < posts.length && <button type="button" className="soc-show-more"
        onClick={() => setVisibleCount((current) => current + 80)}>
        Show more posts ({formatNumber(posts.length - visiblePosts.length)} remaining)
      </button>}</div>}</>}
    </section>
    <aside className="soc-feed-rail" aria-label="Archive summary">
      {saved ? <div className="soc-side-panel">
        <h2>Saved history</h2>
        <p>Posts from every saved batch appear here. Undated posts follow dated ones. Messages and account data stay separate.</p>
        <button type="button" className="soc-timeline-link" onClick={()=>onHistory()}>Browse saved batches</button>
      </div> : <div className="soc-side-panel">
        <span className="soc-panel-icon"><Sparkles size={21} aria-hidden="true"/></span>
        <h2>A timeline worth keeping.</h2>
        <p>Each post is arranged by its export timestamp. Everything stays on your own computer.</p>
        <div className="soc-stat-list">
          <div><span>Posts</span><strong>{formatNumber(archive.social.posts.length)}</strong></div>
          <div><span>Messages</span><strong>{formatNumber(archive.social.conversations.reduce((n, c) => n + c.messages.length, 0))}</strong></div>
          <div><span>Years found</span><strong>{formatNumber(years.filter((x) => x !== "unknown").length)}</strong></div>
        </div>
      </div>}
      <div className="soc-note-panel"><LockKeyhole size={18} aria-hidden="true"/>
        <div><strong>Private by design</strong><p>No Facebook login, file modification, or cloud upload.</p></div>
      </div>
    </aside>
  </div>;
}
