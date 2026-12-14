import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { nativePhotosEnabled, searchNativePhotos } from "./native-photo-search";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const ipc = vi.mocked(invoke);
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
  ipc.mockResolvedValueOnce(pending).mockResolvedValueOnce(pending)
    .mockResolvedValueOnce({ ...pending, done: 1 }).mockResolvedValueOnce({ kind: "complete", ...result });
  const progress = vi.fn();
  const value = searchNativePhotos("a", "green", () => false, progress);
  await vi.runAllTimersAsync();
  expect(await value).toEqual(result);
  expect(progress.mock.calls).toEqual([[0, 2], [1, 2]]);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "poll", token: "a", id: "job" } });
});

it("cancels the right ticket when the user stops or switches workspace while starting", async () => {
  ipc.mockResolvedValueOnce(pending).mockResolvedValueOnce({ kind: "cancelled" });
  let stopped = false;
  const search = searchNativePhotos("a", "green", () => stopped, vi.fn());
  stopped = true;
  expect((await search).matches).toEqual([]);
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
});

it("never displays a completion that arrives after cancellation", async () => {
  vi.useFakeTimers();
  let stopped = false;
  ipc.mockResolvedValueOnce(pending).mockImplementationOnce(async () => {
    stopped = true;
    return { kind: "complete", ...result };
  });
  const search = searchNativePhotos("a", "green", () => stopped, vi.fn());
  await vi.runAllTimersAsync();
  expect((await search).matches).toEqual([]);
});

it("cleans up on poll failure without obscuring the error", async () => {
  vi.useFakeTimers();
  ipc.mockResolvedValueOnce(pending).mockRejectedValueOnce(new Error("closed")).mockRejectedValueOnce(new Error("gone"));
  const assertion = expect(searchNativePhotos("a", "green", () => false, vi.fn())).rejects.toThrow("closed");
  await vi.runAllTimersAsync();
  await assertion;
  expect(ipc).toHaveBeenLastCalledWith("native_photo_search", { request: { kind: "cancel", token: "a", id: "job" } });
});
