import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Eye, EyeOff, LockKeyhole } from "lucide-react";
import { isPrivateDataCategory } from "../data-privacy";
import type { ImportedArchive } from "../social-model";
import OfflineModelPack from "./OfflineModelPack";
import AiResultDetails, { type AiResultTarget } from "./AiResultDetails";
import { detectEmbeddedBundle, embeddedModelRevision, embedWithBundledModel, type EmbeddedBundle } from "../embedded-ai";
import { nativePhotosEnabled, searchNativePhotos } from "../native-photo-search";
import { MAX_EMBEDDED_PHOTOS, searchBundledPhotos } from "../embedded-photo-search";
import { fingerprint, searchIndex, textChunks, validIndex } from "../text-index";
import { buildTextIndex, type SaveIndex } from "../text-checkpoints";

interface Match { id: string; reason: string; categoryId?: string; target?: AiResultTarget }
interface SearchStatus { textReady: boolean; imagesReady: boolean }
interface EmbeddingBatch { modelRevision: string; vectors: number[][] }

export default function LocalSearch({ archive, sourceZip, onConnect, protectedPreview, createIndexWriter }: {
  onConnect: () => Promise<string | null>;
  archive: ImportedArchive; sourceZip: string | null; protectedPreview: boolean; createIndexWriter: () => SaveIndex;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Match[]>([]);
  const [showPrivate, setShowPrivate] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const [skippedPhotos, setSkippedPhotos] = useState(0);
  const [photoProgress, setPhotoProgress] = useState<{ done: number; total: number } | null>(null);
  const [nativePhotos, setNativePhotos] = useState(false);
  const photoOwner = useRef<string | null>(null);
  const [embedded, setEmbedded] = useState<EmbeddedBundle | null>(null);
  // Only the packaged model keeps resumable photo vectors.
  const savesPhotos = !nativePhotos && !!embedded && !!archive.sourceSha256;
  const photoIndex = savesPhotos && embedded && archive.imageIndex?.modelRevision === embeddedModelRevision(embedded)
    && archive.imageIndex.sourceSha256 === archive.sourceSha256 ? archive.imageIndex : undefined;
  const resumePhotos = photoIndex && photoIndex.slots.length < photoIndex.total;
  const prepared = useMemo(() => {
    try { return { chunks: textChunks(archive), error: "" }; }
    catch (cause) {
      return { chunks: [], error: cause instanceof Error ? cause.message :
        "This workspace cannot be indexed safely. Use regular keyword search." };
    }
  }, [archive.social]);
  const chunks = prepared.chunks;
  const [indexNotice, setIndexNotice] = useState("");
  const [processing, setProcessing] = useState<number | null>(null);
  const saved = archive.textCheckpoint?.index.vectors.length ?? 0;
  const complete = archive.textIndex?.vectors.length === chunks.length;
  const completed = processing ?? (saved || (complete ? chunks.length : 0));
  const alive = useRef(true);
  const pending = useRef(false);
  const cancelled = useRef(false);
  const photoAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    void checkModels();
    return () => { alive.current = false; cancelled.current = true; photoAbort.current?.abort(); };
  }, []);

  useEffect(() => {
    if (photoOwner.current && photoOwner.current !== sourceZip) {
      cancelled.current = true;
      photoAbort.current?.abort();
      photoOwner.current = null;
      setResults([]);
      setSkippedPhotos(0);
    }
  }, [sourceZip]);

  useEffect(() => { setSkippedPhotos(0); }, [query]);

  function start(message: string) {
    if (pending.current) return false;
    pending.current = true;
    cancelled.current = false;
    photoOwner.current = null;
    setPhotoProgress(null);
    setBusy(message);
    setSkippedPhotos(0);
    setError("");
    return true;
  }
  function finish() {
    photoAbort.current = null;
    pending.current = false;
    if (alive.current) { setPhotoProgress(null); setBusy(""); }
  }
  function stopped() { return cancelled.current || !alive.current; }

  async function checkModels() {
    const native = await nativePhotosEnabled().catch(() => false);
    if (!alive.current) return;
    setNativePhotos(native);
    try {
      const available = await detectEmbeddedBundle();
      if (!alive.current) return;
      if (available) {
        setEmbedded(available);
        // The bundled adapter supports both text and bounded JPEG/PNG
        // similarity. Actual Windows model loading is verified on use.
        setStatus({ textReady: true, imagesReady: true });
        setError("");
        return;
      }
      setEmbedded(null);
      const value = await invoke<SearchStatus>("ai_search_status");
      if (alive.current) { setStatus(value); setError(""); }
    } catch {
      if (alive.current) {
        if (native) {
          setStatus({ textReady: false, imagesReady: true });
          setError("");
        } else setError("The optional local AI runtime is unavailable. Keyword search still works.");
      }
    }
  }

  async function modelRevision() {
    return embedded ? embeddedModelRevision(embedded) : invoke<string>("ai_text_model_revision");
  }

  async function embedTexts(texts: string[], query: boolean): Promise<EmbeddingBatch> {
    return embedded ? embedWithBundledModel(embedded, texts, query)
      : invoke<EmbeddingBatch>("ai_embed_texts", { texts, query });
  }

  async function install(images: boolean) {
    if (!start(images ? "Downloading image model…" : "Downloading text model…")) return;
    try {
      await invoke("ai_install_search_model", { images });
      if (alive.current) await checkModels();
    } catch (cause) {
      if (alive.current) setError(typeof cause === "string" ? cause : "Download interrupted. Try again.");
    } finally { finish(); }
  }

  function clearResults() {
    setResults([]);
    setShowPrivate(false);
  }

  async function buildIndex() {
    if (!start("Indexing text…")) return;
    clearResults();
    setIndexNotice("");
    const save = createIndexWriter();
    try {
      const revision = await modelRevision();
      if (stopped()) return;
      const outcome = await buildTextIndex({
        archive, chunks, revision, save,
        active: () => alive.current,
        pause: () => cancelled.current,
        progress: done => {
          if (done === 0 && saved) setIndexNotice("The text, ZIP or model changed. Indexing from the beginning.");
          setProcessing(done);
        },
        embed: texts => embedTexts(texts, false),
      });
      if (alive.current && outcome === "current") {
        setIndexNotice(saved ? "This model already has a complete index. Switch back to the other model to resume." :
          "The index matches this text and model. You can search now.");
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message :
        typeof cause === "string" ? cause : "Indexing stopped. Retry from the last saved batch.");
    } finally {
      if (alive.current) setProcessing(null);
      finish();
    }
  }

  async function search(images: boolean) {
    if (!query.trim() || !start("Searching on this computer…")) return;
    clearResults();
    try {
      let matches: Match[];
      let skipped = 0;
      if (images) {
        const token = sourceZip ?? await onConnect();
        if (!token || stopped()) return;
        photoOwner.current = token;
        if (nativePhotos || embedded) {
          const progress = (done: number, total: number) => {
            if (!stopped()) {
              setPhotoProgress({ done, total });
              setBusy("Comparing local photos " + done + " of " + total + "…");
            }
          };
          let comparison;
          if (nativePhotos) {
            setBusy("Comparing local photos…");
            photoAbort.current = new AbortController();
            comparison = await searchNativePhotos(token, query, stopped, progress, photoAbort.current.signal);
          } else {
            const save = createIndexWriter();
            // Pausing saves the checked photos first. Without a source
            // fingerprint there is nothing to resume, so it stops instead.
            comparison = await searchBundledPhotos(embedded!, token, query,
              archive.sourceSha256 ? () => !alive.current : stopped, progress, archive.sourceSha256 ? {
                sourceSha256: archive.sourceSha256, index: archive.imageIndex,
                pause: () => cancelled.current,
                save: imageIndex => save({ ...archive, imageIndex }),
              } : undefined);
          }
          matches = comparison.matches;
          skipped = comparison.skipped;
        } else {
          matches = await invoke<Match[]>("ai_image_search", { query, token });
        }
      } else {
        const revision = await modelRevision();
        const hash = await fingerprint(chunks);
        if (stopped()) return;
        if (!validIndex(archive.textIndex, hash, revision, chunks.length)) {
          throw new Error("Build this workspace’s text index before searching. The archive or model may have changed.");
        }
        const batch = await embedTexts([query], true);
        if (stopped()) return;
        if (batch.modelRevision !== revision || batch.vectors[0]?.length !== archive.textIndex!.dimensions) {
          throw new Error("The search model changed. Build the index again.");
        }
        matches = await searchIndex(archive.textIndex!, chunks, batch.vectors[0]!, stopped);
      }
      if (!stopped()) {
        setResults(images ? matches.map<Match>(match => ({
          ...match, target: { kind: "photo", member: match.id },
        })) : matches);
        setSkippedPhotos(skipped);
        if (!matches.length) setError("No readable text or supported images were found.");
      }
    } catch (cause) {
      // A failed save while pausing must still be reported.
      if (images && savesPhotos ? alive.current : !stopped()) setError(cause instanceof Error ? cause.message :
        typeof cause === "string" ? cause : "Local AI search failed.");
    } finally { finish(); }
  }

  const disabled = !!busy;
  const textControls = <>
    <p>Index posts, messages and account records to search by meaning. Saved indexes are encrypted with the archive. Session indexes stay in memory.</p>
    {!embedded && (!status?.textReady || (!nativePhotos && !status?.imagesReady)) && <div className="soc-search-setup">
      {nativePhotos ? <p>Ollama is optional for text search.</p> : <p>No approved model is bundled in this development build. Optional semantic
        search currently uses locally installed Ollama. The future Complete installer
        will include a pinned MediaPipe runtime and model, with no first-run download.</p>}
      {!status?.textReady && <button type="button" disabled={disabled}
        onClick={() => install(false)}>Download EmbeddingGemma 2 for Ollama</button>}
      <button type="button" disabled={disabled} onClick={checkModels}>Check models</button>
    </div>}
    <div className="soc-index-progress">
      <div className="soc-index-count">
        <strong>Text index</strong>
        <span>{completed.toLocaleString()} of {chunks.length.toLocaleString()} sections</span>
      </div>
      <progress aria-label="Text sections indexed" value={completed} max={chunks.length || 1}/>
      <p role="status">{!archive.sourceSha256
        ? "This older preview needs the original ZIP imported again to save partial progress."
        : saved
          ? (protectedPreview ? "Saved and encrypted" : "Kept in this session") + " through section " +
            saved.toLocaleString() + ". Resume checks the original fingerprint, text and model."
          : complete ? (protectedPreview ? "Saved and encrypted." : "Ready for this session.")
          : protectedPreview ? "Pause to save your progress. Reopen this profile to continue."
          : "Progress stays in memory. Save an encrypted copy before closing Offline."}</p>
      <div className="soc-search-actions">
        {busy === "Indexing text…" || busy === "Pausing after this batch…" ?
          <button type="button" disabled={cancelled.current} onClick={() => {
            cancelled.current = true; setBusy("Pausing after this batch…");
          }}>{archive.sourceSha256 ? "Pause indexing" : "Stop indexing"}</button> :
          <button type="button" disabled={disabled || !status?.textReady || !chunks.length} onClick={buildIndex}>
            {saved ? "Resume text index" : complete ? "Check text index" : "Build text index"}
          </button>}
      </div>
    </div>
    {indexNotice && <p role="status">{indexNotice}</p>}
    {prepared.error && <p className="soc-search-index-warning" role="alert">{prepared.error}</p>}
  </>;
  return <details className="soc-local-search">
    <summary>Local AI search</summary>
    <p>Search photos in this profile’s verified ZIP. If prompted, select the original archive.
      {nativePhotos
        ? " This computer compares up to eight JPEG or PNG photos per search."
        : <> The embedded model compares up to {MAX_EMBEDDED_PHOTOS} JPEG or PNG photos. Ollama compares up to eight.</>}
      {" "}Each photo can be up to 4 MiB and 25 megapixels. Matches can be inaccurate.</p>
    {nativePhotos ? <p className="soc-ai-provider" role="status">
      <strong>Native photo search</strong> · Photos stay on this computer.
    </p> : embedded ? <p className="soc-ai-provider" role="status">
      Packaged MediaPipe / EmbeddingGemma 2 assets detected. Text and bounded photo
      similarity are configured to use the same local model, without Ollama or cloud
      inference. Windows model loading and hardware behavior are verified only when
      inference is attempted; this preview is not yet air-gap certified.
    </p> : null}
    {nativePhotos && !status?.textReady
      ? <details className="soc-text-setup"><summary>Set up optional text search</summary>{textControls}</details>
      : textControls}
    <label>Describe what to find
      <input value={query} maxLength={250} disabled={disabled} onChange={event => {
        setQuery(event.target.value);
        clearResults();
      }}/>
    </label>
    <div className="soc-search-actions">
      <button type="button" disabled={disabled || !query.trim() || !status?.textReady || !chunks.length || !complete}
        onClick={() => search(false)}>Search text</button>
      <button type="button" disabled={disabled || !query.trim() || (!nativePhotos && (!status?.textReady || !status?.imagesReady))}
        onClick={() => search(true)}>{resumePhotos ? "Resume photo search" : "Search images in ZIP"}</button>
    </div>
    {savesPhotos && <div className="soc-index-progress soc-photo-progress">
      <div className="soc-index-count">
        <strong>Photo index</strong>
        {photoIndex && <span>{photoIndex.slots.length} of {photoIndex.total} checked</span>}
      </div>
      {photoIndex && <progress aria-label="Photo positions saved" value={photoIndex.slots.length} max={photoIndex.total}/>}
      <p role="status">{photoIndex
        ? (protectedPreview ? "Saved and encrypted. " : "Kept in this session. ") +
          (resumePhotos ? "Enter any phrase to continue after the last checked photo." :
            "Ready for another search. The original ZIP must be connected.")
        : protectedPreview ? "Searching images saves progress in this encrypted profile. You can pause after a photo."
          : "Photo search progress stays in memory until you save an encrypted copy."}</p>
    </div>}
    {busy && <p role="status">{busy}</p>}
    {photoProgress && photoProgress.total > 0 && !savesPhotos && <progress aria-label="Photos compared"
      className="soc-photo-compare" max={photoProgress.total} value={photoProgress.done}/>}
    {(busy.startsWith("Comparing local photos") || busy === "Pausing after this photo…") && <button
      className="soc-ai-stop" type="button" disabled={cancelled.current} onClick={() => {
        cancelled.current = true;
        photoAbort.current?.abort();
        setBusy(savesPhotos ? "Pausing after this photo…" : "Stopping after the current local photo…");
      }}>{savesPhotos ? "Pause photo search" : "Stop photo comparison"}</button>}
    {error && <p role="status">{error}</p>}
    {skippedPhotos > 0 && <p role="status">Skipped {skippedPhotos} unsupported or unreadable {skippedPhotos === 1 ? "photo" : "photos"}.</p>}
    <LocalSearchResults archive={archive} sourceZip={sourceZip} matches={results} showPrivate={showPrivate}
      onTogglePrivate={() => setShowPrivate(value => !value)}/>
    <OfflineModelPack/>
  </details>;
}

