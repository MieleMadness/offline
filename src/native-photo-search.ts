import { invoke } from "@tauri-apps/api/core";
import type { PhotoMatch } from "./embedded-photo-search";

type Action =
  | { kind: "status" }
  | { kind: "reserve"; token: string }
  | { kind: "start"; token: string; id: string; query: string }
  | { kind: "poll" | "cancel"; token: string; id: string };
type Reply =
  | { kind: "status"; enabled: boolean }
  | { kind: "reserved"; id: string }
  | { kind: "pending"; id: string; done: number; total: number }
  | { kind: "complete"; matches: PhotoMatch[]; skipped: number }
  | { kind: "cancelled" };

const send = (request: Action) => invoke<Reply>("native_photo_search", { request });

export async function nativePhotosEnabled() {
  const reply = await send({ kind: "status" });
  return reply.kind === "status" && reply.enabled;
}

// Check for warm results at 200, 450 and 600 ms before backing off.
// Keep the existing cadence after the first image and during long graphs.
const initialDelays = [200, 250, 150];
const progressDelays = [200, 400];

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

// The host reserves a ticket before doing ZIP I/O. Stop can therefore race
// both the initial scan and all subsequent polls without waiting for a reply.
async function interruptible(request: Action, signal?: AbortSignal) {
  if (signal?.aborted) return;
  const reply = send(request);
  if (!signal) return reply;
  let abort!: () => void;
  const interrupted = new Promise<undefined>(resolve => {
    abort = () => resolve(undefined);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
  try {
    return await Promise.race([reply, interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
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
    const reservation = await send({ kind: "reserve", token });
    if (reservation.kind !== "reserved" || !reservation.id) throw new Error("Photo search unavailable.");
    id = reservation.id;
    if (cancelled()) return empty;
    let reply = await interruptible({ kind: "start", token, id, query }, signal);
    if (!reply) return empty;
    let last = -1, unchanged = 0;
    while (reply.kind === "pending") {
      if (id !== reply.id) throw new Error("Photo search changed. Try again.");
      if (cancelled()) return empty;
      if (last !== reply.done) {
        last = reply.done;
        unchanged = 0;
        progress(last, reply.total);
      }
      // One outstanding poll, even when a busy desktop delays the reply.
      const delays = last === 0 ? initialDelays : progressDelays;
      await waitForPoll(delays[unchanged++] ?? 800, signal);
      if (cancelled()) return empty;
      const next = await interruptible({ kind: "poll", token, id }, signal);
      if (!next) return empty;
      reply = next;
    }
    if (reply.kind !== "complete") throw new Error("Photo comparison stopped.");
    id = undefined;
    return cancelled() ? empty : { matches: reply.matches, skipped: reply.skipped };
  } finally {
    if (id) await send({ kind: "cancel", token, id }).catch(() => {});
  }
}
