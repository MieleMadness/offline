import { validateFaceReferences, type FaceBox } from "./face-data";

export interface FaceIndexContext {
  owner: string;
  epoch: string;
  sourceSha256: string;
  modelRevision: string;
  page: number;
}
export interface IndexedFacePhoto {
  member: string;
  photoSha256: string;
  faces: { box: FaceBox; embedding: number[] }[];
}
export interface EncryptedFacePage { version: 1; iv: Uint8Array; ciphertext: ArrayBuffer }
export type FaceIndexKeyContext = Omit<FaceIndexContext, "page">;
export const FACE_INDEX_PAGE_BYTES = 1024 * 1024;
export const FACE_INDEX_PAGE_PHOTOS = 24;
const encoder = new TextEncoder();

function keyAad(context: FaceIndexKeyContext) {
  aad({...context, page: 0}); // Apply the same owner/source/model validation.
  return encoder.encode(JSON.stringify(["offline.face-index.key.v1", context.owner,
    context.epoch, context.sourceSha256, context.modelRevision]));
}
async function wrapIndexKey(context: FaceIndexKeyContext, bytes: Uint8Array, credentialKey: CryptoKey): Promise<EncryptedFacePage> {
  const additionalData = keyAad(context), iv = crypto.getRandomValues(new Uint8Array(12));
  return {version: 1, iv, ciphertext: await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData}, credentialKey, bytes)};
}
async function unwrapIndexBytes(context: FaceIndexKeyContext, wrapped: EncryptedFacePage, credentialKey: CryptoKey): Promise<Uint8Array> {
  const additionalData = keyAad(context);
  if (wrapped?.version !== 1 || !(wrapped.iv instanceof Uint8Array) || wrapped.iv.length !== 12 ||
      !(wrapped.ciphertext instanceof ArrayBuffer) || wrapped.ciphertext.byteLength !== 48) {
    throw new Error("Invalid wrapped face-index key.");
  }
  return new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: wrapped.iv, additionalData}, credentialKey, wrapped.ciphertext));
}
/** Caller must commit the wrapper with the index manifest, never plaintext key bytes. */
export async function createFaceIndexKey(context: FaceIndexKeyContext, credentialKey: CryptoKey) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  try {
    const wrapped = await wrapIndexKey(context, bytes, credentialKey);
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
    return {key, wrapped};
  } finally { bytes.fill(0); }
}
export async function openFaceIndexKey(context: FaceIndexKeyContext, wrapped: EncryptedFacePage, credentialKey: CryptoKey): Promise<CryptoKey> {
  const bytes = await unwrapIndexBytes(context, wrapped, credentialKey);
  try { return await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]); }
  finally { bytes.fill(0); }
}
/** Pure crypto operation. A future store must atomically commit wrapper + credential. */
export async function rewrapFaceIndexKey(context: FaceIndexKeyContext, wrapped: EncryptedFacePage, oldKey: CryptoKey, newKey: CryptoKey): Promise<EncryptedFacePage> {
  const bytes = await unwrapIndexBytes(context, wrapped, oldKey);
  try { return await wrapIndexKey(context, bytes, newKey); }
  finally { bytes.fill(0); }
}

function aad(context: FaceIndexContext): Uint8Array {
  if (!/^[a-zA-Z0-9-]{1,100}$/.test(context.owner) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(context.epoch) ||
      !/^[a-f0-9]{64}$/.test(context.sourceSha256) ||
      !/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(context.modelRevision) ||
      !Number.isSafeInteger(context.page) || context.page < 0) throw new Error("Invalid face-index page context.");
  return encoder.encode(JSON.stringify(["offline.face-index.page.v1", context.owner,
    context.epoch, context.sourceSha256, context.modelRevision, context.page]));
}
function validate(value: unknown, context: FaceIndexContext): asserts value is IndexedFacePhoto[] {
  if (!Array.isArray(value) || value.length > FACE_INDEX_PAGE_PHOTOS) throw new Error("Invalid face-index photo page.");
  const members = new Set<string>();
  for (const photo of value) {
    if (!photo || typeof photo.member !== "string" || !photo.member || photo.member.length > 4096 ||
        photo.member.startsWith("/") || photo.member.includes("\\") || photo.member.includes(":") ||
        /[\u0000-\u001f\u007f]/.test(photo.member) || photo.member.split("/").some((part: string) => !part || part === ".." || part === ".") ||
        members.has(photo.member) || typeof photo.photoSha256 !== "string" || !/^[a-f0-9]{64}$/.test(photo.photoSha256) ||
        !Array.isArray(photo.faces) || photo.faces.length > 20 ||
        Object.keys(photo).some(key => !["member", "photoSha256", "faces"].includes(key))) throw new Error("Invalid indexed photo metadata.");
    members.add(photo.member);
    const references = photo.faces.map((face: {box: FaceBox; embedding: number[]}, index: number) => {
      if (!face || Object.keys(face).some(key => !["box", "embedding"].includes(key))) throw new Error("Invalid indexed face fields.");
      return { id: String(index), name: "index", member: photo.member, photoSha256: photo.photoSha256,
        sourceSha256: context.sourceSha256, modelRevision: context.modelRevision, box: face.box, embedding: face.embedding };
    });
    validateFaceReferences(references, context.sourceSha256);
  }
}

/** Codec only: no IndexedDB writes or inference. Caller must authenticate the ZIP
 * and supply the active workspace's key. Never use history's single checkpoint. */
export async function encryptFacePage(context: FaceIndexContext, photos: IndexedFacePhoto[], key: CryptoKey): Promise<EncryptedFacePage> {
  const additionalData = aad(context);
  validate(photos, context);
  const bytes = encoder.encode(JSON.stringify(photos));
  try {
    if (bytes.byteLength > FACE_INDEX_PAGE_BYTES) throw new Error("Face-index page exceeds 1 MiB.");
    validate(JSON.parse(new TextDecoder().decode(bytes)), context);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return {version: 1, iv, ciphertext: await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData}, key, bytes)};
  } finally { bytes.fill(0); }
}
export async function decryptFacePage(context: FaceIndexContext, page: EncryptedFacePage, key: CryptoKey): Promise<IndexedFacePhoto[]> {
  const additionalData = aad(context);
  if (page?.version !== 1 || !(page.iv instanceof Uint8Array) || page.iv.length !== 12 ||
      !(page.ciphertext instanceof ArrayBuffer) || page.ciphertext.byteLength < 16 ||
      page.ciphertext.byteLength > FACE_INDEX_PAGE_BYTES + 16) throw new Error("Invalid encrypted face-index page.");
  const bytes = new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: page.iv, additionalData}, key, page.ciphertext));
  try {
    const photos: unknown = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes));
    validate(photos, context);
    return photos;
  } finally { bytes.fill(0); }
}
