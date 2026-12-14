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

export async function searchNativePhotos(
  token: string, query: string, stopped: () => boolean,
  progress: (done: number, total: number) => void,
) {
  const empty = { matches: [], skipped: 0 };
  if (stopped()) return empty;
  let id: string | undefined;
  try {
    let reply = await send({ kind: "start", token, query });
    let last = -1;
    while (reply.kind === "pending") {
      if (id && id !== reply.id) throw new Error("Photo search changed. Try again.");
      id = reply.id;
      if (stopped()) return empty;
      if (last !== reply.done) {
        last = reply.done;
        progress(last, reply.total);
      }
      // One outstanding poll, even when a busy desktop delays the reply.
      await new Promise(resolve => setTimeout(resolve, 200));
      if (stopped()) return empty;
      reply = await send({ kind: "poll", token, id });
    }
    if (reply.kind !== "complete") throw new Error("Photo comparison stopped.");
    id = undefined;
    return stopped() ? empty : { matches: reply.matches, skipped: reply.skipped };
  } finally {
    if (id) await send({ kind: "cancel", token, id }).catch(() => {});
  }
}
