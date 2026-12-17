export const HISTORY_READER_REVISION = "offline.facebook-records.v2";
export const MAX_HISTORY_RECEIPT_BYTES = 16 * 1024;
const encoder = new TextEncoder();
export const HISTORY_DIAGNOSTICS = ["text-file-too-large", "invalid-json", "unsupported-html-encoding", "no-recognized-records"] as const;
export type HistoryDiagnostic = typeof HISTORY_DIAGNOSTICS[number];
export interface HistoryDocument {entryIndex: number; sourcePath: string; format: "JSON" | "HTML"}
export interface HistoryReceipt {
  version: 1;
  parserRevision: string;
  requestCursor: string | null;
  documentIndex: number;
  candidateFiles: number;
  document: HistoryDocument | null;
  diagnostic: HistoryDiagnostic | null;
}
export interface ReaderCursor {
  version: 2 | 3; parserRevision: string; owner: string; epoch: string; sourceSha256: string; document: number; offset: number;
}
export function readerObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The history reader returned malformed data.");
  return value as Record<string, unknown>;
}
export function readerInt(value: unknown, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max;
}
export function readerText(value: unknown, max: number): value is string {
  return typeof value === "string" && encoder.encode(value).byteLength <= max;
}
export function readerMember(value: unknown): value is string {
  return readerText(value, 4096) && value.length > 0 && !value.startsWith("/") &&
    !/[\\:\u0000-\u001f\u007f-\u009f]/.test(value) && !value.split("/").includes("..");
}
function keys(value: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(value).length !== allowed.length || Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error("The history reader schema is unsupported.");
  }
}
export function validateHistoryReceipt(value: unknown): asserts value is HistoryReceipt {
  const item = readerObject(value);
  keys(item, ["version", "parserRevision", "requestCursor", "documentIndex", "candidateFiles", "document", "diagnostic"]);
  if (item.version !== 1 || !readerText(item.parserRevision, 100) || !item.parserRevision ||
    !(item.requestCursor === null || readerText(item.requestCursor, 8192) && !!item.requestCursor) ||
    !readerInt(item.candidateFiles, 250_000) || !readerInt(item.documentIndex, item.candidateFiles) ||
    !(item.diagnostic === null || HISTORY_DIAGNOSTICS.includes(item.diagnostic as HistoryDiagnostic))) {
    throw new Error("The history import receipt is malformed.");
  }
  if (item.document !== null) {
    const document = readerObject(item.document);
    keys(document, ["entryIndex", "sourcePath", "format"]);
    if (!readerInt(document.entryIndex, 249_999) || !readerMember(document.sourcePath) ||
      !["HTML", "JSON"].includes(document.format as string)) throw new Error("The history document is malformed.");
  }
  if (encoder.encode(JSON.stringify(value)).byteLength > MAX_HISTORY_RECEIPT_BYTES) throw new Error("The history receipt is too large.");
}
export function parseReaderCursor(raw: string | null, owner: string, epoch: string, sourceSha256: string): ReaderCursor {
  if (raw === null) return {version: 3, parserRevision: HISTORY_READER_REVISION, owner, epoch, sourceSha256, document: 0, offset: 0};
  if (!readerText(raw, 8192) || !raw) throw new Error("The history cursor is malformed.");
  const item = readerObject(JSON.parse(raw));
  keys(item, ["version", "parserRevision", "owner", "epoch", "sourceSha256", "document", "offset"]);
  if ((item.version !== 2 && item.version !== 3) || item.parserRevision !== HISTORY_READER_REVISION || item.owner !== owner ||
    item.epoch !== epoch || item.sourceSha256 !== sourceSha256 || !readerInt(item.document, 250_000) ||
    !readerInt(item.offset, 4 * 1024 * 1024)) throw new Error("The history cursor belongs to another workspace, source or parser.");
  return item as unknown as ReaderCursor;
}
