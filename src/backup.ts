import {validateFavorites} from "./favorites";
import { isInteraction, validEngagement } from "./engagement";
import { SECTION_IDS } from "./archive";
import { PROFILE_COLORS, cleanProfileName, type FamilyProfile, type ProfileColor } from "./profiles";
import type { ImportedArchive } from "./social-model";
import { validateImageIndex } from "./image-checkpoints";
import { validateTextIndexes } from "./text-checkpoints";
import { MAX_CIPHER_BYTES } from "./storage-limits";
import type { Snapshot } from "./vault";
import { validateFaceReferences } from "./face-data";

// The profile metadata is visible. The imported social records remain inside AES-GCM ciphertext.
const FORMAT = "offline.encrypted-backup";
const MAX_BACKUP_CHARS = 128 * 1024 * 1024;
const CHUNK = 24_576; // divisible by 3 and 4, so chunked base64 is seamless

export interface PortableBackup {
  profile: FamilyProfile;
  snapshot: Snapshot;
  /** Version 3 uses a separately authenticated recovery capsule, not a vault snapshot. */
  recovery?: true;
  recoveryVersion?: 3 | 4 | 5 | 6;
}

export function encode64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & {toBase64?: () => string};
  if (native.toBase64) return native.toBase64();
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    const part = bytes.subarray(offset, offset + CHUNK);
    chunks.push(btoa(String.fromCharCode(...part)));
  }
  return chunks.join("");
}

export function decode64(raw: unknown, maxBytes: number): Uint8Array {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > Math.ceil(maxBytes / 3) * 4 + 4
    || raw.length % 4 !== 0 || !/^[a-zA-Z0-9+/]*={0,2}$/.test(raw)) {
    throw new Error("This backup contains invalid encrypted data.");
  }
  const padding = raw.endsWith("==") ? 2 : raw.endsWith("=") ? 1 : 0;
  const length = raw.length / 4 * 3 - padding;
  if (length < 0 || length > maxBytes) throw new Error("The backup exceeds the supported size.");
  const native = Uint8Array as typeof Uint8Array & {fromBase64?: (text: string) => Uint8Array};
  if (native.fromBase64) {
    const decoded = native.fromBase64(raw);
    if (decoded.byteLength !== length) throw new Error("The backup encoding is invalid.");
    return decoded;
  }
  const output = new Uint8Array(length);
  let offset = 0;
  for (let i = 0; i < raw.length; i += CHUNK) {
    const decoded = atob(raw.slice(i, i + CHUNK));
    for (let j = 0; j < decoded.length; j++) output[offset++] = decoded.charCodeAt(j);
  }
  if (offset !== length) throw new Error("The backup encoding is invalid.");
  return output;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The backup structure is invalid.");
  return value as Record<string, unknown>;
}

/** Format codec only. Live workspace exports must use preparePreviewBackup to
 * check the persisted revision and refuse omission of paginated history. */
export function serializeBackup(profile: FamilyProfile, snapshot: Snapshot, recoveryVersion?: 3 | 4 | 5 | 6): string {
  if (snapshot.ciphertext.byteLength > MAX_CIPHER_BYTES) throw new Error("The saved preview is too large for portable backup.");
  const content = JSON.stringify({
    format: FORMAT, version: recoveryVersion ?? (snapshot.epoch === undefined ? 1 : 2), createdAt: new Date().toISOString(),
    profile,
    snapshot: {
      revision: snapshot.revision, credential: snapshot.credential ?? "passphrase",
      epoch: snapshot.epoch,
      salt: encode64(snapshot.salt), iv: encode64(snapshot.iv),
      ciphertext: encode64(new Uint8Array(snapshot.ciphertext)),
    },
  });
  if (content.length > MAX_BACKUP_CHARS) throw new Error("The encrypted backup exceeds 128 MiB.");
  return content;
}

