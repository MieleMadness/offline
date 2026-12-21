import { legacyMediaHelp } from "../workspace-media";
import { lazy, Suspense, useContext, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ChevronLeft, ChevronRight, FolderOpen, Images, Info, LockKeyhole, RefreshCw } from "lucide-react";
import { RecentContext, useVisit } from "../recent";
import { fileName, formatNumber, type ArchiveReport, type ArchiveEntry } from "../archive";
import { photoEntries } from "../archive-images";
import { galleryPage, GALLERY_PAGE_SIZE, photoNeighbor } from "../gallery";
import { validateNativePhotoPage, type NativePhotoPage } from "../native-photo-page";
import { ArchivePhoto } from "./ArchivePhoto";
import PhotoViewer from "./PhotoViewer";
import { EmptyState } from "./Shared";
import type { FaceReference } from "../face-data";

import MediaBrowser from "./MediaBrowser";

const FacePanel = lazy(()=>import("./FacePanel"));

function parent(path:string) {
  const pos = path.lastIndexOf("/");
  return pos < 0 ? "" : path.slice(0,pos);
}

const PHOTO_SEARCH_DELAY_MS = 200;

interface LoadedPage {
  requestKey: string;
  galleryKey: string;
  page: NativePhotoPage;
}

interface Props {
  report: ArchiveReport;
  query: string;
  sourceToken: string | null;
  onConnect: () => void;
  busy: boolean;
  sourceSha256?: string;
  protectedWorkspace: boolean;
  faceReferences: FaceReference[];
  onSaveFaces: (references: FaceReference[]) => Promise<void>;
}

export default function Photos(props: Props) {
  const {initial} = useContext(RecentContext);
  const [mode,setMode] = useState<"photos"|"videos"|"albums">(initial?.view==="photos" && initial.mode || "photos");
  return <div className="soc-content soc-photos-page">
    <div className="soc-page-heading">
      <h1>Photos &amp; videos<span>.</span></h1>
      <p>Browse your original Facebook download without extracting files.</p>
    </div>
    <div className="soc-timeline-source media-tabs" role="group" aria-label="Media views">
      {(["photos","videos","albums"] as const).map(name=>
        <button type="button" key={name} aria-pressed={mode===name} onClick={()=>setMode(name)}>
          {name.charAt(0).toUpperCase()+name.slice(1)}
        </button>)}
    </div>
    {mode==="photos" ? <Gallery {...props}/> : props.sourceToken ?
      <MediaBrowser key={props.sourceToken} token={props.sourceToken} mode={mode} query={props.query}/> :
      <div className="soc-photo-toolbar">
        <div><strong>Connect the original ZIP to browse {mode}</strong>
          <span>{props.sourceSha256 ? "Offline disconnects the ZIP when you lock or switch profiles." : legacyMediaHelp}</span>
        </div>
        <button type="button" className="soc-primary" disabled={props.busy} onClick={props.onConnect}>
          <FolderOpen size={17} aria-hidden="true"/> Connect original ZIP
        </button>
      </div>}
  </div>;
}

