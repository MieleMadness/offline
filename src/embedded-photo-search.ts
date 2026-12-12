/**
 * Bounded image similarity using Offline's approved locally packaged model.
 * No thumbnails, photo vectors, or archive bytes are stored outside this call.
 * The UI must inspect the owner's ZIP inventory before invoking this module.
 */
import type { EmbeddedBundle } from "./embedded-ai";
import { embedImageWithBundledModel, embedWithBundledModel } from "./embedded-ai";
import { invoke } from "@tauri-apps/api/core";

export const MAX_EMBEDDED_PHOTOS = 24;
export const MAX_PHOTO_DIRECTORY_SCAN = 250;
export const EMBEDDED_PHOTO_DIMENSIONS = 768;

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

interface SearchOptions {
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
  for (let offset = 0; offset < MAX_PHOTO_DIRECTORY_SCAN &&
       selected.length < MAX_EMBEDDED_PHOTOS;) {
    if (shouldStop()) return { matches: [], skipped: 0 };
    const page = await list<PhotoPage>("list_archive_photos", {
      token, offset, limit: 50, query: "",
    });
    if (shouldStop()) return { matches: [], skipped: 0 };
    if (!Number.isSafeInteger(page.total) || page.total < 0 ||
        page.entries.length > 50 || page.offset !== offset) {
      throw new Error("The selected ZIP's photo listing is inconsistent.");
    }
    if (!page.entries.length) break;
    for (const photo of page.entries) {
      if (selected.length >= MAX_EMBEDDED_PHOTOS) break;
      if (/\.(?:jpe?g|png)$/i.test(photo.path) &&
          Number.isSafeInteger(photo.zipIndex) && photo.zipIndex >= 0) {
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

  let skipped = 0;
  const scores: { id: string; score: number }[] = [];
  for (const [index, item] of selected.entries()) {
    if (shouldStop()) return { matches: [], skipped: 0 };
    progress(index, selected.length);
    let photo: ArchiveImage;
    try {
      photo = await read<ArchiveImage>("read_archive_ai_image", {
        token, member: item.path, index: item.zipIndex,
      });
    } catch (error) {
      // A damaged or too-large photo should not abort unrelated family photos.
      // If the ZIP itself changed, subsequent calls will still fail closed.
      if (shouldStop()) return { matches: [], skipped: 0 };
      if (!/25-megapixel safety limit|image header is damaged|4 MiB preview safety limit|not a supported JPEG, PNG|JPEG and PNG images only|archived image could not be read/.test(String(error))) {
        throw error;
      }
      skipped++;
      progress(index + 1, selected.length);
      continue;
    }
    if (shouldStop()) return { matches: [], skipped: 0 };
    if (photo.mime !== "image/jpeg" && photo.mime !== "image/png") {
      throw new Error("Native photo validation returned an unsupported format.");
    }
    const bytes = decodeLocalPhoto(photo.data);
    let vector: number[];
    try {
      vector = await embedImage(bytes);
    } catch (error) {
      if (shouldStop()) return { matches: [], skipped: 0 };
      const unreadable = await isPhotoDecodeFailure(error, bytes, photo.mime);
      if (shouldStop()) return { matches: [], skipped: 0 };
      if (!unreadable) throw error;
      skipped++;
      progress(index + 1, selected.length);
      continue;
    }
    if (shouldStop()) return { matches: [], skipped: 0 };
    scores.push({ id: item.path, score: cosineScore(queryVector, vector) });
    progress(index + 1, selected.length);
  }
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
): Promise<PhotoSearchResult> {
  return rankLocalPhotoMatches({
    token, query, shouldStop, progress,
    list: <T>(cmd: string, args: Record<string, unknown>) => invoke<T>(cmd, args),
    read: <T>(cmd: string, args: Record<string, unknown>) => invoke<T>(cmd, args),
    embedText: async text => {
      const response = await embedWithBundledModel(bundle, [text], true);
      return response.vectors[0] ?? [];
    },
    embedImage: async bytes => (await embedImageWithBundledModel(bundle, bytes)).vector,
  });
}
