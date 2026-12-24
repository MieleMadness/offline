import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Channel } from "@tauri-apps/api/core";
import { WorkspaceMedia, type ImportProgress } from "./workspace-media";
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
  const media = new WorkspaceMedia((command, args) =>
    command === "reserve_import" ? Promise.resolve("job" as never) : call(command, args));
  const closed = () => call.mock.calls.filter(([name]) => name === "close_media_source")
    .map(([, args]) => args.token);
  return { operations, call, media, closed };
}

describe("media ownership in a single mounted workspace", () => {
  // Channel registers its callback with the webview.
  beforeAll(() => { vi.stubGlobal("window", { __TAURI_INTERNALS__: { transformCallback: () => 1 } }); });
  afterAll(() => { vi.unstubAllGlobals(); });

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
    expect(call).toHaveBeenCalledWith("open_media_source",
      { path: "renamed.zip", expected: archive.sourceSha256, jobId: "job", progress: undefined });
    call.mockResolvedValueOnce({ archive, token: "review" });
    await media.stage("review.zip", op);
    operations.cancel();
    media.clear();
    expect(closed()).toEqual(["review", "live"]);
    expect(() => media.accept()).toThrow();
  });

  it("releases a reservation cancelled before the read starts", async () => {
    const { operations, call, media } = setup();
    const pending = media.stage("fictional.zip", operations.begin()!);
    operations.cancel();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(call.mock.calls).toEqual([["cancel_import", { jobId: "job" }]]);
  });

  it("stops a running job and preserves the previous preview", async () => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    call.mockResolvedValueOnce("live");
    await media.reconnect("first.zip", archive.sourceSha256, op);
    call.mockResolvedValueOnce({ archive, token: "late" });
    const pending = media.stage("candidate.zip", op);
    await Promise.resolve();
    operations.cancel();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(call).toHaveBeenCalledWith("cancel_import", { jobId: "job" });
    expect(closed()).toEqual(["late"]);
    media.clear();
    expect(closed()).toEqual(["late", "live"]);
  });

  it.each(["import", "reconnect"])("shows a slow %s as opening and lets Cancel return before Windows does", async kind => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    const updates: ImportProgress[] = [];
    let opened!: (value: unknown) => void;
    call.mockReturnValueOnce(new Promise(done => { opened = done; }));
    const pending = kind === "import" ? media.stage("slow.zip", op, p => updates.push(p))
      : media.reconnect("slow.zip", archive.sourceSha256, op, p => updates.push(p));
    // No percentage while Windows blocks the open: nothing has been read yet.
    expect(updates).toEqual([kind === "import" ? { stage: "open" } : { stage: "open", connect: true }]);
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    operations.cancel();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(call).toHaveBeenCalledWith("cancel_import", { jobId: "job" });
    expect(closed()).toEqual([]);
    // The user can start again while the first open is still blocked.
    const retry = operations.begin()!;
    call.mockResolvedValueOnce("second");
    expect(await media.reconnect("other.zip", archive.sourceSha256, retry)).toBe("second");
    opened(kind === "import" ? { archive, token: "late" } : "late");
    await vi.waitFor(() => expect(closed()).toEqual(["late"]));
    expect(() => media.accept()).toThrow();
    media.clear();
    expect(closed()).toEqual(["late", "second"]);
  });

  it("ignores a late failure and reports native progress for a reconnect", async () => {
    const { operations, call, media } = setup();
    const updates: ImportProgress[] = [];
    let fail!: (error: unknown) => void;
    let progress!: Channel<ImportProgress>;
    call.mockImplementationOnce((_command, args) => {
      progress = args.progress;
      return new Promise((_done, reject) => { fail = reject; });
    });
    const pending = media.reconnect("slow.zip", archive.sourceSha256, operations.begin()!, p => updates.push(p));
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    progress.onmessage({ stage: "verify", percent: 40 });
    progress.onmessage({ stage: "organize", percent: 0 });
    operations.cancel();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    progress.onmessage({ stage: "verify", percent: 90 });
    fail("Import cancelled."); // Vitest fails the run on an unhandled rejection.
    await new Promise(done => setTimeout(done, 0));
    expect(updates).toEqual([{ stage: "open", connect: true },
      { stage: "verify", percent: 40, connect: true }, { stage: "organize", connect: true }]);
  });

  it.each(["import", "reconnect"])("closes a late %s after switching profiles", async kind => {
    const { operations, call, media, closed } = setup();
    const op = operations.begin()!;
    let resolve!: (value: unknown) => void;
    call.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const pending = kind === "import" ? media.stage("old.zip", op)
      : media.reconnect("old.zip", archive.sourceSha256, op);
    await Promise.resolve();
    operations.dispose();
    media.clear();
    resolve(kind === "import" ? { archive, token: "late" } : "late");
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(closed()).toEqual(["late"]);
    expect(() => media.accept()).toThrow();
  });
});
