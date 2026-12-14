import { decode64, encode64, parseBackup, serializeBackup, validateRecoveredArchive, type PortableBackup } from "./backup";
import { HistoryStore, MAX_HISTORY_BACKUP_PAGES, MAX_HISTORY_STORED_PAGE_BYTES, type HistoryBackup } from "./history-store";
import { HistoryBackupRequired, preparePreviewBackup } from "./preview-backup";
import type { FamilyProfile } from "./profiles";
import { releaseScratch, saveSnapshot, unseal, type Snapshot } from "./vault";
import type { ImportedArchive } from "./social-model";
import {packHistory, unpackHistory} from "./history-frames";
import {LEGACY_HISTORY_BYTES, MAX_CIPHER_BYTES} from "./storage-limits";

const encoder = new TextEncoder();
const MAX_RECOVERY_BYTES = 72 * 1024 * 1024;

export function aad(owner: string, capsule: Snapshot, version = 3) {
  return encoder.encode(JSON.stringify(["offline.history-backup.v" + version, owner, capsule.epoch,
    capsule.revision, capsule.credential, encode64(capsule.salt)]));
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The recovery bundle is malformed.");
  return value as Record<string, unknown>;
}
export function encodeBox(box: HistoryBackup["head"]["box"]) {
  return {iv: encode64(box.iv), ciphertext: encode64(new Uint8Array(box.ciphertext))};
}
export function decodeBox(value: unknown, max: number) {
  const box = object(value);
  const iv = decode64(box.iv, 12);
  if (iv.byteLength !== 12) throw new Error("The recovery IV is malformed.");
  const ciphertext = decode64(box.ciphertext, max + 16);
  if (ciphertext.byteLength < 16) throw new Error("The recovery ciphertext is malformed.");
  return {iv, ciphertext: ciphertext.buffer};
}
function decodeHistory(value: unknown): HistoryBackup {
  const root = object(value), head = object(root.head);
  if (!Array.isArray(root.pages) || root.pages.length < 1 || root.pages.length > MAX_HISTORY_BACKUP_PAGES) {
    throw new Error("The history recovery page count is invalid.");
  }
  const binding = (item: Record<string, unknown>) => {
    for (const name of ["owner", "epoch", "runId"]) {
      if (typeof item[name] !== "string" || item[name].length > 100) throw new Error("The history recovery binding is malformed.");
    }
    return {owner: item.owner as string, epoch: item.epoch as string, runId: item.runId as string};
  };
  if (typeof head.revision !== "string" || head.revision.length > 100) throw new Error("The recovery revision is malformed.");
  return {
    head: {...binding(head), revision: head.revision, box: decodeBox(head.box, 16 * 1024)},
    pages: root.pages.map(raw => {
      const page = object(raw);
      if (!Number.isSafeInteger(page.index) || (page.index as number) < 0) throw new Error("The recovery page position is malformed.");
      return {...binding(page), index: page.index as number, box: decodeBox(page.box, MAX_HISTORY_STORED_PAGE_BYTES)};
    }),
  };
}

/** Preview-only workspaces retain their old format. History uses a new outer
 * authenticated capsule: stripping/downgrading its header cannot turn it into
 * a valid preview snapshot, or silently discard any encrypted history pages.
 */
export async function prepareWorkspaceBackup(profile: FamilyProfile, expected: Snapshot,
  key: CryptoKey, signal?: AbortSignal): Promise<string> {
  try { return await preparePreviewBackup(profile, expected, signal); }
  catch (cause) { if (!(cause instanceof HistoryBackupRequired)) throw cause; }
  const store = await HistoryStore.open(profile.id, expected, key, signal);
  const {snapshot, history, manifest} = await store.captureBackup();
  if (!history) return serializeBackup(profile, snapshot);
  const archive = await unseal(profile.id, snapshot, key);
  validateRecoveredArchive(archive);
  if (archive.sourceSha256 && manifest?.sourceSha256 !== archive.sourceSha256) {
    throw new Error("The preview and history source fingerprints do not match.");
  }
  signal?.throwIfAborted();
  const size = history.pages.reduce((n, page) => n + page.box.ciphertext.byteLength,
    snapshot.ciphertext.byteLength + history.head.box.ciphertext.byteLength);
  const version = size > LEGACY_HISTORY_BYTES ? 5 : manifest?.readerRevision ? 4 : 3;
  const bytes = version === 5 ? packHistory(snapshot, history, !!manifest?.readerRevision) : encoder.encode(JSON.stringify({
    format: "offline.history-recovery", version: 1,
    snapshot: JSON.parse(serializeBackup(profile, snapshot)).snapshot,
    history: {head: {...history.head, box: encodeBox(history.head.box)},
      pages: history.pages.map(page => ({...page, box: encodeBox(page.box)}))},
  }));
  if (version !== 5 && bytes.byteLength > MAX_RECOVERY_BYTES) { bytes.fill(0); throw new Error("This complete backup exceeds its supported size. Nothing was omitted."); }
  // The capsule now owns independent bytes for the entire captured run.
  for (const page of history.pages) releaseScratch(page.box.ciphertext);
  releaseScratch(snapshot.ciphertext);
  const capsule: Snapshot = {epoch: snapshot.epoch, revision: crypto.randomUUID(),
    credential: snapshot.credential ?? "passphrase", salt: snapshot.salt.slice(),
    iv: crypto.getRandomValues(new Uint8Array(12)), ciphertext: new ArrayBuffer(0)};
  try {
    capsule.ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv: capsule.iv,
      additionalData: aad(profile.id, capsule, version)}, key, bytes);
  } finally { bytes.fill(0); releaseScratch(bytes.buffer); }
  signal?.throwIfAborted();
  try { return serializeBackup(profile, capsule, version); }
  finally { releaseScratch(capsule.ciphertext); }
}

