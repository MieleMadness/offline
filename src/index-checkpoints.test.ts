import { describe, expect, it } from "vitest";
import { applyCheckpoint, validImageCheckpoint, type ImageCheckpoint } from "./index-checkpoints";
import type { ImportedArchive } from "./social-model";
import { packVector } from "./text-index";

const source = { hash: "source-hash", excluded: 1,
  entries: [{ index: 1, path: "photos/red.png" }, { index: 2, path: "photos/blue.png" }] };
const partial: ImageCheckpoint = { version: 1, hash: source.hash, revision: "text-model",
  vision: "vision-model", position: 1, total: 2, sourceName: "synthetic.zip",
  records: [{ id: "1", source: "photos/red.png", text: "Red square" }],
  vectors: [packVector([1, 0])], dimensions: 2, skipped: 1 };

describe("index checkpoint recovery", () => {
  it("rejects source, model, progress and record mismatches", () => {
    expect(validImageCheckpoint(partial, source, "text-model", "vision-model")).toBe(true);
    expect(validImageCheckpoint(partial, { ...source, hash: "other" }, "text-model", "vision-model")).toBe(false);
    expect(validImageCheckpoint(partial, source, "new-text-model", "vision-model")).toBe(false);
    expect(validImageCheckpoint(partial, source, "text-model", "new-vision-model")).toBe(false);
    expect(validImageCheckpoint({ ...partial, position: 3 }, source, "text-model", "vision-model")).toBe(false);
    expect(validImageCheckpoint({ ...partial, records: [{ text: "Red square" } as typeof partial.records[number]] }, source, "text-model", "vision-model")).toBe(false);
    expect(validImageCheckpoint({ ...partial, vectors: [] }, source, "text-model", "vision-model")).toBe(false);
    expect(validImageCheckpoint({ ...partial, records: [{ ...partial.records[0]!, id: "2" }] }, source, "text-model", "vision-model")).toBe(false);
  });

  it("snapshots progress independently and clears only the completed index checkpoint", () => {
    const text = { version: 1 as const, fingerprint: "source", modelRevision: "text-model",
      dimensions: 2, vectors: [packVector([1, 0])] };
    const original = {} as ImportedArchive;
    const imageWork = { ...partial, records: [...partial.records], vectors: [...partial.vectors] };
    const checkpointed = applyCheckpoint(original, { text, images: imageWork });
    text.vectors.push(packVector([0, 1]));
    imageWork.records.push({ id: "2", source: "photos/blue.png", text: "Blue circle" });
    imageWork.vectors.push(packVector([0, 1]));
    expect(checkpointed.indexCheckpoint!.text!.vectors).toHaveLength(1);
    expect(checkpointed.indexCheckpoint!.images!.records).toHaveLength(1);
    expect(original.indexCheckpoint).toBeUndefined();
    const finished = applyCheckpoint(checkpointed, { text: null });
    expect(finished.indexCheckpoint!.text).toBeUndefined();
    expect(finished.indexCheckpoint!.images).toEqual(checkpointed.indexCheckpoint!.images);
  });
});
