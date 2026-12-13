import {lazy, Suspense, useEffect, useRef, useState} from "react";
import {ChevronLeft, ChevronRight} from "lucide-react";
import {formatNumber} from "../archive";
import {dateLabel} from "../social-model";
import {HistoryStore, type HistoryBatch} from "../history-store";
import {HISTORY_VISIBLE_RECORDS, historyDiagnosticText, historyRecordView} from "../history-view";
import type {Position} from "../saved-pages";
import HistoryImportControls, {type ImportProps} from "./HistoryImportControls";
import "./duplicate-review.css";

const DuplicateReview = lazy(() => import("./DuplicateReview"));

export default function HistoryBrowser(props: ImportProps & {
  fromSearch: boolean; onSearch: () => void;
  initialRow?: Position; fromMessage: boolean; onTimeline: () => void; onMessages: () => void;
}) {
  const {owner, snapshot, workspaceKey} = props;
  const [position, setPosition] = useState({batch: props.initialRow?.batch ?? 0,
    offset: Math.floor((props.initialRow?.row ?? 0) / HISTORY_VISIBLE_RECORDS) * HISTORY_VISIBLE_RECORDS});
  const [review, setReview] = useState(false);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const returnToReview = useRef(false);
  const targetRow = useRef<HTMLLIElement>(null);
  const focusRow = useRef(!!props.initialRow);
  const [retry, setRetry] = useState(0);
  const [draft, setDraft] = useState(String(position.batch + 1));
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
    if (!review && current && returnToReview.current) {
      returnToReview.current = false;
      reviewButton.current?.focus();
    }
    if (current?.batch && focusRow.current) {
      focusRow.current = false;
      targetRow.current?.focus({preventScroll: true});
      targetRow.current?.scrollIntoView({block: "center"});
    }
    if (current?.batch && focusBatch.current && sourceHeading.current) {
      focusBatch.current = false; sourceHeading.current.focus();
    }
  }, [current, review]);

  function chooseBatch(index: number) {
    if (index === position.batch) sourceHeading.current?.focus();
    else focusBatch.current = true;
    setPosition({batch: index, offset: 0}); setDraft(String(index + 1)); setJumpError("");
    setRevealed({context: "", rows: new Set()});
  }
  function moveRecords(offset: number) {
    setPosition(value => ({...value, offset})); setRevealed({context: "", rows: new Set()});
  }
  if (review) return <Suspense fallback={<p role="status">Opening review…</p>}>
    <DuplicateReview workspace={props} source={props.sourceSha256} onClose={() => {
      returnToReview.current = true;
      setRetry(value => value + 1);
      setReview(false);
    }}/>
  </Suspense>;
  const rows = batch?.records.slice(position.offset, position.offset + HISTORY_VISIBLE_RECORDS) ?? [];
  return <section className="soc-content soc-history-page" aria-labelledby="saved-history-title">
    <div className="soc-page-heading"><h1 id="saved-history-title">Saved history<span>.</span></h1>
      <p>Import posts, messages and account data from your original export. Your preview stays unchanged.</p>
      {batch && <div className="soc-history-views">
        <button type="button" className="soc-timeline-link" onClick={props.onTimeline}>View saved timeline</button>
        <button type="button" className="soc-timeline-link" onClick={props.onSearch}>Search saved library</button>
        <button type="button" className="soc-timeline-link" onClick={props.onMessages}>View saved conversations</button>
      </div>}</div>
    {!current?.error && <HistoryImportControls {...props} ready={!!current} saved={batch?.manifest}
      reviewRef={reviewButton} onReview={() => { setRevealed({context:"",rows:new Set()}); setReview(true); }}
      refresh={() => setRetry(value => value + 1)}/>}
    {!current ? <p role="status" className="soc-soft-caption">Opening encrypted history…</p> :
      current.error ? <div className="soc-history-error" role="alert"><p>{current.error}</p>
        <button type="button" onClick={() => setRetry(value => value + 1)}>Retry saved history</button></div> :
      !batch ? null : <>
        <p className="soc-history-scope">Records follow source-file order. Review the source below for any warnings.</p>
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
              const target = props.initialRow?.batch === position.batch && props.initialRow.row === ordinal;
              return <li key={ordinal + "/" + record.id} data-history-row ref={target ? targetRow : undefined}
                tabIndex={target ? -1 : undefined}>
                <div className="soc-history-record-meta"><span>{row.kind}</span>
                  {!row.concealed && <span>{dateLabel(row.timestamp, "full")}</span>}</div>
                <h3>{row.title}</h3>
                {row.concealed ? <p>Hidden until you choose to show this account-data record.</p> :
                  <p className="soc-history-body">{row.body || "No supported text fields are available in this view. Media is not loaded here."}</p>}
                {target && <button type="button" className="soc-timeline-link" onClick={props.fromSearch ? props.onSearch : props.fromMessage ? props.onMessages : props.onTimeline}>
                  {props.fromSearch ? "Back to search results" : props.fromMessage ? "Back to saved message" : "Back to saved post"}</button>}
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
