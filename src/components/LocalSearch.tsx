import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import ImagePreview from "./ImagePreview";
import type { TextChunk } from "../text-index";
import { validImageCheckpoint, type CheckpointUpdate, type ImageCheckpoint } from "../index-checkpoints";
import type { ImageIndex } from "../image-index";
import type { ImportedArchive } from "../social-model";
import { fingerprint, packVector, searchIndex, textChunks, validIndex, type TextIndex } from "../text-index";

interface Match { id: string; reason: string; recordId?: string }
interface SearchStatus { textReady: boolean; imagesReady: boolean }
interface EmbeddingBatch { modelRevision: string; vectors: number[][] }

interface ImageSource { hash: string; name: string; excluded: number; entries: { index: number; path: string }[] }
type ImageWork = ImageCheckpoint;

export default function LocalSearch({ archive, onSaveIndex, onSaveImages, onCheckpoint, persistent }: {
  persistent: boolean; onCheckpoint: (checkpoint: CheckpointUpdate) => Promise<void>;
  archive: ImportedArchive; onSaveIndex: (index: TextIndex) => Promise<void>; onSaveImages: (index: ImageIndex) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Match[]>([]);
  const [imageResults, setImageResults] = useState(false);
  const [preview, setPreview] = useState<TextChunk | null>(null);
  const attachedImagePath = useRef<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [status, setStatus] = useState<SearchStatus | null>(null);
  const chunks = useMemo(() => textChunks(archive), [archive.social]);
  const restoredText = archive.indexCheckpoint?.text ?? archive.textIndex;
  const [completed, setCompleted] = useState(Array.isArray(restoredText?.vectors) ? restoredText.vectors.length : 0);
  const [imageProgress, setImageProgress] = useState("");
  const imageWork = useRef<ImageWork | null>(archive.indexCheckpoint?.images ?? null);
  const savedImages = useRef(archive.imageIndex);
  const textSavedAt = useRef(0);
  const imageSavedAt = useRef(0);
  const textSavedCount = useRef(archive.indexCheckpoint?.text?.vectors.length ?? 0);
  const imageSavedCount = useRef(archive.indexCheckpoint?.images?.position ?? 0);
  const alive = useRef(true);
  const pending = useRef(false);
  const cancelled = useRef(false);
  const cache = useRef<TextIndex | undefined>(restoredText);

  useEffect(() => {
    alive.current = true;
    invoke<SearchStatus>("ai_search_status").then(value => {
      if (alive.current) setStatus(value);
    }).catch(() => {
      if (alive.current) setError("Start Ollama, then check the search models.");
    });
    return () => { alive.current = false; cancelled.current = true; };
  }, []);

  function start(message: string) {
    if (pending.current) return false;
    pending.current = true;
    cancelled.current = false;
    setBusy(message);
    setError("");
    return true;
  }
  function finish() {
    pending.current = false;
    if (alive.current) setBusy("");
  }
  function stopped() { return cancelled.current || !alive.current; }

  async function checkModels() {
    try {
      const value = await invoke<SearchStatus>("ai_search_status");
      if (alive.current) { setStatus(value); setError(""); }
    } catch {
      if (alive.current) setError("Start Ollama, then check the search models.");
    }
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

  async function buildIndex() {
    if (!start("Indexing text…")) return;
    setResults([]);
    try {
      const revision = await invoke<string>("ai_text_model_revision");
      const hash = await fingerprint(chunks);
      if (stopped()) return;
      if (!validIndex(cache.current, hash, revision, chunks.length, true)) {
        cache.current = { version: 1, modelRevision: revision, fingerprint: hash, dimensions: 0, vectors: [] };
        setCompleted(0);
        textSavedAt.current = 0;
        textSavedCount.current = 0;
      }
      const index = { ...cache.current!, vectors: [...cache.current!.vectors] };
      cache.current = index;
      setCompleted(index.vectors.length);
      for (let offset = index.vectors.length; offset < chunks.length; offset += 16) {
        if (stopped()) return;
        const batch = await invoke<EmbeddingBatch>("ai_embed_texts", {
          texts: chunks.slice(offset, offset + 16).map(chunk => chunk.text), query: false,
        });
        if (stopped()) return;
        if (batch.modelRevision !== revision || (index.dimensions && batch.vectors[0]?.length !== index.dimensions)) {
          throw new Error("The model changed. Build the text index again.");
        }
        const packed = batch.vectors.map(packVector);
        index.dimensions = batch.vectors[0]!.length;
        index.vectors.push(...packed);
        if (!textSavedAt.current || performance.now() - textSavedAt.current >= 60_000) {
          await onCheckpoint({ text: index });
          textSavedAt.current = performance.now();
          textSavedCount.current = index.vectors.length;
        }
        if (stopped()) return;
        setCompleted(index.vectors.length);
      }
      if (!stopped()) {
        setBusy("Saving text index…");
        await onSaveIndex(index);
        textSavedCount.current = index.vectors.length;
        textSavedAt.current = performance.now();
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message :
        typeof cause === "string" ? cause : "Indexing failed. Build again to resume completed batches.");
    } finally {
      if (alive.current && cancelled.current && cache.current && cache.current.vectors.length > textSavedCount.current) {
        setBusy("Saving checkpoint…");
        try {
          await onCheckpoint({ text: cache.current });
          textSavedAt.current = performance.now();
          textSavedCount.current = cache.current.vectors.length;
        } catch {
          if (alive.current) setError("The latest checkpoint could not be saved. The previous saved checkpoint is retained.");
        }
      }
      finish();
    }
  }

  async function buildImages() {
    if (!start("Selecting image ZIP…")) return;
    setResults([]);
    try {
      const path = await open({ multiple: false, filters: [{ name: "Workspace images", extensions: ["zip"] }] });
      if (typeof path !== "string" || stopped()) return;
      setBusy("Scanning image ZIP…");
      const source = await invoke<ImageSource>("ai_image_source", { path });
      const revision = await invoke<string>("ai_text_model_revision");
      const vision = await invoke<string>("ai_image_model_revision");
      if (stopped()) return;
      if (!validImageCheckpoint(imageWork.current, source, revision, vision)) {
        imageWork.current = { version: 1, hash: source.hash, revision, vision, position: 0, total: source.entries.length, sourceName: source.name, records: [],
          vectors: [], dimensions: 0, skipped: source.excluded };
        imageSavedAt.current = 0;
        imageSavedCount.current = 0;
      }
      const work = { ...imageWork.current!, records: [...imageWork.current!.records], vectors: [...imageWork.current!.vectors] };
      imageWork.current = work;
      setBusy("Indexing images…");
      for (; work.position < source.entries.length;) {
        if (stopped()) return;
        const entry = source.entries[work.position]!;
        const result = await invoke<{ caption: string | null; modelRevision: string }>("ai_caption_member", {
          path, index: entry.index, expectedPath: entry.path,
        });
        if (stopped()) return;
        if (result.modelRevision !== vision) throw new Error("The image model changed. Build the index again.");
        await invoke("ai_verify_image_source", { path, hash: source.hash });
        if (stopped()) return;
        if (result.caption) {
          const batch = await invoke<EmbeddingBatch>("ai_embed_texts", { texts: [result.caption], query: false });
          if (stopped()) return;
          if (batch.modelRevision !== revision || (work.dimensions && work.dimensions !== batch.vectors[0]!.length)) {
            throw new Error("The text model changed. Build the image index again.");
          }
          work.vectors.push(packVector(batch.vectors[0]!));
          work.dimensions = batch.vectors[0]!.length;
          work.records.push({ id: String(entry.index), source: entry.path, text: result.caption });
        } else { work.skipped++; }
        work.position++;
        if (!imageSavedAt.current || performance.now() - imageSavedAt.current >= 60_000) {
          await onCheckpoint({ images: work });
          imageSavedAt.current = performance.now();
          imageSavedCount.current = work.position;
        }
        if (stopped()) return;
        setImageProgress(work.position + " of " + source.entries.length + " candidate images processed · " + work.skipped + " skipped");
      }
      if (stopped()) return;
      setBusy("Verifying and saving image index…");
      await invoke("ai_verify_image_source", { path, hash: source.hash });
      if (stopped()) return;
      const imageIndex: ImageIndex = { version: 1, sourceHash: source.hash, sourceName: source.name,
        visionRevision: vision, records: work.records, skipped: work.skipped,
        index: { version: 1, fingerprint: await fingerprint(work.records), modelRevision: revision,
          dimensions: work.dimensions, vectors: work.vectors } };
      await onSaveImages(imageIndex);
      imageSavedCount.current = work.position;
      imageSavedAt.current = performance.now();
      if (alive.current) { savedImages.current = imageIndex; attachedImagePath.current = path; }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message :
        typeof cause === "string" ? cause : "Image indexing failed. Resume to retry.");
    } finally {
      if (alive.current && cancelled.current && imageWork.current && imageWork.current.position > imageSavedCount.current) {
        setBusy("Saving checkpoint…");
        try {
          await onCheckpoint({ images: imageWork.current });
          imageSavedAt.current = performance.now();
          imageSavedCount.current = imageWork.current.position;
        } catch {
          if (alive.current) setError("The latest checkpoint could not be saved. The previous saved checkpoint is retained.");
        }
      }
      finish();
    }
  }

  async function search(images: boolean) {
    if (!query.trim() || !start("Searching on this computer…")) return;
    setResults([]);
    try {
      let matches: Match[];
      if (images) {
        const imageIndex = savedImages.current;
        if (!imageIndex || imageIndex.version !== 1 || !Array.isArray(imageIndex.records) || !imageIndex.records.length) throw new Error("Build this workspace’s image index first.");
        const revision = await invoke<string>("ai_text_model_revision");
        const vision = await invoke<string>("ai_image_model_revision");
        const hash = await fingerprint(imageIndex.records);
        if (vision !== imageIndex.visionRevision || !validIndex(imageIndex.index, hash, revision, imageIndex.records.length)) {
          throw new Error("The image search models changed. Rebuild the image index.");
        }
        const batch = await invoke<EmbeddingBatch>("ai_embed_texts", { texts: [query], query: true });
        if (stopped()) return;
        if (batch.modelRevision !== revision) throw new Error("The text model changed. Rebuild the image index.");
        matches = await searchIndex(imageIndex.index, imageIndex.records, batch.vectors[0]!, stopped);
      } else {
        const revision = await invoke<string>("ai_text_model_revision");
        const hash = await fingerprint(chunks);
        if (stopped()) return;
        if (!validIndex(cache.current, hash, revision, chunks.length)) {
          throw new Error("Build this workspace’s text index before searching. The archive or model may have changed.");
        }
        const batch = await invoke<EmbeddingBatch>("ai_embed_texts", { texts: [query], query: true });
        if (stopped()) return;
        if (batch.modelRevision !== revision || batch.vectors[0]?.length !== cache.current!.dimensions) {
          throw new Error("The search model changed. Build the index again.");
        }
        matches = await searchIndex(cache.current!, chunks, batch.vectors[0]!, stopped);
      }
      if (!stopped()) {
        setImageResults(images);
        setResults(matches);
        if (!matches.length) setError("No readable text or supported images were found.");
      }
    } catch (cause) {
      if (alive.current) setError(cause instanceof Error ? cause.message :
        typeof cause === "string" ? cause : "Local AI search failed.");
    } finally { finish(); }
  }

  const disabled = !!busy;
  return <details className="soc-local-search">
    <summary>Local AI search</summary>
    <p>Index all imported posts, messages and account records in this workspace, then search by meaning.
      Saved workspaces keep their index encrypted with the archive. Session indexes stay in memory.
      Build an image index from a selected ZIP to search all supported JPEG/PNG images (4 MiB and 25 megapixels each).
      Results may include unrelated items. AI-generated image descriptions can be inaccurate.</p>
    {(!status?.textReady || !status?.imagesReady) && <div className="soc-search-setup">
      <p>Install Ollama first. Download each search model once. Archive contents stay on this computer.</p>
      {!status?.textReady && <button type="button" disabled={disabled} onClick={() => install(false)}>Download text model · 622 MB</button>}
      {!status?.imagesReady && <button type="button" disabled={disabled} onClick={() => install(true)}>Download image model · 1.7 GB</button>}
      <button type="button" disabled={disabled} onClick={checkModels}>Check models</button>
    </div>}
    <div className="soc-search-actions">
      <button type="button" disabled={disabled || !status?.textReady || !chunks.length} onClick={buildIndex}>
        Build or resume text index
      </button>
      {busy === "Indexing text…" && <button type="button" onClick={() => {
        cancelled.current = true; setBusy("Stopping after the current batch…");
      }}>Stop indexing</button>}
    </div>
    <p role="status">{completed} of {chunks.length} text sections indexed.</p>
    <p>{persistent ? "Encrypted checkpoints autosave about once a minute and when you stop indexing." :
      "Save this workspace with a PIN or passphrase to keep indexing checkpoints after restart."}</p>
    {archive.indexCheckpoint && <p role="status">{persistent ? "Checkpoint saved" : "Session checkpoint"} · {archive.indexCheckpoint.text?.vectors.length ?? 0} text sections · {archive.indexCheckpoint.images?.position ?? 0} images{archive.indexCheckpoint.images && " from " + archive.indexCheckpoint.images.sourceName}</p>}
    <div className="soc-search-actions">
      <button type="button" disabled={disabled || !status?.textReady || !status?.imagesReady} onClick={buildImages}>Build or resume image index</button>
      {busy === "Indexing images…" && <button type="button" onClick={() => {
        cancelled.current = true; setBusy("Stopping after the current image…");
      }}>Stop image indexing</button>}
    </div>
    <p>{savedImages.current ? savedImages.current.records.length + " indexed images from " + savedImages.current.sourceName : "No saved image index."}</p>
    {imageProgress && <p role="status">{imageProgress}</p>}
    <label>Describe what to find
      <input value={query} maxLength={250} disabled={disabled} onChange={e => setQuery(e.target.value)}/>
    </label>
    <div className="soc-search-actions">
      <button type="button" disabled={disabled || !query.trim() || !status?.textReady || !chunks.length || completed !== chunks.length}
        onClick={() => search(false)}>Search text</button>
      <button type="button" disabled={disabled || !query.trim() || !status?.textReady || !status?.imagesReady || !savedImages.current?.records.length}
        onClick={() => search(true)}>Search images</button>
    </div>
    {busy && <p role="status">{busy}</p>}
    {error && <p role="status">{error}</p>}
    <ol className="soc-search-results">{results.map((match, i) =>
      <li key={i}><strong>{match.id}</strong><p>{match.reason}</p>
        {imageResults && match.recordId && <button type="button" onClick={() => {
          const record = savedImages.current?.records.find(record => record.id === match.recordId);
          if (record) setPreview(record);
        }}>Open image</button>}
      </li>)}</ol>
    {preview && savedImages.current && <ImagePreview record={preview}
      sourceHash={savedImages.current.sourceHash} sourceName={savedImages.current.sourceName}
      attachedPath={attachedImagePath.current} onAttach={path => { attachedImagePath.current = path; }}
      onClose={() => setPreview(null)}/>}
  </details>;
}
