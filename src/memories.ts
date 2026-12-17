import type {PostLocation} from "./engagement";

export type Memory = {timestamp:number; location:PostLocation};
export type Calendar = Map<number, Memory[]>;
export const dayKey = (date:Date) => (date.getMonth()+1)*100 + date.getDate();

// At most six distinct years per calendar day. Never retain post bodies or media.
export function rememberDate(calendar:Calendar, timestamp:number | null, location:PostLocation, today:Date) {
  if (timestamp === null) return;
  const date = new Date(timestamp * 1000);
  const year = date.getFullYear();
  if (!Number.isFinite(year) || year >= today.getFullYear()) return;
  const key = dayKey(date);
  const items = calendar.get(key) ?? [];
  const index = items.findIndex(item => new Date(item.timestamp * 1000).getFullYear() === year);
  if (index >= 0 && items[index]!.timestamp >= timestamp) return;
  if (index >= 0) items.splice(index,1);
  items.push({timestamp, location});
  items.sort((a,b)=>b.timestamp-a.timestamp);
  if (items.length > 6) items.pop();
  calendar.set(key, items);
}
