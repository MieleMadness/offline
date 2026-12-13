import type { Position } from "./saved-pages";

export type PostLocation = number | Position;
export const metricNames = {
  views: "Views", likes: "Likes", comments: "Comments", shares: "Shares", reactions: "Reactions",
};
export type Metric = keyof typeof metricNames;
export const metrics = Object.keys(metricNames) as Metric[];
export type PostEngagement = Partial<Record<Metric, number>>;
export type Interaction = "like" | "otherReaction" | "comment";

export function isInteraction(value: unknown): value is Interaction {
  return value === "like" || value === "otherReaction" || value === "comment";
}

export function validEngagement(value: unknown): value is PostEngagement {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const pairs = Object.entries(value);
  return pairs.length > 0 && pairs.every(([key,count]) =>
    Object.hasOwn(metricNames,key) && Number.isSafeInteger(count) && count >= 0);
}

interface Measurement { location: PostLocation; total: bigint; reporting: number; highest: number; timestamp: number | null }
export interface Engagement {
  audience: Partial<Record<Metric,Measurement>>;
  activity: Record<Interaction | "unclassified",number>;
}

export function engagementSummary(): Engagement {
  return {audience:{}, activity:{like:0, otherReaction:0, comment:0, unclassified:0}};
}

// An absent counter contributes neither a zero nor a reporting post. Keep the
// aggregate exact even if several individually safe totals exceed JS precision.
export function countPost(stats: Engagement, values: unknown, timestamp: number | null, location: PostLocation) {
  if (!validEngagement(values)) return;
  for (const metric of metrics) {
    const count = values[metric];
    if (count === undefined) continue;
    const measure = stats.audience[metric] ??= {total:0n, reporting:0, highest:count, timestamp, location};
    measure.total += BigInt(count);
    measure.reporting++;
    if (count > measure.highest || (count === measure.highest && (timestamp ?? -1) > (measure.timestamp ?? -1))) {
      measure.highest = count;
      measure.timestamp = timestamp;
      measure.location = location;
    }
  }
}
