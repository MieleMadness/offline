import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { nativePhotosEnabled, searchNativePhotos } from "./native-photo-search";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
const reserved = { kind: "reserved", id: "job" };
const pending = { kind: "pending", done: 0, total: 2, id: "job" };
const result = { matches: [{ id: "photo.jpg", reason: "Visual similarity 0.78" }], skipped: 1 };
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it("keeps the ordinary build on its existing photo provider", async () => {
  ipc.mockResolvedValueOnce({ kind: "status", enabled: false });
  expect(await nativePhotosEnabled()).toBe(false);
  expect(ipc).toHaveBeenCalledWith("native_photo_search", { request: { kind: "status" } });
});

it("announces progress once per change and returns only matches and skipped count", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...pending, done: 1 }).mockResolvedValueOnce({ kind: "complete", ...result });
  const progress = vi.fn();
  const value = searchNativePhotos("a", "green", () => false, progress);
  await vi.runAllTimersAsync();
  expect(await value).toEqual(result);
  expect(progress.mock.calls).toEqual([[0, 2], [1, 2]]);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "poll", token: "a", id: "job" } });
});

it("cancels the right ticket when the user stops or switches workspace while starting", async () => {
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce({ kind: "cancelled" });
  let stopped = false;
  const search = searchNativePhotos("a", "green", () => stopped, vi.fn());
  stopped = true;
  expect((await search).matches).toEqual([]);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
});

it.each(["success", "failure"])("stops before the scan replies and ignores a late %s", async outcome => {
  const stop = new AbortController();
  let finish!: () => void;
  let started!: () => void;
  const scanning = new Promise<void>(resolve => { started = resolve; });
  ipc.mockResolvedValueOnce(reserved).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => outcome === "success" ? resolve(pending) : reject(new Error("late scan"));
    started();
  })).mockResolvedValueOnce({ kind: "cancelled" });
  const progress = vi.fn();
  const search = searchNativePhotos("a", "sky", () => false, progress, stop.signal);
  await scanning;
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", {
    request: { kind: "start", token: "a", id: "job", query: "sky" },
  });
  stop.abort();
  expect(await search).toEqual({ matches: [], skipped: 0 });
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", {
    request: { kind: "cancel", token: "a", id: "job" },
  });
  finish();
  await Promise.resolve();
  expect(progress).not.toHaveBeenCalled();
  expect(ipc).toHaveBeenCalledTimes(3);
});

it("cancels only the reserved id if a mismatched scan replies", async () => {
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce({ ...pending, id: "replacement" })
    .mockResolvedValueOnce({ kind: "cancelled" });
  await expect(searchNativePhotos("a", "sky", () => false, vi.fn())).rejects.toThrow("changed");
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", {
    request: { kind: "cancel", token: "a", id: "job" },
  });
});

it("never displays a completion that arrives after cancellation", async () => {
  vi.useFakeTimers();
  let stopped = false;
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending).mockImplementationOnce(async () => {
    stopped = true;
    return { kind: "complete", ...result };
  });
  const search = searchNativePhotos("a", "green", () => stopped, vi.fn());
  await vi.runAllTimersAsync();
  expect((await search).matches).toEqual([]);
});

it("cleans up on poll failure without obscuring the error", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending).mockRejectedValueOnce(new Error("closed")).mockRejectedValueOnce(new Error("gone"));
  const assertion = expect(searchNativePhotos("a", "green", () => false, vi.fn())).rejects.toThrow("closed");
  await vi.runAllTimersAsync();
  await assertion;
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
});

it.each([
  [150, 200, 1],
  [303, 450, 2],
  [427, 450, 2],
  [480, 600, 3],
  [900, 1400, 4],
])("collects a result ready at %i ms by %i ms using %i polls", async (ready, deadline, polls) => {
  vi.useFakeTimers();
  const start = Date.now();
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending)
    .mockImplementation(async () => Date.now() - start >= ready ? { kind: "complete", ...result } : pending);
  const search = searchNativePhotos("a", "green", () => false, vi.fn());
  await vi.advanceTimersByTimeAsync(deadline - 1);
  expect(ipc).toHaveBeenCalledTimes(2 + polls - 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(await search).toEqual(result);
  expect(ipc).toHaveBeenCalledTimes(2 + polls);
  expect(vi.getTimerCount()).toBe(0);
});

it("backs off during inference and resumes fast polls when progress advances", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...pending, done: 1 }).mockResolvedValueOnce({ kind: "complete", ...result });
  const search = searchNativePhotos("a", "green", () => false, vi.fn());
  await vi.advanceTimersByTimeAsync(1399);
  expect(ipc).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(1);
  expect(ipc).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(200);
  expect(await search).toEqual(result);
  expect(vi.getTimerCount()).toBe(0);
});

it("wakes an idle poll on Stop without another progress request", async () => {
  vi.useFakeTimers();
  const stop = new AbortController();
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ kind: "cancelled" });
  const search = searchNativePhotos("a", "green", () => false, vi.fn(), stop.signal);
  await vi.advanceTimersByTimeAsync(201);
  stop.abort();
  expect(await search).toEqual({ matches: [], skipped: 0 });
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["completion", "failure"])("sends Stop before a delayed poll %s and ignores its reply", async outcome => {
  vi.useFakeTimers();
  const stop = new AbortController();
  let finish!: () => void;
  ipc.mockResolvedValueOnce(reserved).mockResolvedValueOnce(pending)
    .mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === "completion"
        ? resolve({ kind: "complete", ...result })
        : reject(new Error("stale poll"));
    }))
    .mockResolvedValueOnce({ kind: "cancelled" });
  const progress = vi.fn();
  const search = searchNativePhotos("a", "sky", () => false, progress, stop.signal);
  await vi.advanceTimersByTimeAsync(200);
  expect(ipc).toHaveBeenCalledTimes(3);
  stop.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
  expect(await search).toEqual({ matches: [], skipped: 0 });
  finish();
  await vi.advanceTimersByTimeAsync(0);
  expect(ipc).toHaveBeenCalledTimes(4);
  expect(progress.mock.calls).toEqual([[0, 2]]);
  expect(vi.getTimerCount()).toBe(0);
});
