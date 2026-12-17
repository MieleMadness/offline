import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LockKeyhole, Pause, Play, X } from "lucide-react";
import { fileName, formatNumber, formatSize, type ArchiveEntry } from "../archive";
import { photoNeighbor } from "../gallery";
import {FavoriteButton} from "./Favorites";
import { ArchivePhoto } from "./ArchivePhoto";

export default function PhotoViewer({ entry, index, total, loading, sourceToken, onClose, onNavigate }: {
  entry: ArchiveEntry | null;
  index: number;
  total: number;
  loading: boolean;
  sourceToken: string;
  onClose: () => void;
  onNavigate: (delta: -1 | 1) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const [seconds, setSeconds] = useState(5);
  const [ready, setReady] = useState<number | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const actions = useRef({onClose, onNavigate, index, total, loading});
  actions.current = {onClose, onNavigate, index, total, loading};

  useEffect(() => {
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (dialog.current?.querySelector("dialog[open]")) return;
      if (event.key === "Escape") {
        event.preventDefault();
        actions.current.onClose();
        return;
      }
      if (event.target instanceof HTMLSelectElement && event.key !== "Tab") return;
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const state = actions.current;
        const delta = event.key === "ArrowLeft" ? -1 : 1;
        if (!state.loading && photoNeighbor(state.index, delta, state.total) >= 0) {
          setPlaying(false);
          setReady(null);
          state.onNavigate(delta);
        }
        return;
      }
      if (event.key !== "Tab") return;
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled]), select"
      ) ?? []);
      if (!controls.length) { event.preventDefault(); return; }
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus();
      else document.querySelector<HTMLButtonElement>(".soc-photo-open:not(:disabled)")?.focus();
    };
  }, []);

  const hasPrevious = photoNeighbor(index, -1, total) >= 0;
  const hasNext = photoNeighbor(index, 1, total) >= 0;
  useEffect(() => {
    if (!playing) return;
    if (!hasNext || (!loading && !entry)) { setPlaying(false); return; }
    if (loading || ready !== index) return;
    const timer = window.setTimeout(() => {
      setReady(null);
      actions.current.onNavigate(1);
    }, seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [index, ready, entry, loading, playing, seconds, hasNext]);

  useEffect(() => {
    const pause = () => setPlaying(false);
    window.addEventListener("blur", pause);
    return () => window.removeEventListener("blur", pause);
  }, []);

  function step(delta: -1 | 1) {
    setPlaying(false);
    setReady(null);
    onNavigate(delta);
  }

  return <div className="soc-viewer-backdrop" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <div ref={dialog} className="soc-viewer" role="dialog" aria-modal="true" aria-busy={loading}
      aria-labelledby="soc-viewer-title" aria-describedby="soc-viewer-hint">
      <header className="soc-viewer-header">
        <div className="soc-viewer-title">
          <strong id="soc-viewer-title" title={entry?.path}>
            {entry ? fileName(entry.path) : "Opening photograph…"}
          </strong>
          <span>{formatNumber(index + 1)} of {formatNumber(total)} photos</span>
        </div>
        {total > 1 && <div className="soc-slides">
          <button type="button" aria-disabled={!playing && (!hasNext || !entry)}
            onClick={() => setPlaying(!playing && hasNext && !!entry)}>
            {playing ? <Pause size={16} aria-hidden="true"/> : <Play size={16} aria-hidden="true"/>}
            {playing ? "Pause" : "Slideshow"}
          </button>
          <select aria-label="Time per photo" value={seconds} onChange={e => setSeconds(Number(e.target.value))}>
            {[3,5,10,20].map(n => <option key={n} value={n}>{n} sec</option>)}
          </select>
        </div>}
        {entry && <FavoriteButton target={{kind:"photo",key:entry.path,label:fileName(entry.path)}}/>}
        <button ref={closeButton} type="button" className="soc-viewer-close"
          aria-label="Close photo viewer" onClick={onClose}>
          <X size={21} aria-hidden="true"/>
        </button>
      </header>
      <div className="soc-viewer-content">
        <button type="button" className="soc-viewer-arrow" onClick={() => step(-1)}
          disabled={loading || !hasPrevious} aria-label="Previous photo">
          <ChevronLeft size={25} aria-hidden="true"/>
        </button>
        <div className="soc-viewer-image" aria-label="Selected archived photo">
          {entry
            ? <ArchivePhoto key={entry.path} member={entry.path} sourceToken={sourceToken}
                zipIndex={entry.zipIndex} onMotion={()=>setPlaying(false)} onSettled={() => setReady(index)}
                caption={"Archived photo: " + fileName(entry.path)} compact fullSize/>
            : <div className="soc-viewer-loading" role="status">
                {loading ? "Opening the next photo from your ZIP…" :
                  "This image could not be located. Close the viewer and try again."}
              </div>}
        </div>
        <button type="button" className="soc-viewer-arrow" onClick={() => step(1)}
          disabled={loading || !hasNext} aria-label="Next photo">
          <ChevronRight size={25} aria-hidden="true"/>
        </button>
      </div>
      <footer className="soc-viewer-footer">
        <div><LockKeyhole size={14} aria-hidden="true"/>
          <span title={entry?.path}>{entry?.path ?? "Read-only photo ZIP"}</span>
        </div>
        <span>{entry ? entry.bytes ? formatSize(entry.bytes)+" · " : "" : "Loading · "}Local ZIP · Read only</span>
      </footer>
      <p id="soc-viewer-hint" className="soc-viewer-hint">
        Use left and right arrow keys to browse. Press Escape to close.
      </p>
    </div>
  </div>;
}