export function parseBackup(contents: string, streamHeader = false): PortableBackup {
  if (contents.length > MAX_BACKUP_CHARS) throw new Error("The backup exceeds 128 MiB.");
  let root: Record<string, unknown>;
  try { root = record(JSON.parse(contents)); }
  catch { throw new Error("This is not a valid Offline encrypted backup."); }
  if (root.format !== FORMAT || (streamHeader ? root.version !== 6 : ![1, 2, 3, 4, 5].includes(root.version as number))) {
    throw new Error("This backup version or file type is unsupported.");
  }
  const version = root.version as number;
  const owner = record(root.profile);
  if (typeof owner.id !== "string" || !/^[a-zA-Z0-9-]{8,100}$/.test(owner.id)
      || typeof owner.displayName !== "string" || owner.displayName.length > 100
      || !cleanProfileName(owner.displayName)
      || typeof owner.accent !== "string" || !PROFILE_COLORS.includes(owner.accent as ProfileColor)
      || typeof owner.createdAt !== "number" || !Number.isFinite(owner.createdAt) || owner.createdAt < 0) {
    throw new Error("This backup has invalid profile information.");
  }
  const meta = record(root.snapshot);
  if ((version >= 2 && meta.epoch === undefined) || (root.version === 1 && meta.epoch !== undefined)) {
    throw new Error("This backup has unsupported encryption metadata.");
  }
  if (typeof meta.revision !== "string" || !/^[a-zA-Z0-9-]{8,100}$/.test(meta.revision)
      || (meta.credential !== "pin" && meta.credential !== "passphrase")
      || (meta.epoch !== undefined && (typeof meta.epoch !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(meta.epoch)))) {
    throw new Error("This backup has unsupported encryption metadata.");
  }
  const salt = decode64(meta.salt, 16);
  const iv = decode64(meta.iv, 12);
  if (salt.byteLength !== 16 || iv.byteLength !== 12) throw new Error("This backup has invalid encryption parameters.");
  const cipher = decode64(meta.ciphertext, MAX_CIPHER_BYTES);
  if (cipher.byteLength < 16) throw new Error("This backup has no authenticated encrypted content.");
  return {
    ...(version >= 3 ? {recovery: true as const, recoveryVersion: root.version as 3 | 4 | 5 | 6} : {}),
    profile: {
      id: owner.id, displayName: cleanProfileName(owner.displayName),
      accent: owner.accent as ProfileColor, createdAt: owner.createdAt,
    },
    snapshot: {
      revision: meta.revision, credential: meta.credential,
      ...(typeof meta.epoch === "string" ? { epoch: meta.epoch } : {}),
      salt, iv, ciphertext: cipher.buffer,
    },
  };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isTimestamp(value: unknown): boolean {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function isArchiveSection(value: unknown): boolean {
  return SECTION_IDS.some(section => section === value);
}

function validateInventory(report: Record<string, unknown>): void {
  if (typeof report.archiveName !== "string" || report.archiveName.length > 1_000
      || typeof report.formatHint !== "string"
      || !isCount(report.totalFiles) || !isCount(report.totalUncompressedBytes)
      || !isCount(report.displayedFiles)
      || !Array.isArray(report.entries) || report.entries.length > 5_000
      || report.displayedFiles !== report.entries.length || report.displayedFiles > report.totalFiles
      || !Array.isArray(report.sections) || report.sections.length > 100) {
    throw new Error("The decrypted backup inventory is malformed.");
  }
  for (const entry of report.entries) {
    const item = record(entry);
    if (typeof item.path !== "string" || !item.path || !isArchiveSection(item.section)
        || !isCount(item.bytes) || typeof item.kind !== "string"
        || (item.zipIndex !== undefined && !isCount(item.zipIndex))) {
      throw new Error("The decrypted backup contains a malformed inventory entry.");
    }
  }
  for (const section of report.sections) {
    const item = record(section);
    if (!isArchiveSection(item.id) || typeof item.label !== "string"
        || !isCount(item.count) || !isCount(item.bytes)) {
      throw new Error("The decrypted backup contains a malformed inventory section.");
    }
  }
}

/** Validate decrypted JSON before saving a recovery. Unlock uses openSavedArchive. */
export function validateRecoveredArchive(value: unknown): asserts value is ImportedArchive {
  validateArchive(value, true);
}

/** Unlock only. Search indexes can be built again, so an invalid one must not
 * block the archive. Everything else is checked exactly as for a restore. The
 * caller keeps the stored ciphertext unchanged until the next save. */
export function openSavedArchive(value: unknown): {archive: ImportedArchive; indexDropped: boolean} {
  validateArchive(value, false);
  const archive = {...value as ImportedArchive};
  const valid = (check: () => void) => { try { check(); return true; } catch { return false; } };
  let indexDropped = false;
  if (archive.imageIndex !== undefined && !valid(() => validateImageIndex(archive.imageIndex, archive.sourceSha256))) {
    delete archive.imageIndex;
    indexDropped = true;
  }
  if (!valid(() => validateTextIndexes(archive.textIndex, archive.textCheckpoint, archive.sourceSha256))) {
    indexDropped = true;
    // Keep whichever of the two is still usable on its own.
    if (!valid(() => validateTextIndexes(archive.textIndex, undefined, archive.sourceSha256))) delete archive.textIndex;
    if (!valid(() => validateTextIndexes(archive.textIndex, archive.textCheckpoint, archive.sourceSha256))) delete archive.textCheckpoint;
  }
  return {archive, indexDropped};
}

function validateArchive(value: unknown, indexes: boolean): void {
  const root = record(value);
  if (root.sourceSha256 !== undefined && (typeof root.sourceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(root.sourceSha256))) {
    throw new Error("The backup source fingerprint is malformed.");
  }
  if (root.faceReferences !== undefined) validateFaceReferences(root.faceReferences, root.sourceSha256);
  validateInventory(record(root.report));
  const social = record(root.social);
  if (!Array.isArray(social.posts) || social.posts.length > 20_000
      || !Array.isArray(social.conversations) || social.conversations.length > 20_000
      || !Array.isArray(social.dataCategories) || social.dataCategories.length > 500
      || !isCount(social.filesRead) || !isCount(social.jsonFilesRead)
      || !isCount(social.htmlFilesRead) || !isCount(social.filesSkipped)
      || typeof social.formatHint !== "string" || !isStringArray(social.warnings)) {
    throw new Error("The decrypted backup contains unsupported social data.");
  }
  if (root.favorites !== undefined) validateFavorites(root.favorites, value as ImportedArchive);
  // Older backups may omit the index and the media path lists.
  if (indexes) {
    if (root.imageIndex !== undefined) validateImageIndex(root.imageIndex, root.sourceSha256);
    validateTextIndexes(root.textIndex, root.textCheckpoint, root.sourceSha256);
  }
  for (const post of social.posts) {
    const item = record(post);
    if (typeof item.id !== "string" || typeof item.text !== "string"
        || typeof item.sourcePath !== "string" || !isCount(item.mediaCount)
        || (item.engagement !== undefined && (!item.sourcePath.toLowerCase().endsWith(".json") || !validEngagement(item.engagement)))
        || !isTimestamp(item.timestamp) || (item.author !== null && typeof item.author !== "string")
        || (item.mediaPaths !== undefined && !isStringArray(item.mediaPaths))) {
      throw new Error("The decrypted backup contains a malformed post.");
    }
  }
  let messageCount = 0;
  for (const conversation of social.conversations) {
    const chat = record(conversation);
    if (typeof chat.id !== "string" || typeof chat.title !== "string"
        || !isTimestamp(chat.lastTimestamp) || !isStringArray(chat.participants)
        || !Array.isArray(chat.messages)) {
      throw new Error("The decrypted backup contains a malformed conversation.");
    }
    messageCount += chat.messages.length;
    if (messageCount > 100_000) throw new Error("The restored message preview is too large.");
    for (const message of chat.messages) {
      const item = record(message);
      if (typeof item.id !== "string" || typeof item.sender !== "string"
          || typeof item.text !== "string" || !isCount(item.attachments)
          || !isTimestamp(item.timestamp)
          || (item.mediaPaths !== undefined && !isStringArray(item.mediaPaths))) {
        throw new Error("The decrypted backup contains a malformed message.");
      }
    }
  }
  for (const category of social.dataCategories) {
    const entry = record(category);
    if (typeof entry.id !== "string" || typeof entry.label !== "string"
        || !isCount(entry.fileCount) || !Array.isArray(entry.records)) {
      throw new Error("The decrypted backup contains a malformed data category.");
    }
    for (const candidate of entry.records) {
      const item = record(candidate);
      if (typeof item.title !== "string" || typeof item.detail !== "string"
          || typeof item.sourcePath !== "string" || !isTimestamp(item.timestamp)
          || (item.interaction !== undefined && (entry.id !== "engagement" ||
            !item.sourcePath.toLowerCase().endsWith(".json") || !isInteraction(item.interaction)))) {
        throw new Error("The decrypted backup contains a malformed data record.");
      }
    }
  }
}

export function recoveredProfileName(owner: FamilyProfile, existing: readonly FamilyProfile[]): string {
  const used = new Set(existing.map(p => p.displayName.toLocaleLowerCase()));
  if (!used.has(owner.displayName.toLocaleLowerCase())) return owner.displayName;
  for (let i = 2; i <= 99; i++) {
    const suffix = " (restored " + i + ")";
    const candidate = owner.displayName.slice(0, 50 - suffix.length) + suffix;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
  throw new Error("Too many profiles share this name.");
}

/** Replacement approval applies only to the session preview shown during restore. */
export function requireSessionPreviewConfirmation(
  current: ImportedArchive | null, confirmed: ImportedArchive | null,
): void {
  if (current && current !== confirmed) {
    throw new Error("Confirm replacement of the current session preview before restoring.");
  }
}
