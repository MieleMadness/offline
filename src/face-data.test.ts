import { describe, expect, it } from "vitest";
import {
  FACE_MODEL_REVISION,
  faceSimilarity,
  groupFaces,
  normalizedFace,
  suggestPerson,
  validateFaceReferences,
  type FaceReference,
  type FoundFace,
} from "./face-data";
import { alignFace, decodeFaces } from "./face-engine";
import { deriveKey, seal, unseal } from "./vault";
import {
  serializeBackup,
  parseBackup,
  validateRecoveredArchive,
} from "./backup";
import type { ImportedArchive } from "./social-model";
import { PROFILE_COLORS } from "./profiles";
const vector = (x: number, y = 0) =>
  normalizedFace([x, y, ...Array(126).fill(0)]);
const face = (photo: string, embedding = vector(1)): FoundFace => ({
  photo,
  photoSha256: "b".repeat(64),
  box: [0, 0, 0.2, 0.2],
  embedding,
  thumbnail: "data:image/jpeg;base64,fixture",
});
const reference: FaceReference = {
  id: "fixture-person",
  name: "Fictional person",
  sourceSha256: "a".repeat(64),
  photoSha256: "b".repeat(64),
  member: "photos/fictional.png",
  box: [0, 0, 0.2, 0.2],
  modelRevision: FACE_MODEL_REVISION,
  embedding: vector(1),
};
describe("local face candidates and encrypted user references", () => {
  it("normalizes only finite compatible vectors", () => {
    expect(faceSimilarity(vector(1), vector(0, 1))).toBeCloseTo(0);
    expect(() => normalizedFace([1])).toThrow();
    expect(() => normalizedFace(Array(128).fill(0))).toThrow();
    expect(() => normalizedFace(Array(128).fill(NaN))).toThrow();
  });
  it("groups similar faces across photos while keeping different faces from one photo separate", () => {
    expect(
      groupFaces([face("a"), face("b"), face("a")]).map(
        (group) => group.faces.length,
      ),
    ).toEqual([2, 1]);
    expect(groupFaces([face("a"), face("b", vector(0, 1))])).toHaveLength(2);
  });
  it("keeps ambiguous similarity candidates separate", () => {
    expect(
      groupFaces([face("a"), face("b", vector(0, 1)), face("c", vector(1, 1))]),
    ).toHaveLength(3);
    expect(
      suggestPerson(face("a"), [
        reference,
        { ...reference, id: "other", name: "Other fictional person" },
      ]),
    ).toBeNull();
    expect(suggestPerson(face("a"), [reference])?.name).toBe(
      "Fictional person",
    );
  });
  it("retains prior model references without comparing their vectors to another revision", () => {
    const older = {
      ...reference,
      modelRevision: "c".repeat(64) + ":" + "d".repeat(64),
    };
    expect(() =>
      validateFaceReferences([older], reference.sourceSha256),
    ).not.toThrow();
    expect(suggestPerson(face("new-photo"), [older])).toBeNull();
  });
  it("rejects cross-workspace sources, invalid boxes and malformed saved vectors", () => {
    expect(() =>
      validateFaceReferences([reference], "a".repeat(64)),
    ).not.toThrow();
    for (const value of [
      { ...reference, sourceSha256: "c".repeat(64) },
      { ...reference, box: [0.9, 0, 0.5, 0.5] },
      { ...reference, embedding: [1] },
      { ...reference, name: "\u0000" },
    ])
      expect(() => validateFaceReferences([value], "a".repeat(64))).toThrow();
    expect(() =>
      validateFaceReferences([reference, reference], "a".repeat(64)),
    ).toThrow();
  });
  it("aligns the canonical template and refuses degenerate landmarks", () => {
    const points: [number, number][] = [
      [38.2946, 51.6963],
      [73.5318, 51.5014],
      [56.0252, 71.7366],
      [41.5493, 92.3655],
      [70.7299, 92.2041],
    ];
    const transform = alignFace(points);
    [1, 0, 0, 1, 0, 0].forEach((value, index) =>
      expect(transform[index]).toBeCloseTo(value),
    );
    expect(() => alignFace(Array(5).fill([0, 0]))).toThrow();
  });
  it("validates detector output dimensions before processing", () => {
    expect(() => decodeFaces({}, 640, 640)).toThrow(/incompatible/);
  });
  it("keeps user names and embeddings inside owner-bound ciphertext and portable backups", async () => {
    const archive: ImportedArchive = {
      sourceSha256: "a".repeat(64),
      faceReferences: [reference],
      report: {
        archiveName: "fictional.zip",
        formatHint: "JSON",
        totalFiles: 0,
        totalUncompressedBytes: 0,
        displayedFiles: 0,
        entries: [],
        sections: [],
      },
      social: {
        posts: [],
        conversations: [],
        dataCategories: [],
        filesRead: 0,
        jsonFilesRead: 0,
        htmlFilesRead: 0,
        filesSkipped: 0,
        warnings: [],
        formatHint: "JSON",
      },
    };
    const owner = "fictional-owner",
      salt = crypto.getRandomValues(new Uint8Array(16)),
      key = await deriveKey("fictional password", salt);
    const snapshot = await seal(owner, archive, key, salt);
    const backup = serializeBackup(
      {
        id: owner,
        displayName: "Fictional",
        accent: PROFILE_COLORS[0],
        createdAt: 1,
      },
      snapshot,
    );
    expect(backup).not.toContain(reference.name);
    const restored = await unseal(owner, parseBackup(backup).snapshot, key);
    validateRecoveredArchive(restored);
    expect(restored.faceReferences).toEqual([reference]);
    expect(() => validateRecoveredArchive({...restored, faceReferences: [{...reference, sourceSha256: "c".repeat(64)}]})).toThrow();
    await expect(unseal("another-owner", snapshot, key)).rejects.toThrow();
  });
});
