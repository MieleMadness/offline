import type { ImportedArchive } from "./social-model";
import { validIndex, type TextChunk, type TextIndex } from "./text-index";

export interface ImageCheckpoint {
  version: 1;
  hash: string;
  revision: string;
  vision: string;
  position: number;
  total: number;
  sourceName: string;
  records: TextChunk[];
  vectors: string[];
  dimensions: number;
  skipped: number;
}
export interface IndexCheckpoint {
  text?: TextIndex;
  images?: ImageCheckpoint;
}
export interface CheckpointUpdate {
  text?: TextIndex | null;
  images?: ImageCheckpoint | null;
}

export function applyCheckpoint(archive: ImportedArchive, patch: CheckpointUpdate): ImportedArchive {
  const checkpoint = { ...archive.indexCheckpoint };
  if (patch.text === null) delete checkpoint.text;
  else if (patch.text) checkpoint.text = { ...patch.text, vectors: [...patch.text.vectors] };
  if (patch.images === null) delete checkpoint.images;
  else if (patch.images) checkpoint.images = {
    ...patch.images, records: patch.images.records.map(record => ({ ...record })), vectors: [...patch.images.vectors],
  };
  return { ...archive, indexCheckpoint: Object.keys(checkpoint).length ? checkpoint : undefined };
}

export function validImageCheckpoint(
  checkpoint: ImageCheckpoint | null | undefined,
  source: { hash: string; entries: { index: number; path: string }[]; excluded: number },
  revision: string, vision: string,
): checkpoint is ImageCheckpoint {
  if (!checkpoint || checkpoint.version !== 1 || checkpoint.hash !== source.hash ||
      checkpoint.revision !== revision || checkpoint.vision !== vision || checkpoint.total !== source.entries.length ||
      !Number.isInteger(checkpoint.position) || checkpoint.position < 0 || checkpoint.position > checkpoint.total ||
      !Number.isInteger(checkpoint.skipped) || checkpoint.skipped < source.excluded ||
      !Array.isArray(checkpoint.records) || !Array.isArray(checkpoint.vectors) ||
      checkpoint.records.length !== checkpoint.vectors.length ||
      checkpoint.records.length + checkpoint.skipped - source.excluded !== checkpoint.position) return false;
  const expected = new Map(source.entries.slice(0, checkpoint.position).map(entry => [String(entry.index), entry.path]));
  const seen = new Set<string>();
  if (!checkpoint.records.every(record => {
    if (!record || typeof record.id !== "string" || typeof record.source !== "string" ||
        !expected.has(record.id) || expected.get(record.id) !== record.source || seen.has(record.id) ||
        typeof record.text !== "string" || !record.text.trim() || Array.from(record.text).length > 450) return false;
    seen.add(record.id);
    return true;
  })) return false;
  return validIndex({ version: 1, modelRevision: revision, fingerprint: "checkpoint",
    dimensions: checkpoint.dimensions, vectors: checkpoint.vectors },
    "checkpoint", revision, checkpoint.records.length, true);
}
