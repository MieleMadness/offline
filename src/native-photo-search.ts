import { invoke } from "@tauri-apps/api/core";
import type { PhotoMatch } from "./embedded-photo-search";

type Action =
  | { kind: "status" }
  | { kind: "start"; token: string; query: string }
  | { kind: "poll" | "cancel"; token: string; id: string };
type Reply =
  | { kind: "status"; enabled: boolean }
  | { kind: "pending"; id: string; done: number; total: number }
  | { kind: "complete"; matches: PhotoMatch[]; skipped: number }
  | { kind: "cancelled" };

const send = (request: Action) => invoke<Reply>("native_photo_search", { request });

export async function nativePhotosEnabled() {
  const reply = await send({ kind: "status" });
  return reply.kind === "status" && reply.enabled;
}

// The worker advances independently. Wait longer while a graph is busy,
// but let Stop, archive switches and unmount interrupt the timer immediately.
function waitForPoll(delay: number, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise<void>(resolve => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    }
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function searchNativePhotos(
  token: string, query: string, stopped: () => boolean,
  progress: (done: number, total: number) => void, signal?: AbortSignal,
) {
  const cancelled = () => signal?.aborted || stopped();
  const empty = { matches: [], skipped: 0 };
  if (cancelled()) return empty;
  let id: string | undefined;
  try {
    let reply = await send({ kind: "start", token, query });
    let last = -1, delay = 200;
    while (reply.kind === "pending") {
      if (id && id !== reply.id) throw new Error("Photo search changed. Try again.");
      id = reply.id;
      if (cancelled()) return empty;
      if (last !== reply.done) {
        last = reply.done;
        delay = 200;
        progress(last, reply.total);
      } else {
        delay = Math.min(800, delay * 2);
      }
      // One outstanding poll, even when a busy desktop delays the reply.
      await waitForPoll(delay, signal);
      if (cancelled()) return empty;
      reply = await send({ kind: "poll", token, id });
    }
    if (reply.kind !== "complete") throw new Error("Photo comparison stopped.");
    id = undefined;
    return cancelled() ? empty : { matches: reply.matches, skipped: reply.skipped };
  } finally {
    if (id) await send({ kind: "cancel", token, id }).catch(() => {});
  }
}
