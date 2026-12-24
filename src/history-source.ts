import { invoke } from "@tauri-apps/api/core";

export interface NativeHistoryRequest {path: string; owner: string; epoch: string; expected: string; cursor: string | null}
export interface NativeHistoryReader {
  (request: NativeHistoryRequest): Promise<unknown>;
  close?: () => Promise<void>;
}
export type HistorySourceInvoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;
const nativeInvoke: HistorySourceInvoke = (command, args) => invoke(command, args);

/** Stop waiting as soon as the signal aborts. Windows cannot interrupt a blocked
 * open, so a result that still arrives goes to `late`, and a late error is dropped. */
export function abortable<T>(signal: AbortSignal, pending: Promise<T>, late?: (value: T) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, {once: true});
    pending.then(value => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) late?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", stop);
      reject(error);
    });
  });
}

/** One ephemeral source per reader. Tokens/paths never enter the history store. */
export function createNativeHistoryReader(signal: AbortSignal, call: HistorySourceInvoke = nativeInvoke): NativeHistoryReader {
  let scope: {owner: string; epoch: string; expected: string} | undefined;
  let path: string | undefined, token: string | undefined;
  let reservation: Promise<unknown> | undefined;
  let ready = false, pending = false, closed = false;
  let closing: Promise<void> | undefined;
  const stopped = () => {
    signal.throwIfAborted();
    if (closed) throw new Error("This history source reader is closed.");
  };
  const release = async () => {
    const owned = token;
    if (!owned || !scope) return;
    await call("cancel_history_source", {token: owned, ...scope});
    if (token === owned) { token = undefined; ready = false; }
  };
  const close = (): Promise<void> => {
    closed = true;
    signal.removeEventListener("abort", aborted);
    if (closing) return closing;
    closing = (async () => {
      // A reservation that completes after cancellation is still explicitly released.
      if (reservation) {
        const reserved = await reservation.catch(() => undefined);
        if (!token && typeof reserved === "string") token = reserved;
      }
      await release();
    })().catch(error => { closing = undefined; throw error; });
    return closing;
  };
  const aborted = () => { void close().catch(() => { /* Retry cleanup when an outstanding IPC call settles. */ }); };
  signal.addEventListener("abort", aborted, {once: true});
  const reader: NativeHistoryReader = async request => {
    stopped();
    if (pending) throw new Error("This source reader already has a request in progress.");
    if (scope && (scope.owner !== request.owner || scope.epoch !== request.epoch || scope.expected !== request.expected || path !== request.path)) {
      throw new Error("Open a new source reader to reconnect a different workspace or ZIP.");
    }
    scope ??= {owner: request.owner, epoch: request.epoch, expected: request.expected};
    path ??= request.path;
    pending = true;
    try {
      if (!token) {
        reservation = call("reserve_history_source", {...scope});
        const reserved = await reservation;
        if (typeof reserved !== "string" || !/^[0-9a-f-]{36}$/.test(reserved)) throw new Error("The native source reservation is invalid.");
        token = reserved; reservation = undefined;
      }
      stopped();
      if (!ready) { await abortable(signal, call("open_history_source", {token, path, ...scope})); ready = true; }
      stopped();
      const result = await abortable(signal, call("read_history_source", {token, ...scope, cursor: request.cursor}));
      stopped();
      if (result && typeof result === "object" && "nextCursor" in result && result.nextCursor === null) {
        // Native EOF also retires the lease; releasing here is idempotent and permits quota retries.
        await release();
      }
      stopped();
      return result;
    } catch (cause) {
      await (closed ? close() : release()).catch(() => { /* Preserve the read/cancel error. */ });
      signal.throwIfAborted();
      throw cause;
    } finally { pending = false; }
  };
  reader.close = close;
  return reader;
}
