import { AlertTriangle, CheckCircle2, FileArchive, FileCode2, FileText, Info } from "lucide-react";
import { formatCount, formatNumber } from "../archive";
import { meaningfulCount, type ImportedArchive } from "../social-model";
import { useState } from "react";

function SourceList({ archive }: { archive: ImportedArchive }) {
  const { sources, filesRead, filesSkipped } = archive.social;
  const [onlyEmpty, setOnlyEmpty] = useState(false);
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLocaleLowerCase();
  const visible = sources.filter(source => (!onlyEmpty || !source.records)
    && source.path.toLocaleLowerCase().includes(needle));
  return <div className="soc-source-list">
    <div className="soc-source-controls">
      <input type="search" aria-label="Filter source paths" placeholder="Filter source paths"
        value={filter} onChange={event => setFilter(event.target.value)}/>
      <label><input type="checkbox" checked={onlyEmpty} onChange={event => setOnlyEmpty(event.target.checked)}/>
        Only files without preview records</label>
      <span role="status">{formatCount(visible.length, "file")}</span>
    </div>
    {sources.length < filesRead + filesSkipped && <p>Details cover the first {formatNumber(sources.length)} HTML and JSON files. Totals include all files.</p>}
    {visible.length ? <ul tabIndex={0} aria-label="Source files">
      {visible.map((source, index) => <li key={source.path + index}>
        <bdi>{source.path}</bdi>
        <span>{source.records ? formatCount(source.records, "record") : source.outcome}</span>
      </li>)}
    </ul> : <p>No source files match these filters.</p>}
  </div>;
}

export default function ImportSummary({ archive, ownerName }: { archive: ImportedArchive; ownerName: string }) {
  const { social } = archive;
  const records = meaningfulCount(social);
  const skipped = social.filesSkipped;
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="soc-import-summary" aria-label="Import details">
      <div className="soc-import-summary-title">
        {records ? <CheckCircle2 size={19} aria-hidden="true"/> : <AlertTriangle size={19} aria-hidden="true"/>}
        <div>
          <strong>{ownerName}'s archive preview</strong>
          <span>{social.formatHint} · {records ? "Read-only ZIP" : "No preview records found. Check Archive files."}</span>
        </div>
      </div>
      <div className="soc-import-stat"><FileCode2 size={17} aria-hidden="true"/>
        <span>{formatNumber(social.jsonFilesRead)} JSON</span></div>
      <div className="soc-import-stat"><FileText size={17} aria-hidden="true"/>
        <span>{formatNumber(social.htmlFilesRead)} HTML</span></div>
      <div className="soc-import-stat"><FileArchive size={17} aria-hidden="true"/>
        <span>{formatCount(records, "preview record")}</span></div>
      {skipped > 0 && <div className="soc-import-stat soc-import-warning">
        <AlertTriangle size={17} aria-hidden="true"/>
        <span>{formatNumber(skipped)} skipped</span></div>}
      {social.sources.length > 0 && <details className="soc-import-warnings" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary><FileArchive size={15} aria-hidden="true"/> Source files and results</summary>
        {expanded && <SourceList archive={archive}/>}
      </details>}
      {social.warnings.length > 0 && <details className="soc-import-warnings">
        <summary><Info size={15} aria-hidden="true"/> Import limitations ({formatNumber(social.warnings.length)})</summary>
        <ul>{social.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>
      </details>}
    </section>
  );
}
