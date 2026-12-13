import { useContext, useEffect, useMemo, useState } from "react";
import { CalendarDays, Eye, EyeOff, FileText, LockKeyhole, MessageCircle, Search, ShieldCheck } from "lucide-react";
import { RecentContext, useVisit } from "../recent";
import { formatNumber } from "../archive";
import { dateLabel, type ImportedArchive } from "../social-model";
import { availableSearchYears, searchPreview, type PreviewSearchKind } from "../preview-search";
import LocalSearch from "./LocalSearch";
import type { SaveIndex } from "../text-checkpoints";
import { isPrivateDataCategory } from "../data-privacy";
import { timeISOString } from "./Shared";

import SearchFilters from "./SearchFilters";
import SavedSearch, {type SearchOptions} from "./SavedSearch";

const labels = { post: "Post", message: "Message", data: "Data record" } as const;
const icons = { post: CalendarDays, message: MessageCircle, data: ShieldCheck } as const;

interface Props {
  onConnect: () => Promise<string | null>;
  archive: ImportedArchive; query: string; sourceZip: string | null; protectedPreview: boolean; createIndexWriter: () => SaveIndex;
  history?: SearchOptions;
}

export default function QuickSearch(props: Props) {
  const {history} = props;
  return <div className="soc-content soc-search-page">
    <header className="soc-page-heading">
      <h1>Find a memory<span>.</span></h1>
      {history ? <div className="soc-timeline-source" role="group" aria-label="Search source">
        <button type="button" aria-pressed={!history.saved} onClick={()=>history.onChange(false)}>Preview</button>
        <button type="button" aria-pressed={history.saved} onClick={()=>history.onChange(true)}>Saved library</button>
      </div> : <p>Search posts, conversations and data across the currently open family profile. Use the search field above or press Ctrl K. Results never leave your computer.</p>}
    </header>
    {history?.saved ? <SavedSearch {...history} key={history.snapshot.revision} query={props.query}
      sourceSha256={props.archive.sourceSha256}/> : <PreviewSearch {...props}/>}
  </div>;
}

function PreviewSearch({archive,query,sourceZip,onConnect,protectedPreview,createIndexWriter}: Props) {
  const {initial} = useContext(RecentContext);
  const start = initial?.view === "search" ? initial : undefined;
  const [filter, setFilter] = useState<PreviewSearchKind>(start?.filter ?? "all");
  const [year, setYear] = useState(start?.year ?? "all");
  const [shown, setShown] = useState(50);
  const [revealedSearchKey, setRevealedSearchKey] = useState("");
  const years = useMemo(() => availableSearchYears(archive.social), [archive.social]);
  const results = useMemo(
    () => searchPreview(archive.social, query, filter, year, shown),
    [archive.social, query, filter, year, shown],
  );
  useVisit(results.total ? {view:"search", filter, year, query} : undefined);
  const hasQuery = !!query.trim();
  // A reveal only applies to the exact search/filter combination that was confirmed.
  const searchKey = query.trim().toLocaleLowerCase() + "\u0000" + filter + "\u0000" + year;
  const privateVisible = revealedSearchKey === searchKey;
  // Any query or filter change clears an earlier disclosure, even when a user later
  // returns to the same search. Data excerpts never persist beyond this view.
  useEffect(() => { setRevealedSearchKey(""); }, [searchKey]);
  const hasPrivateHits = results.hits.some(hit =>
    hit.kind === "data" && isPrivateDataCategory(hit.categoryId));

  return <>
    <SearchFilters filter={filter} year={year} years={years}
      onFilter={value=>{setFilter(value);setShown(50);}} onYear={value=>{setYear(value);setShown(50);}}/>
    {hasQuery && hasPrivateHits && <div className="soc-search-private" role="status">
      <LockKeyhole size={17} aria-hidden="true"/>
      <span>{privateVisible ? "Private account-data excerpts are visible in this search."
        : "Sensitive account-data results are concealed until you choose to reveal them."}</span>
      <button type="button" onClick={() => setRevealedSearchKey(privateVisible ? "" : searchKey)}>
        {privateVisible ? <EyeOff size={15} aria-hidden="true"/> : <Eye size={15} aria-hidden="true"/>}
        {privateVisible ? "Hide private values" : "Show private values"}
      </button>
    </div>}
    {!hasQuery ? <div className="soc-search-intro">
      <Search size={28} aria-hidden="true"/>
      <h2>What would you like to revisit?</h2>
      <p>Search for a person, phrase, place or topic. This searches the readable records already imported for this profile, including data file names.</p>
    </div> : <>
      <div className="soc-search-summary" role="status">
        <strong>{formatNumber(results.total)} {results.total === 1 ? "match" : "matches"}</strong>
        <span>for “{query.trim().slice(0, 100)}” · Showing {formatNumber(results.hits.length)} in this preview</span>
      </div>
      {results.total === 0 ? <div className="soc-search-intro">
        <Search size={25} aria-hidden="true"/>
        <h2>No matching records</h2>
        <p>Try a shorter phrase, another category, or All years. Some Facebook export records may not be recognized by this preview.</p>
      </div> : <div className="soc-search-results">
        {results.hits.map(hit => {
          const Icon = icons[hit.kind];
          const concealed = hit.kind === "data" && isPrivateDataCategory(hit.categoryId) && !privateVisible;
          return <article className="soc-search-hit" key={hit.id}>
            <div className="soc-search-hit-top">
              <span className="soc-search-type"><Icon size={15} aria-hidden="true"/>{labels[hit.kind]}</span>
              {hit.timestamp !== null ? <time dateTime={timeISOString(hit.timestamp)}>{dateLabel(hit.timestamp)}</time> : <span>Undated</span>}
            </div>
            <h2>{concealed ? "Private data record" : hit.title}</h2>
            <p>{concealed ? "Content hidden. Use Show private values to view this result." : hit.excerpt}</p>
            <div className="soc-search-source"><FileText size={14} aria-hidden="true"/>
              <span title={concealed ? undefined : hit.source}>{concealed ? "Source hidden" : hit.source}</span></div>
          </article>;
        })}
        {results.total > results.hits.length && shown < 250 && <button className="soc-show-more" type="button"
          onClick={() => setShown(current => Math.min(current + 50, 250))}>
          Show more matches ({formatNumber(results.total - results.hits.length)} remaining)
        </button>}
        {results.total > 250 && shown >= 250 && <p className="soc-soft-caption">Showing the 250 most recent matching records. Narrow your search to find other entries.</p>}
      </div>}
    </>}
    <section className="soc-search-ai" aria-label="Optional AI search">
      <h2>Explore with local AI</h2>
      <p>Search by meaning with a verified packaged model or a compatible model running locally in Ollama. Keyword search works without either.</p>
      <LocalSearch onConnect={onConnect} archive={archive} sourceZip={sourceZip} protectedPreview={protectedPreview} createIndexWriter={createIndexWriter}/>
    </section>
    <p className="soc-soft-caption">Search covers this profile’s currently parsed preview, not every file in Facebook’s export. Imported originals remain unchanged.</p>
  </>;
}