export interface RecoveredWorkspace {
  snapshot: Snapshot;
  archive: ImportedArchive;
  history?: HistoryBackup;
}

function readPayload(bytes: Uint8Array, backup: PortableBackup) {
  if (backup.recoveryVersion === 5) return unpackHistory(bytes, backup.profile.id, backup.snapshot);
  const payload = object(JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes)));
  if (payload.format !== "offline.history-recovery" || payload.version !== 1) throw new Error("This recovery payload is unsupported.");
  const original = parseBackup(JSON.stringify({format: "offline.encrypted-backup", version: 2,
    profile: backup.profile, snapshot: payload.snapshot}));
  if (original.snapshot.epoch !== backup.snapshot.epoch ||
    encode64(original.snapshot.salt) !== encode64(backup.snapshot.salt) ||
    (original.snapshot.credential ?? "passphrase") !== backup.snapshot.credential) {
    throw new Error("The recovery credential or generation does not match.");
  }
  const history = decodeHistory(payload.history);
  const size = history.pages.reduce((n, page) => n + page.box.ciphertext.byteLength,
    original.snapshot.ciphertext.byteLength + history.head.box.ciphertext.byteLength);
  if (size > LEGACY_HISTORY_BYTES) throw new Error("The legacy history backup is too large.");
  return {snapshot: original.snapshot, history, reader: backup.recoveryVersion === 4};
}

/** Authenticate the container, original snapshot, complete checkpoint and every page. */
export async function openWorkspaceBackup(backup: PortableBackup, key: CryptoKey,
  signal?: AbortSignal): Promise<RecoveredWorkspace> {
  signal?.throwIfAborted();
  if (backup.recoveryVersion === 6) throw new Error("Select the complete streamed backup file.");
  if (!backup.recovery) {
    const archive = await unseal(backup.profile.id, backup.snapshot, key);
    validateRecoveredArchive(archive);
    signal?.throwIfAborted();
    return {snapshot: backup.snapshot, archive};
  }
  const limit = backup.recoveryVersion === 5 ? MAX_CIPHER_BYTES : MAX_RECOVERY_BYTES + 16;
  if (backup.snapshot.ciphertext.byteLength > limit) throw new Error("The recovery capsule is too large.");
  const bytes = new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: backup.snapshot.iv,
    additionalData: aad(backup.profile.id, backup.snapshot, backup.recoveryVersion ?? 3)}, key, backup.snapshot.ciphertext));
  let decoded;
  try {
    signal?.throwIfAborted();
    decoded = readPayload(bytes, backup);
  } finally { bytes.fill(0); releaseScratch(bytes.buffer); }
  const {snapshot, history, reader} = decoded;
  const archive = await unseal(backup.profile.id, snapshot, key);
  validateRecoveredArchive(archive);
  const manifest = await HistoryStore.verifyBackup(backup.profile.id, snapshot, key, history, signal);
  if (!!manifest.readerRevision !== reader) throw new Error("The recovery page format does not match its container.");
  if (archive.sourceSha256 && archive.sourceSha256 !== manifest.sourceSha256) throw new Error("The recovery sources do not match.");
  signal?.throwIfAborted();
  return {snapshot, archive, history};
}

export async function restoreRecoveredWorkspace(owner: string, recovered: RecoveredWorkspace,
  key: CryptoKey, signal?: AbortSignal): Promise<void> {
  // Reauthenticate at the persistence boundary, including callers outside the UI.
  validateRecoveredArchive(await unseal(owner, recovered.snapshot, key));
  signal?.throwIfAborted();
  try {
    if (recovered.history) await HistoryStore.restoreBackup(owner, recovered.snapshot, key, recovered.history, signal);
    else await saveSnapshot(owner, recovered.snapshot, null, signal);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "QuotaExceededError") {
      throw new DOMException("Storage is full. Free space on this device, then restore the encrypted backup again.", cause.name);
    }
    throw cause;
  }
}
