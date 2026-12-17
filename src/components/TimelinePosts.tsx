import {useState, type Ref} from "react";
import {FileText, Image as ImageIcon} from "lucide-react";
import {fileName, formatNumber} from "../archive";
import {dateLabel, type FeedPost} from "../social-model";
import {metricNames, metrics} from "../engagement";
import {Avatar, timeISOString} from "./Shared";
import {FavoritePost} from "./Favorites";
import {MediaStrip} from "./ArchivePhoto";

function monthLabel(timestamp: number | null): string {
  if (timestamp === null) return "Undated memories";
  const date = new Date(timestamp * 1000);
  if (!Number.isFinite(date.valueOf())) return "Undated memories";
  return new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(date);
}

function PostText({text, query}: {text: string; query?: string}) {
  const [expanded, setExpanded] = useState(false);
  if (query === undefined || text.length <= 700) return <p className="soc-post-text">{text}</p>;
  const match = text.toLocaleLowerCase().indexOf(query.trim().toLocaleLowerCase());
  let start = Math.max(0, match - 160);
  let end = Math.min(text.length, start + Math.max(700, query.length + 320));
  // Do not break a surrogate pair at either end of the excerpt.
  if (start && /[\uDC00-\uDFFF]/.test(text.charAt(start))) start--;
  if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end++;
  const excerpt = (start ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
  return <>
    <p className="soc-post-text">{expanded ? text : excerpt}</p>
    <button type="button" className="soc-timeline-link" aria-expanded={expanded}
      onClick={()=>setExpanded(!expanded)}>{expanded ? "Show less" : "Show full post"}</button>
  </>;
}

export default function TimelinePosts({posts, positions, sourceZip, query, onSource, sourceIndex, sourceRef}: {
  positions?: string[]; sourceIndex?: number; sourceRef?: Ref<HTMLButtonElement>;
  posts: FeedPost[]; sourceZip: string | null; query?: string; onSource?: (index: number) => void;
}) {
  let previousMonth = "";
  return <>{posts.map((post, index) => {
    const month = monthLabel(post.timestamp);
    const showMonth = previousMonth !== month;
    previousMonth = month;
    return <div key={index + "/" + post.id}>
      {showMonth && <div className="soc-month-divider"><span>{month}</span><div/></div>}
      <article className="soc-post">
        <div className="soc-post-heading">
          <Avatar name={post.author || "Archived post"}/>
          <div className="soc-post-author"><strong>{post.author || "Archived post"}</strong>
            <time dateTime={timeISOString(post.timestamp)}>{dateLabel(post.timestamp, "full")}</time></div>
          {(!onSource || post.author) && <span className="soc-post-origin">Archived post</span>}
        </div>
        {post.text && <PostText text={post.text} query={query}/>}
        {post.mediaPaths?.length ? <MediaStrip sourceToken={sourceZip} paths={post.mediaPaths} count={post.mediaCount}/> : null}
        {post.mediaCount > 0 && !post.mediaPaths?.length && <div className="soc-media-placeholder">
          <ImageIcon size={27} aria-hidden="true"/>
          <div><strong>{formatNumber(post.mediaCount)} media reference{post.mediaCount === 1 ? "" : "s"}</strong>
            <span>No supported local image reference was found for this post.</span></div>
        </div>}
        {post.engagement && <ul className="soc-post-counts" aria-label="Engagement reported for this post">
          {metrics.map(key=>{
            const count = post.engagement?.[key];
            return count === undefined ? null : <li key={key}>{metricNames[key]} <strong>{formatNumber(count)}</strong></li>;
          })}
        </ul>}
        <footer className="soc-post-meta"><FileText size={14} aria-hidden="true"/>
          <span title={post.sourcePath}>{post.sourcePath ? fileName(post.sourcePath) : "Source unavailable"}</span>
          <FavoritePost post={post} position={positions?.[index]}/>
          {onSource ? <button type="button" className="soc-timeline-link" ref={index === sourceIndex ? sourceRef : undefined} onClick={()=>onSource(index)}>
            View source</button> : <span>Original ZIP unchanged</span>}</footer>
      </article>
    </div>;
  })}</>;
}
