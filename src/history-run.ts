import {MAX_STREAM_BYTES} from "./storage-limits";
import {HistoryImportSession, SavedHistoryVerificationError} from "./history-import";
import {createNativeHistoryReader, type NativeHistoryReader} from "./history-source";
import type {HistoryManifest} from "./history-store";
import type {Snapshot} from "./vault";

export interface HistoryWorkspace {
  owner: string;
  snapshot: Snapshot;
  workspaceKey: CryptoKey;
}

interface Run extends HistoryWorkspace {
  path: string;
  mediaToken?: string;
  signal: AbortSignal;
  pause: () => boolean;
  progress: (manifest: HistoryManifest) => void;
  reader?: NativeHistoryReader;
}

/** Each step commits a complete page, its receipt and its continuation atomically.
 * Pause drains a step. Cancellation interrupts it. Always retire the source.
 */
export async function importHistory({owner, snapshot, workspaceKey, path, mediaToken, signal, pause, progress,
  reader = createNativeHistoryReader(signal, undefined, mediaToken)}: Run) {
  try {
    const session = await HistoryImportSession.open(owner, snapshot, workspaceKey, signal, reader);
    for (;;) {
      signal.throwIfAborted();
      const {manifest} = await session.step(path);
      signal.throwIfAborted();
      progress(manifest);
      if (manifest.completed || pause()) return manifest;
      // Let a pending click, lock or navigation run before scheduling the next batch.
      await new Promise(resolve => setTimeout(resolve, 0));
      if (pause()) return manifest;
    }
  } finally {
    await reader.close?.();
  }
}

export function historyImportError(error: unknown) {
  if (error instanceof SavedHistoryVerificationError) {
    return "Couldn’t verify all saved batches. Lock and reopen the profile. If this continues, keep the original ZIP and restore a verified backup in an empty library.";
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (message.includes("does not match the workspace's verified original")) {
    return "This ZIP differs from the original. Choose the exact export used for this profile.";
  }
  if (message.includes("history backup limit")) {
    return "Import stopped at the backup limit of " + MAX_STREAM_BYTES / (1024 * 1024) + " MiB or 4,096 batches. Saved batches are intact. Back up this workspace before making changes.";
  }
  if (error instanceof DOMException && error.name === "QuotaExceededError") {
    return "Storage is full. Free space on this device, then resume from the last saved batch.";
  }
  if (message.includes("checkpoint changed")) {
    return "This workspace changed in another window. Lock and reopen the profile before resuming.";
  }
  return "Could not save the next batch. Check the original ZIP and available storage, then try again. Saved batches are unchanged.";
}
