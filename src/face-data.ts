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
/** Names are user-defined identities within one encrypted workspace. */
export function personKey(name: string): string {
  return name.trim().normalize("NFC").toLowerCase();
}
export function savedPeople(references: readonly FaceReference[]) {
  const people = new Map<string, { key: string; name: string; examples: number }>();
  for (const reference of references) {
    const key = personKey(reference.name), person = people.get(key);
    if (person) person.examples++;
    else people.set(key, { key, name: reference.name, examples: 1 });
  }
  return [...people.values()];
}
export function forgetPerson(references: readonly FaceReference[], key: string): FaceReference[] {
  return references.filter(reference => personKey(reference.name) !== key);
}
/** Rename every example for one person; combining two people requires separate correction. */
export function renameSavedPerson(references: readonly FaceReference[], key: string, name: string): FaceReference[] {
  const selected = references.find(reference => personKey(reference.name) === key);
  if (!selected) throw new Error("This saved person no longer exists. Review the saved people again.");
  validateFaceReferences([...references], selected.sourceSha256);
  const updatedName = name.trim();
  validateFaceReferences([{...selected, name: updatedName}], selected.sourceSha256);
  if (references.some(reference => personKey(reference.name) !== key && personKey(reference.name) === personKey(updatedName))) {
    throw new Error("That name already belongs to another saved person. Choose a distinct name, or use Change name to move individual examples.");
  }
  const next = references.map(reference => personKey(reference.name) === key ? {...reference, name: updatedName} : reference);
  validateFaceReferences(next, selected.sourceSha256);
  return next;
}
export function removeFaceExample(references: readonly FaceReference[], key: string, id: string): FaceReference[] {
  if (!references.some(reference => reference.id === id && personKey(reference.name) === key)) {
    throw new Error("This example no longer belongs to the selected person. Review the saved examples again.");
  }
  return references.filter(reference => reference.id !== id);
}
/** Move one example between workspace-local names without changing its evidence. */
export function relabelFaceExample(references: readonly FaceReference[], key: string, id: string, name: string): FaceReference[] {
  const selected = references.find(reference => reference.id === id && personKey(reference.name) === key);
  if (!selected) throw new Error("This example no longer belongs to the selected person. Review the saved examples again.");
  validateFaceReferences([...references], selected.sourceSha256);
  const targetKey = personKey(name);
  const target = references.find(reference => reference.id !== id && personKey(reference.name) === targetKey);
  const updated = { ...selected, name: target?.name ?? name.trim() };
  validateFaceReferences([updated], selected.sourceSha256);
  if (references.some(reference => reference.id !== id && personKey(reference.name) === targetKey &&
    reference.photoSha256 === selected.photoSha256 && reference.modelRevision === selected.modelRevision &&
    reference.box.every((value, index) => value === selected.box[index]))) {
    throw new Error("That person already has this face example. Remove the duplicate instead.");
  }
  const next = references.map(reference => reference.id === id ? updated : reference);
  validateFaceReferences(next, selected.sourceSha256);
  return next;
}
/** Preserve existing examples; the same photo/crop/model must not gain two labels. */
export function addFaceExample(references: readonly FaceReference[], candidate: FaceReference): FaceReference[] {
  validateFaceReferences([...references], candidate.sourceSha256);
  validateFaceReferences([candidate], candidate.sourceSha256);
  const key = personKey(candidate.name);
  const same = references.find(reference =>
    reference.photoSha256 === candidate.photoSha256 &&
    reference.modelRevision === candidate.modelRevision &&
    reference.box.every((value, index) => value === candidate.box[index]));
  if (same) {
    if (personKey(same.name) !== key)
      throw new Error(`This face example is already saved as ${same.name}. Use Change name in Review examples to correct it.`);
    return [...references];
  }
  const existing = references.find(reference => personKey(reference.name) === key);
  const next = [...references, { ...candidate, name: existing?.name ?? candidate.name.trim() }];
  validateFaceReferences(next, candidate.sourceSha256);
  return next;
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
  const examples = references
    .filter((reference) => reference.modelRevision === FACE_MODEL_REVISION)
    .map((reference) => ({
      reference,
      score: faceSimilarity(face.embedding, reference.embedding),
    }))
    .sort((a, b) => b.score - a.score);
  // The ambiguity margin compares people, not two examples of the same person.
  const seen = new Set<string>();
  const ranked = examples.filter(({ reference }) => {
    const key = personKey(reference.name);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
