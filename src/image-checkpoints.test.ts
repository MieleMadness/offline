import { describe, expect, it, vi } from "vitest";
import { rankLocalPhotoMatches } from "./embedded-photo-search";
import {
  packImageVector, unpackImageVector, validateImageIndex, type ImageIndex,
} from "./image-checkpoints";

const revision = "mediapipe:1.2.2:" + "a".repeat(64);
const sourceSha256 = "b".repeat(64);
const entries = Array.from({length: 8}, (_, i) => ({zipIndex: i + 10, path: "fictional/" + i + ".png", kind: "png"}));
const vector = (x: number, y: number) => [x, y, ...Array(766).fill(0)];

function fixture(index?: ImageIndex) {
  const reads: number[] = [];
  const writes: ImageIndex[] = [];
  const state = { closed: false, pauseAt: Infinity, members: entries };
  const options = {
    token: "temporary-handle", query: "horizontal",
    shouldStop: () => state.closed, progress: vi.fn(),
    list: async <T>() => ({entries: state.members, total: state.members.length, offset: 0} as T),
    read: async <T>(_cmd: string, args: Record<string, unknown>) => {
      const id = Number(args.index);
      reads.push(id);
      if (id === 12) throw Error("The image header is damaged");
      return {mime: "image/png", data: btoa(String.fromCharCode(id).repeat(20))} as T;
    },
    embedText: async (query: string) => query === "horizontal" ? vector(1, 0) : vector(0, 1),
    embedImage: async (bytes: Uint8Array) => {
      if (bytes[0] === 13) throw Error("Failed to decode image");
      return bytes[0] === 10 ? vector(1, 0.003) : bytes[0] === 11 ? vector(1, 0.001) : vector(0, 1);
    },
    recovery: {
      index, revision, sourceSha256,
      pause: () => reads.length >= state.pauseAt,
      save: async (value: ImageIndex) => { writes.push(value); },
    },
  };
  return {options, state, reads, writes};
}

async function partial() {
  const f = fixture();
  f.state.pauseAt = 4;
  expect((await rankLocalPhotoMatches(f.options)).matches).toEqual([]);
  expect(f.writes.map(w => w.slots.length)).toEqual([1, 4]);
  return structuredClone(f.writes.at(-1)!);
}

describe("encrypted preview image checkpoints", () => {
  it("resumes beyond two skips and preserves close rankings for different queries", async () => {
    const index = await partial();
    expect(index.slots.slice(2)).toEqual([null, null]);
    expect(JSON.stringify(index)).not.toMatch(/temporary-handle|horizontal|fictional|image\/png/);
    const f = fixture(index);
    f.options.token = "another-handle";
    const resumed = await rankLocalPhotoMatches(f.options);
    expect(f.reads).toEqual([14, 15, 16, 17]);
    expect(resumed.skipped).toBe(2);
    expect(resumed.matches[0]?.id).toBe(entries[1]!.path);
    expect(resumed).toEqual(await rankLocalPhotoMatches(fixture().options));
    const second = fixture(f.writes.at(-1));
    second.options.query = "vertical";
    const result = await rankLocalPhotoMatches(second.options);
    expect(result.matches[0]?.id).toBe(entries[4]!.path);
    expect(second.reads).toEqual([]);
    expect(second.writes).toEqual([]);
    expect(index.slots).toHaveLength(4);
  });

  it.each(["source", "model", "order", "path", "position", "total"])("rebuilds on changed %s", async change => {
    const f = fixture(await partial());
    if (change === "source") f.options.recovery.sourceSha256 = "e".repeat(64);
    if (change === "model") f.options.recovery.revision = revision.replace("1.2.2", "1.2.3");
    if (change === "order") f.state.members = [...entries].reverse();
    if (change === "path") f.state.members = entries.map(e => ({...e, path: "other/" + e.path}));
    if (change === "position") f.state.members = entries.map(e => ({...e, zipIndex: e.zipIndex + 30}));
    if (change === "total") f.state.members = entries.slice(0, 7);
    await rankLocalPhotoMatches(f.options);
    expect(f.reads).toEqual(f.state.members.map(item => item.zipIndex));
  });

  it("discards a late model reply after a profile closes", async () => {
    const f = fixture(await partial());
    f.options.embedImage = async () => { f.state.closed = true; return vector(1, 0); };
    expect((await rankLocalPhotoMatches(f.options)).matches).toEqual([]);
    expect(f.writes).toEqual([]);
  });

  it("preserves the last durable checkpoint on storage failure", async () => {
    const index = await partial();
    const f = fixture(index);
    f.options.recovery.save = async () => { throw Error("storage full"); };
    await expect(rankLocalPhotoMatches(f.options)).rejects.toThrow("storage full");
    expect(index.slots).toHaveLength(4);
  });

  it("requires a live listing even when the cache is complete", async () => {
    const initial = fixture();
    await rankLocalPhotoMatches(initial.options);
    const f = fixture(initial.writes.at(-1));
    f.options.list = async () => { throw Error("closed"); };
    await expect(rankLocalPhotoMatches(f.options)).rejects.toThrow("closed");
    expect(f.reads).toEqual([]);
  });

  it("rejects ambiguous identities and inconsistent pages", async () => {
    const f = fixture();
    f.state.members = [entries[0]!, entries[0]!];
    await expect(rankLocalPhotoMatches(f.options)).rejects.toThrow(/ambiguous/);
    f.options.list = async <T>() => ({entries: [], total: 8, offset: 0} as T);
    await expect(rankLocalPhotoMatches(f.options)).rejects.toThrow(/inconsistent/);
    expect(f.writes).toEqual([]);
  });

  it("rejects invalid or oversized records before reuse", async () => {
    const good = await partial();
    const bad = new DataView(new ArrayBuffer(3072));
    bad.setFloat32(0, NaN, true);
    for (const patch of [{version: 2}, {selectionSha256: "x"}, {sourceSha256: "a".repeat(64)},
      {modelRevision: "other"}, {total: 25}, {total: 3}, {slots: []}, {slots: [1]},
      {slots: ["A".repeat(4096)]}, {slots: ["/".repeat(4097)]}, {token: "do not persist"},
      {slots: [btoa(String.fromCharCode(...new Uint8Array(bad.buffer)))]}]) {
      expect(() => validateImageIndex({...good, ...patch}, sourceSha256)).toThrow();
    }
    expect(() => validateImageIndex(good, undefined)).toThrow();
    expect(() => packImageVector(vector(0, 0))).toThrow();
    expect(() => packImageVector(vector(1, Number.MAX_VALUE))).toThrow();
    expect(() => packImageVector([1, 2])).toThrow();
    const exact = vector(1, Math.fround(0.001));
    expect(unpackImageVector(packImageVector(exact))).toEqual(exact);
  });
});