export function LocalSearchResults({ archive, sourceZip, matches, showPrivate, onTogglePrivate }: {
  archive: ImportedArchive; sourceZip: string | null;
  matches: Match[]; showPrivate: boolean; onTogglePrivate: () => void;
}) {
  if (!matches.length) return null;
  const hasPrivateMatches = matches.some(match => isPrivateDataCategory(match.categoryId));
  return <>
    {hasPrivateMatches && <div className="soc-search-private">
      <LockKeyhole size={17} aria-hidden="true"/>
      <span role="status">{showPrivate
        ? "Private account data is visible in these AI results."
        : "Private account data is hidden in these AI results."}</span>
      <button type="button" onClick={onTogglePrivate}>
        {showPrivate ? <EyeOff size={15} aria-hidden="true"/> : <Eye size={15} aria-hidden="true"/>}
        {showPrivate ? "Hide private values" : "Show private values"}
      </button>
    </div>}
    <ol className="soc-search-results">{matches.map((match, index) => {
      const concealed = isPrivateDataCategory(match.categoryId) && !showPrivate;
      return <li key={index}>
        <strong>{concealed ? "Private data record" : match.id}</strong>
        <p>{concealed ? "Content and source hidden." : match.reason}</p>
        {!concealed && match.target && <AiResultDetails archive={archive} target={match.target} sourceZip={sourceZip}/>}
      </li>;
    })}</ol>
  </>;
}
