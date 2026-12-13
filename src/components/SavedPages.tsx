import {useState, type Ref} from "react";
import {ChevronLeft, ChevronRight} from "lucide-react";
import {formatNumber} from "../archive";
import {HISTORY_VISIBLE_RECORDS} from "../history-view";

interface Props {
  page: number;
  length: number;
  label: string;
  top?: Ref<HTMLElement>;
  onPage: (page: number) => void;
  compact?: boolean;
}

export default function SavedPages({page,length,label,top,onPage,compact}: Props) {
  const [draft,setDraft] = useState(String(page+1));
  const first = page * HISTORY_VISIBLE_RECORDS;
  const count = Math.ceil(length / HISTORY_VISIBLE_RECORDS);
  function jump(next: number) {
    if (!Number.isInteger(next) || next < 0 || next >= count) return;
    setDraft(String(next+1));
    onPage(next);
  }
  const controls = <>
    <button type="button" disabled={!page} onClick={()=>jump(page-1)}><ChevronLeft size={16} aria-hidden="true"/>Previous</button>
    <button type="button" disabled={page+1>=count} onClick={()=>jump(page+1)}>Next<ChevronRight size={16} aria-hidden="true"/></button>
  </>;
  if (compact) return count > 1 ? <nav className="soc-timeline-pages" aria-label={label}>{controls}</nav> : null;
  return (
    <nav className="soc-timeline-pages" ref={top} tabIndex={-1} aria-label={label}>
      <span role="status">{formatNumber(first+1)}–{formatNumber(Math.min(first+HISTORY_VISIBLE_RECORDS, length))} of {formatNumber(length)}</span>
      {count>1 && <>
        <form onSubmit={event=>{event.preventDefault();jump(Number(draft)-1);}}>
          <label>Page <input type="number" min={1} max={count} step={1} required value={draft}
            onChange={event=>setDraft(event.target.value)}/></label>
          <span>of {formatNumber(count)}</span><button type="submit">Go</button>
        </form>
        {controls}
      </>}
    </nav>
  );
}
