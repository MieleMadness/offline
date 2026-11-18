import {useEffect, useRef, useState} from "react";
import {Archive, ChevronLeft, ChevronRight} from "lucide-react";
import {formatNumber} from "../archive";
import {dateLabel} from "../social-model";
import {HistoryStore, type HistoryBatch} from "../history-store";
import {HISTORY_VISIBLE_RECORDS, historyDiagnosticText, historyRecordView} from "../history-view";
import type {Snapshot} from "../vault";
import {EmptyState} from "./Shared";

export default function HistoryBrowser({owner, snapshot, workspaceKey}: {
  owner: string; snapshot: Snapshot; workspaceKey: CryptoKey;
}) {
  const [position, setPosition] = useState({batch: 0, offset: 0});
  const [retry, setRetry] = useState(0);
  const [draft, setDraft] = useState("1");
  const [jumpError, setJumpError] = useState("");
  const sourceHeading = useRef<HTMLHeadingElement>(null);
  const focusBatch = useRef(false);
  const [revealed, setRevealed] = useState<{context: string; rows: Set<number>}>({context: "", rows: new Set()});
  const [result, setResult] = useState<{context: string; workspaceKey: CryptoKey; batch: HistoryBatch | null; error?: string}>();
  const context = JSON.stringify([owner, snapshot.revision, position.batch, retry]);
  const revealContext = context + "/" + position.offset;
  const current = result?.context === context && result.workspaceKey === workspaceKey ? result : undefined;
  const batch = current?.batch;

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const store = await HistoryStore.open(owner, snapshot, workspaceKey, controller.signal);
      const head = await store.checkpoint();
      const batch = head ? await store.batch(position.batch) : null;
      controller.signal.throwIfAborted();
      setResult({context, workspaceKey, batch});
    })().catch(() => {
      if (!controller.signal.aborted) setResult({context, workspaceKey, batch: null,
        error: "This saved history could not be opened. Retry, or lock and reopen the workspace if it changed."});
    });
    return () => controller.abort();
  }, [owner, snapshot, workspaceKey, position.batch, context]);

  useEffect(() => {
    if (current?.batch && focusBatch.current && sourceHeading.current) {
      focusBatch.current = false; sourceHeading.current.focus();
    }
  }, [current]);

  function chooseBatch(index: number) {
    if (index === position.batch) sourceHeading.current?.focus();
    else focusBatch.current = true;
    setPosition({batch: index, offset: 0}); setDraft(String(index + 1)); setJumpError("");
    setRevealed({context: "", rows: new Set()});
  }
  function moveRecords(offset: number) {
    setPosition(value => ({...value, offset})); setRevealed({context: "", rows: new Set()});
  }
  const rows = batch?.records.slice(position.offset, position.offset + HISTORY_VISIBLE_RECORDS) ?? [];
  return <section className="soc-content soc-history-page" aria-labelledby="saved-history-title">
    <div className="soc-page-heading"><h1 id="saved-history-title">Saved history<span>.</span></h1>
      <p>Browse encrypted batches saved in this workspace. Timeline, messages and search still show the original preview.</p></div>
    {!current ? <p role="status" className="soc-soft-caption">Opening encrypted history…</p> :
      current.error ? <div className="soc-history-error" role="alert"><p>{current.error}</p>
        <button type="button" onClick={() => setRetry(value => value + 1)}>Retry saved history</button></div> :
      !batch ? <EmptyState icon={Archive} title="No additional history saved">
        This workspace contains its saved preview. Additional-history import controls are still in development.
      </EmptyState> : <>
        <div className="soc-history-status" role="status">
          <strong>{formatNumber(batch.manifest.records)} saved records</strong>
          <span>{batch.manifest.completed ? "Source scan ended" : "Import paused"} · {formatNumber(batch.manifest.pages)} batches</span>
        </div>
        <p className="soc-history-scope">Records follow source-file order. A finished scan can include unsupported or skipped content; review each batch’s source details below.</p>
        <nav className="soc-history-batches" aria-label="Saved history batches">
          <button type="button" disabled={position.batch === 0} onClick={() => chooseBatch(position.batch - 1)}>
            <ChevronLeft size={16} aria-hidden="true"/> Previous batch</button>
          <form onSubmit={event => {
            event.preventDefault(); const index = Number(draft);
            if (!Number.isSafeInteger(index) || index < 1 || index > batch.manifest.pages) {
              setJumpError("Choose a batch from 1 to " + batch.manifest.pages + "."); return;
            }
            chooseBatch(index - 1);
          }}>
            <label htmlFor="history-batch-number">Batch</label>
            <input id="history-batch-number" type="number" min={1} max={batch.manifest.pages} step={1}
              value={draft} onChange={event => setDraft(event.target.value)} aria-describedby={jumpError ? "history-batch-error" : undefined}/>
            <span>of {formatNumber(batch.manifest.pages)}</span><button type="submit">Go</button>
          </form>
          <button type="button" disabled={position.batch + 1 >= batch.manifest.pages} onClick={() => chooseBatch(position.batch + 1)}>
            Next batch <ChevronRight size={16} aria-hidden="true"/></button>
        </nav>
        {jumpError && <p id="history-batch-error" role="alert">{jumpError}</p>}
        <div className="soc-history-source" aria-label="Batch source details">
          <h2 ref={sourceHeading} tabIndex={-1}>Batch {formatNumber(position.batch + 1)} source</h2>
          {batch.receipt ? <>
            <p>{batch.receipt.document ? batch.receipt.document.format + " · " + batch.receipt.document.sourcePath : "No eligible source documents"}</p>
            <p>{batch.receipt.diagnostic ? historyDiagnosticText[batch.receipt.diagnostic] : "No document-level warning was recorded for this batch. Individual fields may still be clipped or unsupported."}</p>
          </> : <p>Legacy batch: source diagnostics were not saved.</p>}
        </div>
        {rows.length === 0 ? <p className="soc-soft-caption">No records in this batch. Its source details are retained above.</p> :
          <ol className="soc-history-records" start={position.offset + 1} aria-label="Saved history records">
            {rows.map((record, index) => {
              const ordinal = position.offset + index;
              const shown = revealed.context === revealContext && revealed.rows.has(ordinal);
              const row = historyRecordView(record, shown);
              return <li key={ordinal + "/" + record.id} data-history-row>
                <div className="soc-history-record-meta"><span>{row.kind}</span>
                  {!row.concealed && <span>{dateLabel(row.timestamp, "full")}</span>}</div>
                <h3>{row.title}</h3>
                {row.concealed ? <p>Hidden until you choose to show this account-data record.</p> :
                  <p className="soc-history-body">{row.body || "No supported text fields are available in this view. Media is not loaded here."}</p>}
                {record.kind === "data" && <button type="button" aria-expanded={shown} onClick={() => {
                  const rows = new Set(revealed.context === revealContext ? revealed.rows : []);
                  if (shown) rows.delete(ordinal); else rows.add(ordinal);
                  setRevealed({context: revealContext, rows});
                }}>{shown ? "Hide data record" : "Show data record"}</button>}
                {!row.concealed && <details><summary>Record source</summary><p>{row.source || "Not recorded in this legacy record."}</p></details>}
              </li>;
            })}
          </ol>}
        <nav className="soc-history-windows" aria-label="Records within this batch">
          <button type="button" disabled={position.offset === 0} onClick={() => moveRecords(position.offset - HISTORY_VISIBLE_RECORDS)}>Previous records</button>
          <span>{batch.records.length ? formatNumber(position.offset + 1) + "–" + formatNumber(position.offset + rows.length) : "0"} of {formatNumber(batch.records.length)} in this batch</span>
          <button type="button" disabled={position.offset + HISTORY_VISIBLE_RECORDS >= batch.records.length}
            onClick={() => moveRecords(position.offset + HISTORY_VISIBLE_RECORDS)}>Next records</button>
        </nav>
      </>}
  </section>;
}
