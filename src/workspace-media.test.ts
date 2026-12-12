import { describe, expect, it, vi } from "vitest";
import { WorkspaceMedia } from "./workspace-media";
import { WorkspaceOperations } from "./workspace-operations";
import type { ImportedArchive } from "./social-model";

const archive: ImportedArchive = {
  sourceSha256: "a".repeat(64),
  report: {
    archiveName: "synthetic.zip", formatHint: "ZIP", totalFiles: 1, totalUncompressedBytes: 20,
    displayedFiles: 1, entries: [{ path: "photos/a.png", bytes: 20, kind: "png", section: "photos" }],
    sections: [{ id: "photos", label: "Photos", count: 1, bytes: 20 }],
  },
  social: {
    posts: [], conversations: [], dataCategories: [], filesRead: 0, jsonFilesRead: 0,
    htmlFilesRead: 0, filesSkipped: 0, formatHint: "ZIP", warnings: [],
  },
};

function setup() {
  const operations = new WorkspaceOperations();
  const call = vi.fn().mockResolvedValue(undefined);
  const media = new WorkspaceMedia(call);
  const closed = () => call.mock.calls.filter(([name]) => name === "close_media_source")
    .map(([, args]) => args.token);
  return { operations, call, media, closed };
}

describe("media ownership in a single mounted workspace", () => {
  it("keeps the live connection during review and never saves the token in the preview", async () => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    call.mockResolvedValueOnce({ archive, token: "first" });
    const staged = await media.stage("first.zip", op);
    expect(staged.archive).toBe(archive);
    expect(staged).not.toHaveProperty("token");
    expect(staged.archive).not.toHaveProperty("token");
    expect(media.accept()).toBe("first");
    call.mockResolvedValueOnce({ archive, token: "declined" });
    await media.stage("second.zip", op);
    media.discard();
    expect(closed()).toEqual(["declined"]);
    call.mockResolvedValueOnce({ archive, token: "replacement" });
    await media.stage("third.zip", op);
    expect(media.accept()).toBe("replacement");
    expect(closed()).toEqual(["declined", "first"]);
    media.clear();
    media.clear();
    expect(closed()).toEqual(["declined", "first", "replacement"]);
  });

  it("closes unusable imports and requires a fingerprint for reconnect", async () => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    await expect(media.reconnect("older.zip", undefined, op)).rejects.toThrow(/re-import/);
    expect(call).not.toHaveBeenCalled();
    call.mockResolvedValueOnce({ archive: { ...archive, report: { ...archive.report, sections: [] } }, token: "empty" });
    await expect(media.stage("empty.zip", op)).rejects.toThrow(/no recognized/);
    expect(closed()).toEqual(["empty"]);
    expect(() => media.accept()).toThrow();
  });

  it("drops both the active and staged tokens on lock", async () => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    call.mockResolvedValueOnce("live");
    await media.reconnect("renamed.zip", archive.sourceSha256, op);
    expect(call).toHaveBeenCalledWith("open_media_source", { path: "renamed.zip", expected: archive.sourceSha256 });
    call.mockResolvedValueOnce({ archive, token: "review" });
    await media.stage("review.zip", op);
    operations.cancel();
    media.clear();
    expect(closed()).toEqual(["review", "live"]);
    expect(() => media.accept()).toThrow();
  });

  it.each(["import", "reconnect"])("closes a late %s after switching profiles", async kind => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    call.mockResolvedValueOnce(kind === "import" ? { archive, token: "late" } : "late");
    const pending = kind === "import" ? media.stage("old.zip", op)
      : media.reconnect("old.zip", archive.sourceSha256, op);
    operations.dispose();
    media.clear();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(closed()).toEqual(["late"]);
    expect(() => media.accept()).toThrow();
  });
});
