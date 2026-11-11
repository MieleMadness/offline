import type { TextChunk, TextIndex } from "./text-index";

export interface ImageIndex {
  version: 1;
  sourceHash: string;
  sourceName: string;
  visionRevision: string;
  records: TextChunk[];
  index: TextIndex;
  skipped: number;
}
