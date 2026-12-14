import {invoke} from "@tauri-apps/api/core";
import {formatSize} from "./archive";

export interface TransferProgress {
  stage: string;
  done?: number;
  total?: number;
  bytes?: number;
  space?: string;
  final?: boolean;
}
export type ReportTransfer = (progress: TransferProgress) => void;

export async function storageAdvice(path: string | null, estimate: number | undefined) {
  let disk: number | null = null;
  let quota: number | undefined;
  try { disk = await invoke<number | null>("backup_free_bytes", {path}); } catch { /* Optional estimate. */ }
  if (!path) {
    try {
      const info = await navigator.storage.estimate();
      if (info.quota !== undefined && info.usage !== undefined) quota = Math.max(0, info.quota - info.usage);
    } catch { /* Device space may still be available. */ }
  }
  const available = Math.min(disk ?? Infinity, quota ?? Infinity);
  const label = path ? "on the selected drive" : "for this app";
  const free = Number.isFinite(available) ? formatSize(available) + " available " + label : "Free space unknown";
  const need = estimate ? (path ? "Estimated file " : "Allow about ") + formatSize(estimate) : "File size varies";
  const hint = estimate && available < estimate
    ? (path ? " Space may be low. Choose another drive if needed." : " Space may be low. Free up space before restoring.")
    : "";
  return need + " · " + free + "." + hint;
}
