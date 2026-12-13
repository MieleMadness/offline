// Bump the schema when selection order, image preprocessing or encoding changes.
// The encrypted snapshot supplies owner and generation. No handles or paths persist.
export const MAX_EMBEDDED_PHOTOS = 24;
export const EMBEDDED_PHOTO_DIMENSIONS = 768;
const digest = /^[a-f0-9]{64}$/;
const bytesPerVector = EMBEDDED_PHOTO_DIMENSIONS * 4;

export interface ImageIndex {
  version: 1;
  sourceSha256: string;
  selectionSha256: string;
  modelRevision: string;
  total: number;
  // Each slot represents one visited candidate. Null means unreadable.
  slots: (string | null)[];
}

export async function selectionDigest(entries: { path: string; zipIndex: number }[]) {
  const data = JSON.stringify(entries.map(item => [item.zipIndex, item.path]));
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}

// Keep MediaPipe's Float32 precision. Text quantization can reverse close rankings.
export function packImageVector(vector: number[]): string {
  if (vector.length !== EMBEDDED_PHOTO_DIMENSIONS || !vector.every(Number.isFinite)) {
    throw new Error("Invalid image vector dimensions or values.");
  }
  const data = new DataView(new ArrayBuffer(bytesPerVector));
  let nonzero = false;
  for (let i = 0; i < vector.length; i++) {
    const value = Math.fround(vector[i]!);
    if (!Number.isFinite(value)) throw new Error("Invalid image vector value.");
    if (value !== 0) nonzero = true;
    data.setFloat32(i * 4, value, true);
  }
  if (!nonzero) throw new Error("Empty image vector.");
  return btoa(String.fromCharCode(...new Uint8Array(data.buffer)));
}

export function unpackImageVector(encoded: string): number[] {
  if (typeof encoded !== "string" || encoded.length !== bytesPerVector / 3 * 4 ||
      !/^[A-Za-z0-9+/]+$/.test(encoded)) throw new Error("Invalid image vector encoding.");
  const raw = atob(encoded);
  const view = new DataView(Uint8Array.from(raw, c => c.charCodeAt(0)).buffer);
  const vector = Array.from({length: EMBEDDED_PHOTO_DIMENSIONS}, (_, i) => view.getFloat32(i * 4, true));
  if (!vector.every(Number.isFinite) || !vector.some(n => n !== 0)) throw new Error("Damaged image vector.");
  return vector;
}

export function validateImageIndex(value: unknown, source: unknown): asserts value is ImageIndex {
  const index = value as ImageIndex;
  if (!index || index.version !== 1 || typeof source !== "string" || !digest.test(source) ||
      source !== index.sourceSha256 || typeof index.selectionSha256 !== "string" ||
      !digest.test(index.selectionSha256) || typeof index.modelRevision !== "string" ||
      !/^mediapipe:\d{1,5}\.\d{1,5}\.\d{1,5}:[a-f0-9]{64}$/.test(index.modelRevision) ||
      !Number.isInteger(index.total) || index.total < 1 || index.total > MAX_EMBEDDED_PHOTOS ||
      !Array.isArray(index.slots) || !index.slots.length || index.slots.length > index.total ||
      Object.keys(index).length !== 6) {
    throw new Error("Invalid image index or original ZIP fingerprint.");
  }
  for (const slot of index.slots) if (slot !== null) unpackImageVector(slot);
}
