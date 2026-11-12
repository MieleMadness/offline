import manifest from "../models/faces.manifest.json";
export const FACE_MODEL_REVISION = manifest.models
  .map((model) => model.sha256)
  .join(":");
export const FACE_DIMENSIONS = 128;
export type FaceBox = [number, number, number, number];
export interface FaceReference {
  id: string;
  name: string;
  sourceSha256: string;
  photoSha256: string;
  member: string;
  box: FaceBox;
  modelRevision: string;
  embedding: number[];
}
export interface FoundFace {
  photo: string;
  photoSha256: string;
  box: FaceBox;
  embedding: number[];
  thumbnail: string;
}
export interface FaceGroup {
  id: string;
  faces: FoundFace[];
}
export function normalizedFace(vector: readonly number[]): number[] {
  if (
    vector.length !== FACE_DIMENSIONS ||
    vector.some((value) => !Number.isFinite(value))
  )
    throw new Error("The face model returned an incompatible vector.");
  const norm = Math.hypot(...vector);
  if (!Number.isFinite(norm) || norm < 1e-8)
    throw new Error("The face model returned an empty vector.");
  return vector.map((value) => value / norm);
}
export function faceSimilarity(
  a: readonly number[],
  b: readonly number[],
): number {
  const left = normalizedFace(a),
    right = normalizedFace(b);
  return Math.max(
    -1,
    Math.min(
      1,
      left.reduce((sum, value, index) => sum + value * right[index]!, 0),
    ),
  );
}
/** Conservative candidate grouping; two faces in one photo can never merge. */
export function groupFaces(faces: FoundFace[]): FaceGroup[] {
  const groups: FaceGroup[] = [];
  for (const face of faces) {
    const ranked = groups
      .filter((group) =>
        group.faces.every((other) => other.photo !== face.photo),
      )
      .map((group) => ({
        group,
        score: Math.min(
          ...group.faces.map((other) =>
            faceSimilarity(other.embedding, face.embedding),
          ),
        ),
      }))
      .sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (
      best &&
      best.score >= 0.65 &&
      best.score - (ranked[1]?.score ?? -1) >= 0.05
    )
      best.group.faces.push(face);
    else groups.push({ id: String(groups.length), faces: [face] });
  }
  return groups;
}
export function suggestPerson(
  face: FoundFace,
  references: readonly FaceReference[],
): FaceReference | null {
  const ranked = references
    .filter((reference) => reference.modelRevision === FACE_MODEL_REVISION)
    .map((reference) => ({
      reference,
      score: faceSimilarity(face.embedding, reference.embedding),
    }))
    .sort((a, b) => b.score - a.score);
  return ranked[0] &&
    ranked[0].score >= 0.65 &&
    ranked[0].score - (ranked[1]?.score ?? -1) >= 0.05
    ? ranked[0].reference
    : null;
}
export function validateFaceReferences(
  value: unknown,
  sourceSha256: unknown,
): asserts value is FaceReference[] {
  if (
    !Array.isArray(value) ||
    value.length > 16_384 ||
    typeof sourceSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(sourceSha256)
  )
    throw new Error("Face references have invalid source metadata.");
  const ids = new Set<string>();
  for (const reference of value) {
    if (
      !reference ||
      typeof reference.id !== "string" ||
      reference.id.length > 100 ||
      !reference.id ||
      ids.has(reference.id) ||
      typeof reference.name !== "string" ||
      !reference.name.trim() ||
      reference.name.length > 80 ||
      /[\u0000-\u001f\u007f]/.test(reference.name) ||
      reference.sourceSha256 !== sourceSha256 ||
      typeof reference.photoSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(reference.photoSha256) ||
      typeof reference.member !== "string" ||
      reference.member.length > 4096 ||
      !reference.member ||
      typeof reference.modelRevision !== "string" ||
      !/^[a-f0-9]{64}:[a-f0-9]{64}$/.test(reference.modelRevision) ||
      !Array.isArray(reference.embedding) ||
      reference.embedding.length !== FACE_DIMENSIONS ||
      reference.embedding.some(
        (v: unknown) => typeof v !== "number" || !Number.isFinite(v),
      ) ||
      !Array.isArray(reference.box) ||
      reference.box.length !== 4 ||
      reference.box.some(
        (v: unknown) =>
          typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1,
      )
    ) {
      throw new Error(
        "A saved face reference is malformed or belongs to another source/model.",
      );
    }
    if (
      Math.abs(Math.hypot(...reference.embedding) - 1) > 0.01 ||
      reference.box[2] <= 0 ||
      reference.box[3] <= 0 ||
      reference.box[0] + reference.box[2] > 1.001 ||
      reference.box[1] + reference.box[3] > 1.001
    )
      throw new Error("A saved face vector or crop is invalid.");
    ids.add(reference.id);
  }
  if (
    new TextEncoder().encode(JSON.stringify(value)).byteLength >
    2 * 1024 * 1024
  )
    throw new Error(
      "Saved face references exceed the workspace safety budget.",
    );
}
