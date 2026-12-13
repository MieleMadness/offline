import type { ImportedArchive } from "./social-model";
import {
  fingerprint, MAX_INDEX_SECTIONS, MAX_INDEX_STORAGE_BYTES, packVector,
  type TextChunk, type TextIndex, validIndex, validateStoredTextIndex,
} from "./text-index";

// The vault authenticates the entire archive against the owner and epoch.
// Never persist a path, a connection token, a key or a separate plaintext cursor.
export interface TextCheckpoint {
  version: 1;
  sourceSha256: string;
  total: number;
  index: TextIndex;
}

export type SaveIndex = (archive: ImportedArchive) => Promise<void>;

function size(index?: TextIndex): number {
  return index ? index.vectors.length * Math.ceil(index.dimensions / 3) * 4 : 0;
}

export function validateTextIndexes(complete: unknown, partial: unknown, source: unknown) {
  if (complete !== undefined) validateStoredTextIndex(complete);
  if (partial === undefined) return;
  const saved = partial as TextCheckpoint;
  if (!saved || saved.version !== 1 || typeof source !== "string" || saved.sourceSha256 !== source ||
      !/^[a-f0-9]{64}$/.test(source) || !Number.isInteger(saved.total) ||
      saved.total < 2 || saved.total > MAX_INDEX_SECTIONS) {
    throw new Error("Invalid text index checkpoint or original ZIP fingerprint.");
  }
  validateStoredTextIndex(saved.index);
  if (saved.index.vectors.length >= saved.total ||
      size(complete as TextIndex | undefined) + size(saved.index) > MAX_INDEX_STORAGE_BYTES) {
    throw new Error("Invalid checkpoint position or combined text index size.");
  }
}

interface Build {
  archive: ImportedArchive;
  chunks: TextChunk[];
  revision: string;
  embed: (texts: string[]) => Promise<{modelRevision: string; vectors: number[][]}>;
  save: SaveIndex;
  active: () => boolean;
  pause: () => boolean;
  progress: (done: number) => void;
  now?: () => number;
}

export async function buildTextIndex({
  archive, chunks, revision, embed, save, active, pause, progress, now = () => performance.now(),
}: Build) {
  const total = chunks.length;
  if (!total || total > MAX_INDEX_SECTIONS || !revision.trim() || revision.length > 200) {
    throw new Error("Check the local model and the number of text sections before indexing.");
  }
  const hash = await fingerprint(chunks);
  if (!active()) return;
  const { textCheckpoint: saved, sourceSha256, textIndex } = archive;
  if (validIndex(textIndex, hash, revision, total)) {
    progress(total);
    return "current";
  }
  const resume = saved?.version === 1 && sourceSha256 && saved.sourceSha256 === sourceSha256 &&
    saved.total === total && validIndex(saved.index, hash, revision, total, true) &&
    saved.index.vectors.length < total;
  const index: TextIndex = resume
    ? { ...saved.index, vectors: [...saved.index.vectors] }
    : { version: 1, fingerprint: hash, modelRevision: revision, dimensions: 0, vectors: [] };
  // Validate existing vectors once. Each new batch is checked before it is packed.
  if (textIndex) validateStoredTextIndex(textIndex);
  let committed = index.vectors.length;
  let lastSave = now();
  progress(committed);

  async function commit() {
    if (!active() || index.vectors.length === committed) return;
    const copy = { ...index, vectors: [...index.vectors] };
    const next = { ...archive };
    if (copy.vectors.length === total) {
      next.textIndex = copy;
      delete next.textCheckpoint;
    } else if (sourceSha256 && /^[a-f0-9]{64}$/.test(sourceSha256)) {
      next.textCheckpoint = { version: 1, sourceSha256, total, index: copy };
    } else {
      return; // Legacy previews can still build a complete index.
    }
    await save(next);
    committed = copy.vectors.length;
    lastSave = now();
  }

  while (active() && !pause() && index.vectors.length < total) {
    const texts = chunks.slice(index.vectors.length, index.vectors.length + 16).map(chunk => chunk.text);
    const batch = await embed(texts);
    if (!active()) return;
    const dimensions = index.dimensions || batch.vectors[0]?.length;
    if (batch.modelRevision !== revision || batch.vectors.length !== texts.length ||
        !dimensions || dimensions > 4096 ||
        !batch.vectors.every(vector => Array.isArray(vector) && vector.length === dimensions)) {
      throw new Error("The local model changed or returned an incomplete batch. Check the model and retry.");
    }
    // Validate the entire batch before advancing. Never mutate a saved vector array.
    const packed = batch.vectors.map(packVector);
    index.dimensions = dimensions;
    index.vectors.push(...packed);
    const done = index.vectors.length;
    if (size(index) + (done === total ? 0 : size(textIndex)) > MAX_INDEX_STORAGE_BYTES) {
      throw new Error("The text indexes exceed the shared 48 MiB limit. Use keyword search or a smaller model.");
    }
    progress(done);
    if (!committed || done - committed >= 256 || now() - lastSave >= 60_000) await commit();
  }
  // Pause drains the current batch. Lock or unmount invalidates the writer instead.
  await commit();
}
