import {useEffect, useRef, useState} from "react";
import {open} from "@tauri-apps/plugin-dialog";
import {Files, FolderOpen, Pause, Play} from "lucide-react";
import {formatNumber} from "../archive";
import {historyImportError, importHistory, type HistoryWorkspace} from "../history-run";
import {HISTORY_READER_REVISION, parseReaderCursor} from "../history-receipt";
import type {HistoryManifest} from "../history-store";
import type {WorkspaceOperation} from "../workspace-operations";

export interface ImportProps extends HistoryWorkspace {
  sourceSha256?: string;
  mediaToken?: string;
  begin: () => WorkspaceOperation | null;
  finish: (operation: WorkspaceOperation) => void;
}

interface Props extends ImportProps {
  saved?: HistoryManifest;
  ready: boolean;
  refresh: () => void;
  onReview: () => void;
  reviewRef: React.Ref<HTMLButtonElement>;
}

type Phase = "choose" | "verify" | "read" | "pause" | "cancel";
const labels: Record<Phase, string> = {
  choose: "Choose the original ZIP",
  verify: "Verifying the ZIP and reading the next batch…",
  read: "Importing history…",
  pause: "Finishing this batch…",
  cancel: "Cancelling import…",
};

function filesDone(manifest: HistoryManifest, owner: string, epoch: string) {
  if (manifest.completed) return manifest.totals?.candidates;
  if (!manifest.nextCursor) return;
  try { return parseReaderCursor(manifest.nextCursor, owner, epoch, manifest.sourceSha256).document; }
  catch { return; }
}

export default function HistoryImportControls({owner,snapshot,workspaceKey,sourceSha256,mediaToken,saved,ready,begin,finish,refresh,onReview,reviewRef}: Props) {
  const pending = useRef<{stop: AbortController; pause: boolean; release: () => void} | null>(null);
  const [phase,setPhase] = useState<Phase>();
  const [live,setLive] = useState<HistoryManifest>();
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const status = useRef<HTMLDivElement>(null);

  useEffect(() => () => {
    const job = pending.current;
    pending.current = null;
    job?.stop.abort();
    job?.release();
  }, []);

  async function start(single: boolean) {
    if (pending.current || !ready || saved?.completed) return;
    const lease = begin();
    if (!lease) return;
    const job = {stop: new AbortController(), pause: single, release: () => finish(lease)};
    pending.current = job;
    const signal = AbortSignal.any([lease.signal, job.stop.signal]);
    const active = () => pending.current === job && !lease.signal.aborted;
    setPhase(mediaToken ? "verify" : "choose"); setNotice(""); setError(""); setLive(saved);
    let started = false;
    try {
      const path = mediaToken ? "" : await open({multiple:false, directory:false, title:"Choose the original export for saved history",
        filters:[{name:"Original ZIP archive",extensions:["zip"]}]});
      signal.throwIfAborted();
      if (typeof path !== "string") return;
      started = true;
      setPhase("verify");
      const end = await importHistory({owner,snapshot,workspaceKey,path,mediaToken,signal,pause:()=>job.pause,
        progress: manifest => {
          if (!active() || signal.aborted) return;
          setLive(manifest);
          if (!job.pause) setPhase("read");
        }});
      if (active()) setNotice(end.completed || mediaToken ? "" : "Paused. Choose the original ZIP to continue.");
    } catch (cause) {
      if (active()) {
        if (signal.aborted) setNotice("Import cancelled. Saved batches are still available.");
        else setError(historyImportError(cause));
      }
    } finally {
      if (active()) {
        pending.current = null;
        setPhase(undefined);
        setLive(undefined);
        if (started) refresh();
        status.current?.focus({preventScroll:true});
        job.release();
      }
    }
  }

  const current = live ?? saved;
  const totals = current?.totals;
  const completed = current?.completed;
  const done: number | undefined = current && !!snapshot.epoch && totals ? filesDone(current,owner,snapshot.epoch) : undefined;
  const eligible = sourceSha256 && snapshot.epoch &&
    (!current || current.sourceSha256 === sourceSha256 && current.readerRevision === HISTORY_READER_REVISION);
  const count = current?.records ?? 0;
  const pages = current?.pages ?? 0;
  return <section className="soc-history-import" aria-label="History import">
    <div className="soc-history-status" ref={status} tabIndex={-1}>
      <strong>{current ? formatNumber(count) + (count === 1 ? " saved record" : " saved records") : "No additional history saved"}</strong>
      <span role="status">{phase ? labels[phase] : completed ? "Source scan ended" : current ? "Import paused" : ""}</span>
    </div>
    {phase && !totals && <progress aria-label="Checking the original ZIP"/>}
    {totals && done !== undefined && !completed && totals.candidates > 0 && (done > 0 || !!phase) &&
      <progress value={done} max={totals.candidates} aria-label="Source files checked"/>}
    {current && <div className="soc-history-totals">
      <span>{formatNumber(pages)} {pages === 1 ? "batch" : "batches"}</span>
      {totals && <>
        {done !== undefined && <span>{completed
          ? formatNumber(done) + (done === 1 ? " file checked" : " files checked")
          : "File " + formatNumber(done + 1) + " of " + formatNumber(totals.candidates)}</span>}
        <span>{formatNumber(totals.skipped)} {totals.skipped === 1 ? "file" : "files"} skipped</span>
        <span>{formatNumber(totals.unsupported)} unsupported {totals.unsupported === 1 ? "file" : "files"}</span>
      </>}
    </div>}
    {!completed && !phase && ready && <p className="soc-history-scope">
      {!eligible ? "This preview or its saved batches use an older format. Keep a backup before importing a new verified preview." :
        notice || (mediaToken ? "Offline will verify the connected ZIP and save history in encrypted batches. You can pause and resume later." :
        current ? "Choose the original ZIP to continue from your last saved batch." :
          "Choose your original ZIP. Offline verifies it and saves supported records in encrypted batches. You can pause and return later.")}
    </p>}
    {phase && <p className="soc-history-scope">Pause finishes the current batch. Cancel keeps only batches already saved.</p>}
    {error && <p role="alert" className="soc-history-error">{error}</p>}
    {!completed && eligible && <div className="soc-history-actions">
      {phase ? <>
        <button type="button" disabled={phase === "pause" || phase === "cancel" || !!pending.current?.pause}
          onClick={() => { if (pending.current) { pending.current.pause = true; setPhase("pause"); } }}>
          <Pause size={16} aria-hidden="true"/>Pause import</button>
        <button type="button" disabled={phase === "cancel"} onClick={() => {
          setPhase("cancel"); pending.current?.stop.abort();
        }}>Cancel import</button>
      </> : <>
        <button type="button" className="soc-history-start" disabled={!ready} onClick={()=>void start(false)}>
          {current ? <Play size={16} aria-hidden="true"/> : <FolderOpen size={17} aria-hidden="true"/>}
          {current ? "Resume import" : "Start history import"}</button>
        <button type="button" disabled={!ready} onClick={()=>void start(true)}>Import one batch</button>
      </>}
    </div>}
    {current && eligible && ready && !phase && <button type="button" ref={reviewRef} className="soc-timeline-link" onClick={onReview}>
      <Files size={16} aria-hidden="true"/>Review possible duplicates
    </button>}
  </section>;
}
