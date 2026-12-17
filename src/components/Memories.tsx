import {useState} from "react";
import {CalendarDays, ChevronRight} from "lucide-react";
import {dayKey, type Calendar} from "../memories";
import type {PostLocation} from "../engagement";

export default function Memories({calendar,open}: {calendar:Calendar; open:(location:PostLocation)=>void}) {
  const [choice,setChoice] = useState<number>();
  if (!calendar.size) return null;
  const today = dayKey(new Date());
  const days = [...calendar.keys()].sort((a,b)=>a-b);
  const day = choice && calendar.has(choice) ? choice : calendar.has(today) ? today :
    days.find(d=>d>today) ?? days[0]!;
  const label = new Intl.DateTimeFormat(undefined,{month:"long",day:"numeric"});
  return <section className="dash-memories" aria-label="Memories">
    <div className="dash-line">
      <h2><CalendarDays size={19} aria-hidden="true"/>{day === today ? "On this day" : "Memory calendar"}</h2>
      <select aria-label="Day with memories" value={day} onChange={e=>setChoice(Number(e.target.value))}>
        {days.map(d=><option key={d} value={d}>
          {label.format(new Date(2000,Math.floor(d/100)-1,d%100))}{d===today ? " · Today" : ""}
        </option>)}
      </select>
    </div>
    <p>Open the last post from this date in up to six previous years. Dates use local time.</p>
    <div className="memory-years">{calendar.get(day)!.map(item=>{
      const year = new Date(item.timestamp*1000).getFullYear();
      return <button key={year} type="button" className="dash-link" onClick={()=>open(item.location)}>
        {year}<ChevronRight aria-hidden="true" size={16}/>
      </button>;
    })}</div>
  </section>;
}
