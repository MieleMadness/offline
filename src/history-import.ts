import { isInteraction, validEngagement } from "./engagement";
import { createNativeHistoryReader, type NativeHistoryReader } from "./history-source";
export type {NativeHistoryReader, NativeHistoryRequest} from "./history-source";
import { validateRecoveredArchive } from "./backup";
import { HistoryStore, MAX_HISTORY_PAGE_BYTES, MAX_HISTORY_PAGE_RECORDS, type HistoryCheckpoint, type HistoryRecord } from "./history-store";
import { HISTORY_READER_REVISION, parseReaderCursor, readerInt, readerMember, readerObject, readerText,
  validateHistoryReceipt, type HistoryReceipt } from "./history-receipt";
import { unseal, type Snapshot } from "./vault";

const encoder = new TextEncoder();
const malformed = () => new Error("The history batch does not match its authenticated source position.");
function exact(item: Record<string, unknown>, names: string[]) {
  if (Object.keys(item).length !== names.length || Object.keys(item).some(key => !names.includes(key))) throw malformed();
}
function timestamp(value: unknown) { return value === null || readerInt(value, 253_402_300_799); }
function text(value: unknown) { return readerText(value, 32_003); }
function paths(value: unknown) { return Array.isArray(value) && value.length <= 8 && value.every(readerMember); }
function canonical(record: Record<string, unknown>, source: string, ordinal: number) {
  const value = readerObject(record.value);
  const legacyId = source + "#" + ordinal;
  if (record.kind === "post") {
    const fields = ["id", "timestamp", "author", "text", "mediaCount", "mediaPaths", "sourcePath"];
    if ("engagement" in value) {
      if (!source.toLowerCase().endsWith(".json") || !validEngagement(value.engagement)) throw malformed();
      fields.push("engagement");
    }
    exact(value, fields);
    if (value.id !== legacyId || value.sourcePath !== source || !timestamp(value.timestamp) ||
      !(value.author === null || text(value.author)) || !text(value.text) || !readerInt(value.mediaCount, 4 * 1024 * 1024) || !paths(value.mediaPaths)) throw malformed();
  } else if (record.kind === "message") {
    exact(value, ["conversationId", "title", "participants", "sourcePath", "message"]);
    const folder = source.includes("/") ? source.slice(0, source.lastIndexOf("/")) : source;
    if (value.conversationId !== folder || value.sourcePath !== source || !text(value.title) ||
      !Array.isArray(value.participants) || value.participants.length > 30 || !value.participants.every(text)) throw malformed();
    const message = readerObject(value.message);
    exact(message, ["id", "sender", "timestamp", "text", "attachments", "mediaPaths"]);
    if (message.id !== legacyId || !text(message.sender) || !timestamp(message.timestamp) || !text(message.text) ||
      !readerInt(message.attachments, 4 * 1024 * 1024) || !paths(message.mediaPaths)) throw malformed();
  } else if (record.kind === "data") {
    exact(value, ["categoryId", "categoryLabel", "record"]);
    const item = readerObject(value.record);
    const fields = ["title", "detail", "timestamp", "sourcePath"];
    if ("interaction" in item) {
      if (value.categoryId !== "engagement" || !source.toLowerCase().endsWith(".json") || !isInteraction(item.interaction)) throw malformed();
      fields.push("interaction");
    }
    exact(item, fields);
    if (!readerText(value.categoryId, 100) || !readerText(value.categoryLabel, 100) || !text(item.title) ||
      !text(item.detail) || !timestamp(item.timestamp) || item.sourcePath !== source) throw malformed();
  } else throw malformed();
}
function position(receipt: HistoryReceipt, nextRaw: string | null, owner: string, epoch: string, source: string) {
  const input = parseReaderCursor(receipt.requestCursor, owner, epoch, source);
  if (receipt.parserRevision !== HISTORY_READER_REVISION || receipt.documentIndex !== input.document) throw malformed();
  if (!receipt.candidateFiles) {
    if (input.document || input.offset || receipt.document || nextRaw !== null || receipt.diagnostic) throw malformed();
    return {input, next: null};
  }
  if (!receipt.document || receipt.documentIndex >= receipt.candidateFiles) throw malformed();
  const expectedFormat = receipt.document.sourcePath.toLowerCase().endsWith(".json") ? "JSON" : "HTML";
  if (receipt.document.format !== expectedFormat ||
    !/\.(json|html|htm)$/i.test(receipt.document.sourcePath)) throw malformed();
  const next = nextRaw === null ? null : parseReaderCursor(nextRaw, owner, epoch, source);
  if (next === null) {
    if (receipt.documentIndex !== receipt.candidateFiles - 1) throw malformed();
  } else if (next.document === input.document) {
    if (next.offset <= input.offset || receipt.diagnostic) throw malformed();
  } else if (next.document !== input.document + 1 || next.offset !== 0 || next.document >= receipt.candidateFiles) throw malformed();
  return {input, next};
}

export class SavedHistoryVerificationError extends Error {}

/** Explicit one-batch steps only. The caller owns the session signal and must
 * abort it on lock/switch/replacement. The default native transport cancels cooperatively.
 */
export class HistoryImportSession {
  private pending = false;
  private verified?: HistoryCheckpoint | null;
  private constructor(private owner: string, private snapshot: Snapshot, private source: string,
    private store: HistoryStore, private signal: AbortSignal, private reader: NativeHistoryReader) {}

  static async open(owner: string, snapshot: Snapshot, key: CryptoKey, signal: AbortSignal,
    reader?: NativeHistoryReader) {
    signal.throwIfAborted();
    const saved = structuredClone(snapshot);
    const archive = await unseal(owner, saved, key);
    validateRecoveredArchive(archive);
    if (!archive.sourceSha256 || !saved.epoch) throw new Error("Re-import and save this workspace with a verified source before continuing history.");
    const store = await HistoryStore.open(owner, saved, key, signal);
    return new HistoryImportSession(owner, saved, archive.sourceSha256, store, signal, reader ?? createNativeHistoryReader(signal));
  }

