import {MAX_CIPHER_BYTES, MAX_HISTORY_BACKUP_BYTES, MAX_HISTORY_BACKUP_PAGES} from "./storage-limits";
import {MAX_HISTORY_STORED_PAGE_BYTES, type HistoryBackup} from "./history-store";
import type {Snapshot} from "./vault";

// V5 plaintext inside the outer AES-GCM capsule. Integers are big-endian.
// The authenticated header names a single run. Frame order determines page
// positions, which are independently bound by the existing page authentication.
const HEADER_LIMIT = 1024;
const invalid = () => new Error("The compact history backup is malformed or exceeds its limits.");

export function packHistory(snapshot: Snapshot, history: HistoryBackup, reader: boolean) {
  const header = new TextEncoder().encode(JSON.stringify({
    format: "offline.history-frames", revision: snapshot.revision, reader,
    runId: history.head.runId, headRevision: history.head.revision, pages: history.pages.length,
  }));
  const boxes = [snapshot, history.head.box, ...history.pages.map(page => page.box)];
  const total = boxes.reduce((sum, box) => sum + box.ciphertext.byteLength, 0);
  const size = 4 + header.length + boxes.length * 16 + total;
  if (header.length > HEADER_LIMIT || total > MAX_HISTORY_BACKUP_BYTES || size + 16 > MAX_CIPHER_BYTES ||
      history.pages.length < 1 || history.pages.length > MAX_HISTORY_BACKUP_PAGES) throw invalid();
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, header.length);
  bytes.set(header, 4);
  let offset = 4 + header.length;
  for (const box of boxes) {
    view.setUint32(offset, box.ciphertext.byteLength);
    bytes.set(box.iv, offset + 4);
    bytes.set(new Uint8Array(box.ciphertext), offset + 16);
    offset += 16 + box.ciphertext.byteLength;
  }
  return bytes;
}

/** Only call after authenticating the entire capsule. Copy the inner boxes so
 * the caller can wipe the frame buffer before verifying individual pages. */
export function unpackHistory(bytes: Uint8Array, owner: string, capsule: Snapshot) {
  if (bytes.length < 4 || !capsule.epoch) throw invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const length = view.getUint32(0);
  if (!length || length > HEADER_LIMIT || 4 + length > bytes.length) throw invalid();
  const header = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes.subarray(4, 4 + length)));
  if (header?.format !== "offline.history-frames" || typeof header.reader !== "boolean" ||
      !Number.isSafeInteger(header.pages) || header.pages < 1 || header.pages > MAX_HISTORY_BACKUP_PAGES ||
      ![header.revision, header.headRevision, header.runId].every(value =>
        typeof value === "string" && /^[a-zA-Z0-9-]{8,100}$/.test(value))) throw invalid();
  let offset = 4 + length;
  let total = 0;
  function frame(limit: number) {
    if (offset + 16 > bytes.length) throw invalid();
    const size = view.getUint32(offset);
    total += size;
    if (size < 16 || size > limit || offset + 16 + size > bytes.length || total > MAX_HISTORY_BACKUP_BYTES) throw invalid();
    const iv = bytes.slice(offset + 4, offset + 16);
    offset += 16 + size;
    return {iv, ciphertext: bytes.slice(offset - size, offset).buffer};
  }
  const snapshot: Snapshot = {...capsule, revision: header.revision, ...frame(MAX_HISTORY_BACKUP_BYTES)};
  const binding = {owner, epoch: capsule.epoch, runId: header.runId};
  const history: HistoryBackup = {
    head: {...binding, revision: header.headRevision, box: frame(16 * 1024 + 16)},
    pages: Array.from({length: header.pages}, (_, index) =>
      ({...binding, index, box: frame(MAX_HISTORY_STORED_PAGE_BYTES + 16)})),
  };
  if (offset !== bytes.length) throw invalid();
  return {snapshot, history, reader: header.reader as boolean};
}
