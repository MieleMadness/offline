import {formatNumber} from "../archive";
import type {ReactNode} from "react";
import type {PreviewSearchKind} from "../preview-search";

const filters: { value: PreviewSearchKind; name: string }[] = [
  { value: "all", name: "Everything" },
  { value: "post", name: "Posts" },
  { value: "message", name: "Messages" },
  { value: "data", name: "Your data" },
];

export default function SearchFilters({filter,year,years,onFilter,onYear,counts,children}: {
  filter: PreviewSearchKind; year: string; years: string[]; counts?: Record<PreviewSearchKind,number>;
  onFilter: (filter: PreviewSearchKind) => void; onYear: (year: string) => void; children?: ReactNode;
}) {
  return (
    <section className="soc-search-panel" aria-label="Search filters">
      <div className="soc-search-tabs" role="group" aria-label="Search in">
        {filters.map(item => <button type="button" key={item.value}
          className={filter === item.value ? "selected" : ""}
          aria-pressed={filter === item.value}
          onClick={() => onFilter(item.value)}>{item.name}
          {counts && <span> {formatNumber(counts[item.value])}</span>}</button>)}
      </div>
      {children}
      <label className="soc-search-year">
        Year
        <select value={year} onChange={event => onYear(event.target.value)}>
          <option value="all">All years</option>
          {years.map(item => <option value={item} key={item}>{item === "unknown" ? "Undated" : item}</option>)}
        </select>
      </label>
    </section>
  );
}
