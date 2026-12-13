import {
  EMBEDDED_PHOTO_DIMENSIONS, MAX_EMBEDDED_PHOTOS, type ImageIndex,
  packImageVector, selectionDigest, unpackImageVector, validateImageIndex,
} from "./image-checkpoints";
import type { EmbeddedBundle } from "./embedded-ai";
import { embeddedModelRevision, embedImageWithBundledModel, embedWithBundledModel } from "./embedded-ai";
import { invoke } from "@tauri-apps/api/core";

export { EMBEDDED_PHOTO_DIMENSIONS, MAX_EMBEDDED_PHOTOS };
export const MAX_PHOTO_DIRECTORY_SCAN = 250;


interface PhotoMember { path: string; kind: string; zipIndex: number }
interface PhotoPage { entries: PhotoMember[]; total: number; offset: number }
interface ArchiveImage { mime: string; data: string }
export interface PhotoMatch { id: string; reason: string }
interface PhotoSearchResult { matches: PhotoMatch[]; skipped: number }

type NativeInvoke = <T>(cmd: string, args: Record<string, unknown>) => Promise<T>;

function validVector(v: number[]): boolean {
  return v.length === EMBEDDED_PHOTO_DIMENSIONS &&
    v.every(n => Number.isFinite(n));
}

export function cosineScore(left: number[], right: number[]): number {
  if (!validVector(left) || !validVector(right)) {
    throw new Error("Image and text embeddings have incompatible dimensions.");
  }
  let dot = 0, leftNorm = 0, rightNorm = 0;
  for (let i = 0; i < EMBEDDED_PHOTO_DIMENSIONS; i++) {
    const a = left[i]!, b = right[i]!;
    dot += a * b; leftNorm += a * a; rightNorm += b * b;
  }
  if (!leftNorm || !rightNorm) return 0;
  return Math.max(-1, Math.min(1, dot / Math.sqrt(leftNorm * rightNorm)));
}

export function decodeLocalPhoto(data: string): Uint8Array {
  if (data.length > Math.ceil((4 * 1024 * 1024) / 3) * 4 + 8) {
    throw new Error("The photo exceeded the local image input safety limit.");
  }
  const binary = atob(data);
  if (binary.length < 16 || binary.length > 4 * 1024 * 1024) {
    throw new Error("The photo is empty or exceeds the local safety limit.");
  }
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function isPhotoDecodeFailure(error: unknown, bytes: Uint8Array, mime: string): Promise<boolean> {
  if (/(?:failed|unable|could not) to decode (?:the )?(?:input )?(?:image|photo)\b|\b(?:image|photo) decoding failed\b|\bdecoder rejected (?:the )?(?:image|photo)\b/i.test(String(error))) {
    return true;
  }
  // Some runtimes report an opaque error. Check the input only after a failure
  // so successful comparisons never pay for a second image decode.
  if (typeof createImageBitmap !== "function") return false;
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }));
    bitmap.close();
    return false;
  } catch (cause) {
    return cause instanceof DOMException && cause.name === "InvalidStateError";
  }
}

interface PhotoRecovery {
  sourceSha256: string;
  index?: ImageIndex;
  pause: () => boolean;
  save: (index: ImageIndex) => Promise<void>;
}

interface SearchOptions {
  recovery?: PhotoRecovery & { revision: string };
  token: string;
  query: string;
  shouldStop: () => boolean;
  progress: (done: number, total: number) => void;
  list: NativeInvoke;
  read: NativeInvoke;
  embedText: (query: string) => Promise<number[]>;
  embedImage: (bytes: Uint8Array) => Promise<number[]>;
}

