import { ArrowRight, Eye, Heart, MessageSquare, Share2, ThumbsUp } from "lucide-react";
import { formatNumber } from "../archive";
import { metricNames, metrics, type Engagement, type PostLocation } from "../engagement";
import { dateLabel } from "../social-model";

const icons = {views:Eye, likes:ThumbsUp, comments:MessageSquare, shares:Share2, reactions:Heart};

export default function EngagementPanel({stats, posts, onPosts}: {
  stats: Engagement; posts: number; onPosts: (location?:PostLocation) => void;
}) {
  const {audience,activity} = stats;
  const hasCounts = metrics.some(key => audience[key]);
  const actions = [
    ["Likes", activity.like], ["Other reactions", activity.otherReaction],
    ["Comments", activity.comment], ["Unclassified records", activity.unclassified],
  ] as const;
  const hasActivity = actions.some(([,count])=>count);
  if (!posts && !hasActivity) return null;

  return <section className="dash-engagement" aria-label="Social engagement">
    {hasCounts ? <>
      <div className="dash-line">
        <h2>Post engagement</h2>
        <button type="button" className="dash-link" onClick={()=>onPosts()}>
          View timeline <ArrowRight size={16} aria-hidden="true"/>
        </button>
      </div>
      <table aria-label="Engagement reported on imported posts">
        <thead><tr><th scope="col">Metric</th><th scope="col">Total</th>
          <th scope="col">Posts reporting</th><th scope="col">Highest on one post</th></tr></thead>
        <tbody>{metrics.map(key=>{
          const measure = audience[key];
          if (!measure) return null;
          const Icon = icons[key];
          return <tr key={key}>
            <th scope="row"><span><Icon size={16} aria-hidden="true"/>{metricNames[key]}</span></th>
            <td>{measure.total.toLocaleString()}</td>
            <td>{formatNumber(measure.reporting)} of {formatNumber(posts)}</td>
            <td><button type="button" className="dash-best" onClick={()=>onPosts(measure.location)}
              aria-label={"Open post with "+formatNumber(measure.highest)+" "+metricNames[key].toLowerCase()}>
              {formatNumber(measure.highest)}
              {measure.timestamp !== null && <small> {dateLabel(measure.timestamp)}</small>}
            </button></td>
          </tr>;
        })}</tbody>
      </table>
      <p>Totals cover only posts with a reported count. Repeated posts can count twice.
        {audience.likes && audience.reactions && " Reactions may include likes."}</p>
    </> : posts > 0 && <details>
      <summary>Post engagement unavailable</summary>
      <p>These posts have no supported audience counts. Offline reads explicit views, likes, comments, shares and reactions from JSON posts. Missing counts stay unknown.</p>
    </details>}
    {hasActivity && <div className="dash-actions">
      <h2>Account interactions</h2>
      <p>These entries come from the profile’s activity log. They are separate from engagement on posts.</p>
      <dl>{actions.map(([name,count])=>count > 0 && <div key={name}>
        <dt>{name}</dt><dd>{formatNumber(count)}</dd>
      </div>)}</dl>
    </div>}
  </section>;
}
