import type {HistoryRecord} from "./history-store";
import type {HistoryDiagnostic} from "./history-receipt";

export const HISTORY_VISIBLE_RECORDS = 25;
export const historyDiagnosticText: Record<HistoryDiagnostic, string> = {
  "text-file-too-large": "This source document exceeds the 4 MiB text limit. Its records were not decoded.",
  "invalid-json": "This source document could not be decoded as JSON.",
  "unsupported-html-encoding": "This HTML document does not use supported UTF-8 text encoding.",
  "no-recognized-records": "No supported records were recognized in this source document.",
};
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown, limit = 8_000) {
  if (typeof value !== "string") return "";
  return value.length > limit ? value.slice(0, limit) + "…" : value;
}
function time(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 253_402_300_799 ? value : null;
}
/** Plain text only; tolerate legacy storage shapes without rendering raw objects. */
export function historyRecordView(record: HistoryRecord, revealData = false) {
  const value = object(record.value);
  if (record.kind === "data" && !revealData) {
    return {kind: "Account data", title: "Account data record", body: "", source: "", timestamp: null, concealed: true};
  }
  if (record.kind === "message") {
    const message = object(value.message);
    const sender = text(message.sender, 300) || "Unknown sender";
    const conversation = text(value.title, 300);
    return {kind: "Message", title: conversation ? sender + " · " + conversation : sender,
      body: text(message.text), source: text(value.sourcePath, 4096), timestamp: time(message.timestamp), concealed: false};
  }
  if (record.kind === "data") {
    const item = object(value.record);
    return {kind: "Account data", title: text(item.title, 300) || "Account data record",
      body: text(item.detail), source: text(item.sourcePath, 4096), timestamp: time(item.timestamp), concealed: false};
  }
  return {kind: "Post", title: text(value.author, 300) || "Saved post", body: text(value.text),
    source: text(value.sourcePath, 4096), timestamp: time(value.timestamp), concealed: false};
}