export async function rankLocalPhotoMatches(options: SearchOptions): Promise<PhotoSearchResult> {
  const { token, query, shouldStop, progress, list, read, embedText, embedImage } = options;
  if (!token || !query.trim() || query.length > 250) {
    throw new Error("Enter a short photo search phrase and select the current workspace's ZIP.");
  }
  // Enumerate metadata only, never extract ZIP contents. Exclude GIF/WebP and
  // stop after 24 supported photos or 250 directory candidates per query.
  const selected: PhotoMember[] = [];
  let total: number | undefined;
  for (let offset = 0; offset < MAX_PHOTO_DIRECTORY_SCAN &&
       selected.length < MAX_EMBEDDED_PHOTOS;) {
    if (shouldStop()) return { matches: [], skipped: 0 };
    const limit = Math.min(50, MAX_PHOTO_DIRECTORY_SCAN - offset);
    const page = await list<PhotoPage>("list_archive_photos", {
      token, offset, limit, query: "",
    });
    if (shouldStop()) return { matches: [], skipped: 0 };
    if (!Number.isSafeInteger(page.total) || page.total < 0 ||
        (total !== undefined && page.total !== total) || page.offset !== offset ||
        page.entries.length > limit || offset + page.entries.length > page.total ||
        (!page.entries.length && offset < page.total)) {
      throw new Error("The selected ZIP's photo listing is inconsistent.");
    }
    total = page.total;
    if (!page.entries.length) break;
    for (const photo of page.entries) {
      if (selected.length >= MAX_EMBEDDED_PHOTOS) break;
      if (/\.(?:jpe?g|png)$/i.test(photo.path) &&
          Number.isSafeInteger(photo.zipIndex) && photo.zipIndex >= 0) {
        if (selected.some(other => other.zipIndex === photo.zipIndex || other.path === photo.path)) {
          throw new Error("The selected ZIP's photo listing is ambiguous.");
        }
        selected.push(photo);
      }
    }
    offset += page.entries.length;
    if (offset >= page.total) break;
  }
  if (!selected.length) return { matches: [], skipped: 0 };
  if (shouldStop()) return { matches: [], skipped: 0 };
  const queryVector = await embedText(query);
  if (!validVector(queryVector)) {
    throw new Error("The local model returned an invalid text embedding.");
  }

  const recovery = options.recovery;
  const identity = recovery && await selectionDigest(selected);
  if (shouldStop()) return { matches: [], skipped: 0 };
  const previous = recovery?.index;
  const slots: ImageIndex["slots"] = [];
  if (previous && previous.sourceSha256 === recovery?.sourceSha256 &&
      previous.modelRevision === recovery.revision && previous.selectionSha256 === identity &&
      previous.total === selected.length) {
    validateImageIndex(previous, recovery.sourceSha256);
    slots.push(...previous.slots);
  }

  let committed = slots.length;
  async function saveProgress() {
    if (!recovery || !identity || committed === slots.length || shouldStop()) return;
    const index: ImageIndex = {
      version: 1, sourceSha256: recovery.sourceSha256, selectionSha256: identity,
      modelRevision: recovery.revision, total: selected.length, slots: [...slots],
    };
    validateImageIndex(index, recovery.sourceSha256);
    await recovery.save(index);
    committed = slots.length;
  }

  async function processPhoto(item: PhotoMember): Promise<string | null> {
    let photo: ArchiveImage;
    try {
      photo = await read<ArchiveImage>("read_archive_ai_image", {
        token, member: item.path, index: item.zipIndex,
      });
    } catch (error) {
      if (shouldStop()) return null;
      if (!/25-megapixel safety limit|image header is damaged|4 MiB preview safety limit|not a supported JPEG, PNG|JPEG and PNG images only|archived image could not be read/.test(String(error))) {
        throw error;
      }
      return null;
    }
    if (shouldStop()) return null;
    if (photo.mime !== "image/jpeg" && photo.mime !== "image/png") {
      throw new Error("Native photo validation returned an unsupported format.");
    }
    const bytes = decodeLocalPhoto(photo.data);
    let vector: number[];
    try {
      vector = await embedImage(bytes);
    } catch (error) {
      if (shouldStop() || await isPhotoDecodeFailure(error, bytes, photo.mime)) return null;
      throw error;
    }
    return packImageVector(vector);
  }

  progress(slots.length, selected.length);
  while (slots.length < selected.length && !shouldStop() && !recovery?.pause()) {
    const slot = await processPhoto(selected[slots.length]!);
    if (shouldStop()) return { matches: [], skipped: 0 };
    slots.push(slot);
    progress(slots.length, selected.length);
    // Each write seals the whole preview. Bound writes while saving the first result early.
    if (slots.length === 1 || slots.length - committed >= 4) await saveProgress();
  }
  await saveProgress();
  if (shouldStop() || slots.length !== selected.length) return { matches: [], skipped: 0 };

  // Only complete indexes can answer queries. Re-score each query from the same
  // Float32 representation for both fresh and resumed searches.
  const scores = slots.flatMap((slot, index) => slot === null ? [] : [{
    id: selected[index]!.path, score: cosineScore(queryVector, unpackImageVector(slot)),
  }]);
  const skipped = slots.length - scores.length;
  scores.sort((a, b) => b.score - a.score);
  const matches = scores.slice(0, 8).map(result => ({
    id: result.id,
    reason: "Local image similarity " + result.score.toFixed(3) + " · EmbeddingGemma 2",
  }));
  return { matches, skipped };
}

/** Production adapter: only local Tauri IPC and the packaged in-app model. */
export async function searchBundledPhotos(
  bundle: EmbeddedBundle, token: string, query: string,
  shouldStop: () => boolean, progress: (done: number, total: number) => void,
  recovery?: PhotoRecovery,
): Promise<PhotoSearchResult> {
  const revision = embeddedModelRevision(bundle);
  return rankLocalPhotoMatches({
    recovery: recovery && { ...recovery, revision },
    token, query, shouldStop, progress,
    list: <T>(cmd: string, args: Record<string, unknown>) => invoke<T>(cmd, args),
    read: <T>(cmd: string, args: Record<string, unknown>) => invoke<T>(cmd, args),
    embedText: async text => {
      const response = await embedWithBundledModel(bundle, [text], true);
      if (response.modelRevision !== revision) throw new Error("The local model changed.");
      return response.vectors[0] ?? [];
    },
    embedImage: async bytes => {
      const response = await embedImageWithBundledModel(bundle, bytes);
      if (response.modelRevision !== revision) throw new Error("The local model changed.");
      return response.vector;
    },
  });
}