  private async verifiedCheckpoint() {
    if (this.verified !== undefined) {
      const current = await this.store.checkpoint();
      if (current?.checkpoint.runId !== this.verified?.runId ||
          current?.checkpoint.revision !== this.verified?.revision) {
        throw new Error("The import checkpoint changed. Reopen it before continuing.");
      }
      return current;
    }
    // On cold resume, authenticate every committed page, including the ones
    // before the last receipt. Reuse the bounded recovery verifier. No file
    // is written and the captured ciphertext is released before ZIP reads.
    try {
      const {history, manifest} = await this.store.captureBackup();
      this.signal.throwIfAborted();
      if (!history || !manifest) {
        this.verified = null;
        return null;
      }
      const {runId, revision} = history.head;
      this.verified = {runId, revision};
      return {checkpoint: this.verified, manifest};
    } catch (cause) {
      this.signal.throwIfAborted();
      if (cause instanceof Error && cause.message.includes("checkpoint changed")) throw cause;
      throw new SavedHistoryVerificationError("Could not verify all saved batches.", {cause});
    }
  }

  async step(path: string) {
    this.signal.throwIfAborted();
    if (this.pending) throw new Error("A history batch is already in progress for this session.");
    this.pending = true;
    try {
      const current = await this.verifiedCheckpoint();
      let previous: HistoryReceipt | null = null;
      if (current) {
        if (current.manifest.sourceSha256 !== this.source || current.manifest.readerRevision !== HISTORY_READER_REVISION) throw malformed();
        previous = await this.store.receipt(current.manifest.pages - 1);
        if (!previous) throw malformed();
        position(previous, current.manifest.nextCursor, this.owner, this.snapshot.epoch!, this.source);
        if (current.manifest.completed) {
          await this.reader.close?.().catch(() => { /* Completed data is already durable; native EOF retires its lease. */ });
          return {...current, receipt: previous};
        }
      }
      const requestCursor = current?.manifest.nextCursor ?? null;
      const input = parseReaderCursor(requestCursor, this.owner, this.snapshot.epoch!, this.source);
      this.signal.throwIfAborted();
      const raw = readerObject(await this.reader({path, owner: this.owner, epoch: this.snapshot.epoch!, expected: this.source, cursor: requestCursor}));
      this.signal.throwIfAborted();
      exact(raw, ["parserRevision", "owner", "epoch", "sourceSha256", "candidateFiles", "documentIndex", "document", "records", "nextCursor", "diagnostic"]);
      if (raw.parserRevision !== HISTORY_READER_REVISION || raw.owner !== this.owner || raw.epoch !== this.snapshot.epoch ||
        raw.sourceSha256 !== this.source || !(raw.nextCursor === null || readerText(raw.nextCursor, 8192)) ||
        !Array.isArray(raw.records) || raw.records.length > MAX_HISTORY_PAGE_RECORDS) throw malformed();
      const receipt: unknown = {version: 1, parserRevision: raw.parserRevision, requestCursor,
        documentIndex: raw.documentIndex, candidateFiles: raw.candidateFiles, document: raw.document, diagnostic: raw.diagnostic};
      validateHistoryReceipt(receipt);
      const nextRaw = raw.nextCursor as string | null;
      const {next} = position(receipt, nextRaw, this.owner, this.snapshot.epoch!, this.source);
      if (previous && (previous.candidateFiles !== receipt.candidateFiles || input.offset > 0 &&
        (previous.document?.entryIndex !== receipt.document?.entryIndex ||
          previous.document?.sourcePath !== receipt.document?.sourcePath ||
          previous.document?.format !== receipt.document?.format))) throw malformed();
      let ordinal = input.offset - 1;
      const ids = new Set<string>();
      for (const item of raw.records) {
        const record = readerObject(item);
        exact(record, ["kind", "id", "sourceOrdinal", "value"]);
        if (!receipt.document || !readerInt(record.sourceOrdinal, 4 * 1024 * 1024) || record.sourceOrdinal <= ordinal ||
          next?.document === input.document && record.sourceOrdinal >= next.offset ||
          typeof record.id !== "string" || !/^[0-9a-f]{64}$/.test(record.id) || ids.has(record.id)) throw malformed();
        ordinal = record.sourceOrdinal; ids.add(record.id);
        canonical(record, receipt.document.sourcePath, ordinal);
      }
      if (receipt.diagnostic && raw.records.length || next?.document === input.document && !raw.records.length) throw malformed();
      if (encoder.encode(JSON.stringify(raw.records)).byteLength > MAX_HISTORY_PAGE_BYTES) throw malformed();
      const records = structuredClone(raw.records) as HistoryRecord[];
      const ownedReceipt = structuredClone(receipt);
      for (const record of records) {
        this.signal.throwIfAborted();
        const identity = JSON.stringify([HISTORY_READER_REVISION, this.source, ownedReceipt.document!.entryIndex,
          ownedReceipt.document!.sourcePath, record.sourceOrdinal]);
        const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(identity)));
        const expectedId = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
        if (record.id !== expectedId) throw malformed();
      }
      this.signal.throwIfAborted();
      const committed = await this.store.append(this.source, current?.checkpoint ?? null, records, nextRaw, ownedReceipt);
      this.verified = {...committed.checkpoint};
      if (committed.manifest.completed) await this.reader.close?.().catch(() => { /* Native EOF already releases its handle. */ });
      return {...committed, receipt: ownedReceipt};
    } finally { this.pending = false; }
  }
}