function Gallery({report, query, sourceToken, onConnect, busy, sourceSha256,
  protectedWorkspace, faceReferences, onSaveFaces}: Props) {
  const {initial} = useContext(RecentContext);
  const [folder,setFolder] = useState<string | undefined>(initial?.view === "photos" ? initial.folder : undefined);
  const [viewer, setViewer] = useState<{ key: string; index: number } | null>(null);
  const [loaded, setLoaded] = useState<LoadedPage | null>(null);
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const galleryRef = useRef<HTMLDivElement>(null);
  const gallerySession = useRef<Promise<string> | null>(null);
  const requestedQuery = query.trim();
  const [settledQuery, setSettledQuery] = useState(requestedQuery);
  const waitingForQuery = !!sourceToken && requestedQuery !== settledQuery;

  useEffect(() => {
    if (requestedQuery === settledQuery) return;
    const timer = window.setTimeout(() => setSettledQuery(requestedQuery), PHOTO_SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [requestedQuery, settledQuery]);

  useEffect(() => {
    if (!sourceToken) return;
    const sessionId = crypto.randomUUID();
    const ready = invoke("begin_photo_gallery", { token: sourceToken, sessionId }).then(() => sessionId);
    // The first page may be delayed while the user is typing.
    void ready.catch(() => {});
    gallerySession.current = ready;
    return () => {
      gallerySession.current = null;
      void ready.then(() => invoke("end_photo_gallery", { sessionId })).catch(() => {});
    };
  }, [sourceToken, report, retry]);

  const foundInSavedInventory = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return photoEntries(report).filter(entry =>
      (folder === undefined || parent(entry.path) === folder) && (!needle || entry.path.toLocaleLowerCase().includes(needle)));
  }, [report, query, folder]);

  // A source token is session-only. The gallery key also protects against a
  // response from another profile, ZIP selection or search arriving too late.
  const galleryKey = JSON.stringify([
    sourceToken, folder, report.archiveName, report.totalFiles,
    report.totalUncompressedBytes, query.trim().toLocaleLowerCase(),
  ]);
  const [position, setPosition] = useState(() => ({
    key: galleryKey, page: initial?.view === "photos" && !initial.mode ? initial.page : 0,
  }));
  const viewerIndex = viewer?.key === galleryKey ? viewer.index : null;
  const requestedPage = viewerIndex !== null ? Math.floor(viewerIndex / GALLERY_PAGE_SIZE) :
    position.key === galleryKey ? position.page : 0;
  const requestKey = JSON.stringify([galleryKey, requestedPage, retry]);

  // Without the original ZIP, only the bounded saved directory is available.
  const savedPage = galleryPage(foundInSavedInventory, requestedPage);

  useEffect(() => {
    const ready = gallerySession.current;
    if (!ready || waitingForQuery) return;
    let cancelled = false;
    const offset = requestedPage * GALLERY_PAGE_SIZE;
    setFailed(null);

    void ready.then(async sessionId => {
      if (cancelled) return;
      const value = await invoke<NativePhotoPage>("page_photo_gallery", {
        sessionId, folder:folder ?? null, offset, limit: GALLERY_PAGE_SIZE, query: requestedQuery,
      });
      if (cancelled) return;
      const page = validateNativePhotoPage(value, offset, GALLERY_PAGE_SIZE);
      setLoaded({ requestKey, galleryKey, page });
    }).catch(cause => {
      if (cancelled) return;
      setFailed({
        key: requestKey,
        message: typeof cause === "string" ? cause :
          cause instanceof Error ? cause.message : "This ZIP's photograph directory could not be read.",
      });
    });

    return () => { cancelled = true; };
  }, [sourceToken, report, galleryKey, requestedPage, requestKey, requestedQuery, waitingForQuery, folder]);

  useEffect(() => {
    // Changing source or query must close the old photo even if its filename
    // happens to exist in a different family member's download.
    setViewer(null);
  }, [sourceToken, report, query, folder]);

  const current = loaded?.requestKey === requestKey ? loaded.page : null;
  const knownTotal = loaded?.galleryKey === galleryKey ? loaded.page.total : undefined;
  const error = failed?.key === requestKey ? failed.message : null;
  const loading = !!sourceToken && !current && !error;

  const total = sourceToken ? (current?.total ?? knownTotal ?? 0) : savedPage.total;
  const totalPages = Math.max(1, Math.ceil(total / GALLERY_PAGE_SIZE));
  const rows: readonly ArchiveEntry[] = sourceToken ? (current?.entries ?? []) : savedPage.items;
  useVisit(rows.length && !waitingForQuery ? {view:"photos", page:requestedPage, query, ...(folder===undefined ? {} : {folder})} : undefined);
  const selected = viewerIndex === null || !current ? null :
    current.entries[viewerIndex % GALLERY_PAGE_SIZE] ?? null;

  const folders = folder === undefined ? [...new Set(rows.map(row=>parent(row.path)))].sort() : [folder];

  function changePage(next: number) {
    if (loading || error) return;
    const bounded = Math.max(0, Math.min(next, totalPages - 1));
    setPosition({ key: galleryKey, page: bounded });
    galleryRef.current?.scrollIntoView({ block: "start", behavior: "auto" });
  }

  function openPhoto(index: number) {
    if (!sourceToken || !current) return;
    setViewer({ key: galleryKey, index: requestedPage * GALLERY_PAGE_SIZE + index });
  }

  function navigatePhoto(delta: -1 | 1) {
    if (viewerIndex === null || loading) return;
    const next = photoNeighbor(viewerIndex, delta, total);
    if (next !== -1) setViewer({ key: galleryKey, index: next });
  }

  function closeViewer() {
    if (viewerIndex !== null) {
      setPosition({ key: galleryKey, page: Math.floor(viewerIndex / GALLERY_PAGE_SIZE) });
    }
    setViewer(null);
  }

  return <>
    <div className="soc-photo-toolbar">
      <div>
        <strong>{loading && knownTotal === undefined ? "Reading ZIP photo directory…" :
          formatNumber(total) + " previewable image" + (total === 1 ? "" : "s")}</strong>
        <span>{sourceToken ? "Indexed across the connected ZIP" :
          "Only the saved first " + formatNumber(report.displayedFiles) + " file paths are shown"}
        </span>
      </div>
      {!sourceToken && <button type="button" className="soc-primary" onClick={onConnect} disabled={busy}>
        <FolderOpen size={17} aria-hidden="true"/> Connect original ZIP
      </button>}
    </div>
    {folders.length>0 && <label className="photo-folders">
      <FolderOpen size={17} aria-hidden="true"/> Folder
      <select value={folder===undefined ? "" : "/"+folder} onChange={e=>{
        setPosition({key:"",page:0});
        setFolder(e.target.value ? e.target.value.slice(1) : undefined);
      }}>
        <option value="">All folders</option>
        {folders.map(path=><option key={path} value={"/"+path}>{path || "Top level"}</option>)}
      </select>
      <span>{folder===undefined ? "Choose a folder from this page" : "Showing this folder only"}</span>
    </label>}
    <Suspense fallback={<p role="status">Opening people tools…</p>}>
    <FacePanel key={requestKey + ":" + protectedWorkspace + ":" + sourceSha256}
      photos={rows} sourceToken={sourceToken} sourceSha256={sourceSha256} protectedWorkspace={protectedWorkspace}
      references={faceReferences} onSave={onSaveFaces} disabled={busy || loading || !!error}/>
    </Suspense>
    {!sourceToken && <div className="soc-photo-help" role="status">
      <LockKeyhole size={18} aria-hidden="true"/>
      <p>{sourceSha256
        ? "Connect this profile’s original ZIP to browse all supported photos. Offline verifies the file and disconnects it when you lock or switch profiles."
        : legacyMediaHelp}</p>
    </div>}
    {error && <div className="soc-photo-index-error" role="alert">
      <Info size={19} aria-hidden="true"/>
      <p><strong>Photograph directory unavailable.</strong> {error}
        Your original ZIP has not been changed.</p>
      <button type="button" onClick={() => setRetry(value => value + 1)}>
        <RefreshCw size={16} aria-hidden="true"/> Try again
      </button>
    </div>}
    {loading && <div className="soc-photo-index-loading" role="status" aria-live="polite">
      Reading this page's image filenames from the local ZIP…
    </div>}
    {!loading && !error && total === 0
      ? <EmptyState icon={Images} title={folder !== undefined || query ? "No photos match these filters" : report.totalFiles ? "No previewable photos found" : "Your photos will appear here"}>
          {folder !== undefined || query ? "Clear the search or choose All folders." : sourceToken ? "No photos in this ZIP meet the preview limits." :
            "Only the saved file inventory is visible until you connect the original ZIP."}
        </EmptyState>
      : null}
    {!error && total > 0 && <>
      <div ref={galleryRef} className="soc-photo-grid" aria-busy={loading}>
        {rows.map((entry, index) => <article className="soc-photo-card"
          key={entry.zipIndex ?? entry.path}>
          <button type="button" className="soc-photo-open"
            disabled={!sourceToken || !current}
            aria-label={"View archived photo " + fileName(entry.path) + " full size"}
            onClick={() => openPhoto(index)}>
            <ArchivePhoto galleryTile sourceToken={sourceToken} member={entry.path} zipIndex={entry.zipIndex}
              caption={fileName(entry.path)}/>
          </button>
        </article>)}
      </div>
      <div className="soc-photo-pager" role="group" aria-label="Photograph gallery navigation">
        <button type="button" disabled={loading || requestedPage === 0}
          onClick={() => changePage(requestedPage - 1)}>
          <ChevronLeft size={18} aria-hidden="true"/> Previous
        </button>
        <span role="status">
          Page {formatNumber(requestedPage + 1)} of {formatNumber(totalPages)}
          <small>Photos {formatNumber(Math.min(total, requestedPage * GALLERY_PAGE_SIZE + 1))}–{
            formatNumber(Math.min(total, (requestedPage + 1) * GALLERY_PAGE_SIZE))
          } of {formatNumber(total)}</small>
        </span>
        <button type="button" disabled={loading || requestedPage + 1 >= totalPages}
          onClick={() => changePage(requestedPage + 1)}>
          Next <ChevronRight size={18} aria-hidden="true"/>
        </button>
      </div>
    </>}
    {sourceToken && viewerIndex !== null && <PhotoViewer
      entry={selected} index={viewerIndex} total={total} loading={loading}
      sourceToken={sourceToken} onClose={closeViewer} onNavigate={navigatePhoto}/>}
    <p className="soc-soft-caption"><Info size={15} aria-hidden="true"/>
      Photo filenames are indexed in memory while the gallery is open. Each page shows up to {GALLERY_PAGE_SIZE} photo
      records, and image bytes are loaded separately. HEIC and HEIF previews support up to 16 MiB and 50 megapixels with Windows HEIF and HEVC support. JPEG, PNG, GIF and WebP support up to 4 MiB and 25 megapixels. A matching MOV in the same folder marks a possible Live Photo.
      Open a photo to see it at full size or play its animation. Listing an archive does not cryptographically verify its identity.
    </p>
  </>;
}
