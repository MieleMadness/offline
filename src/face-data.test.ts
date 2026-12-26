import { describe, expect, it } from "vitest";
import {
  FACE_MODEL_REVISION,
  addFaceExample,
  forgetPerson,
  personKey,
  removeFaceExample,
  relabelFaceExample,
  renameSavedPerson,
  savedPeople,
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
  it("rejects a rename that exceeds the aggregate reference budget without modifying the original list", () => {
    const references: FaceReference[] = [];
    const encoder = new TextEncoder();
    const budget = 2 * 1024 * 1024;
    let bytes = 2; // array brackets plus each serialized record and its separator
    for (let index = 0; ; index++) {
      const candidate = {...reference, id: `budget-example-${index}`, member: "p".repeat(4096)};
      bytes += encoder.encode(JSON.stringify(candidate)).byteLength + (index ? 1 : 0);
      if (bytes > budget) break;
      references.push(candidate);
    }
    expect(references.length).toBeGreaterThan(100);
    expect(() => validateFaceReferences(references, reference.sourceSha256)).not.toThrow();
    const before = JSON.stringify(references);
    expect(() => renameSavedPerson(references, personKey(reference.name), "N".repeat(80))).toThrow(/safety budget/);
    expect(JSON.stringify(references)).toBe(before);
    expect(() => validateFaceReferences(references, reference.sourceSha256)).not.toThrow();
  });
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
  it("compares ambiguity between people instead of examples of the same person", () => {
    const another = { ...reference, id: "second-example", name: "  FICTIONAL PERSON  ", photoSha256: "c".repeat(64) };
    expect(suggestPerson(face("a"), [reference, another])?.id).toBe(reference.id);
    expect(suggestPerson(face("a"), [reference, another,
      { ...reference, id: "other-person", name: "Different person" }])).toBeNull();
  });
  it("uses a different example to match another pose without lowering the threshold", () => {
    const profile = { ...reference, id: "profile-example", photoSha256: "c".repeat(64), embedding: vector(0, 1) };
    expect(suggestPerson(face("a", vector(0, 1)), [reference])).toBeNull();
    expect(suggestPerson(face("a", vector(0, 1)), [reference, profile])?.id).toBe(profile.id);
  });
  it("adds examples without replacing prior vectors and preserves the person's spelling", () => {
    const candidate = { ...reference, id: "second-example", name: " FICTIONAL PERSON ", photoSha256: "c".repeat(64) };
    const original = [reference];
    const next = addFaceExample(original, candidate);
    expect(original).toEqual([reference]);
    expect(next).toHaveLength(2);
    expect(next[0]).toBe(reference);
    expect(next[1]!.name).toBe(reference.name);
    expect(savedPeople(next)).toEqual([{ key: personKey(reference.name), name: reference.name, examples: 2 }]);
    expect(personKey(" Cafe\u0301 ")).toBe(personKey("CAFÉ"));
  });
  it("deduplicates the same photo and crop but keeps different faces in a photo", () => {
    expect(addFaceExample([reference], { ...reference, id: "duplicate", member: "copy.png" })).toEqual([reference]);
    expect(addFaceExample([reference], { ...reference, id: "different-crop", box: [0.5, 0, 0.2, 0.2] })).toHaveLength(2);
    expect(() => addFaceExample([reference], { ...reference, id: "conflict", name: "Another person" })).toThrow(/already saved/);
  });
  it("rejects wrong-source examples and duplicate identifiers before saving", () => {
    expect(() => addFaceExample([reference], { ...reference, id: "foreign", sourceSha256: "c".repeat(64) })).toThrow();
    expect(() => addFaceExample([reference], { ...reference, photoSha256: "c".repeat(64) })).toThrow();
  });
  it("forgets every example for one person while preserving other people", () => {
    const references = [reference, { ...reference, id: "second", name: "FICTIONAL PERSON" },
      { ...reference, id: "other", name: "Another person" }];
    expect(forgetPerson(references, personKey(reference.name))).toEqual([references[2]]);
    expect(references).toHaveLength(3);
  });
  it("removes only the selected person's chosen example without mutating other references", () => {
    const second = { ...reference, id: "second", photoSha256: "c".repeat(64) };
    const other = { ...reference, id: "other", name: "Another person", photoSha256: "d".repeat(64) };
    const references = [reference, second, other];
    const remaining = removeFaceExample(references, personKey(reference.name), second.id);
    expect(remaining).toEqual([reference, other]);
    expect(references).toEqual([reference, second, other]);
    expect(savedPeople(remaining).map(person => person.examples)).toEqual([1, 1]);
    expect(removeFaceExample([reference], personKey(reference.name), reference.id)).toEqual([]);
  });
  it("rejects stale example removal and a different person's example identifier", () => {
    expect(() => removeFaceExample([reference], personKey(reference.name), "missing")).toThrow(/no longer belongs/);
    expect(() => removeFaceExample([reference], "another person", reference.id)).toThrow(/no longer belongs/);
  });
  it("corrects one example's name without changing vectors, provenance or other references", () => {
    const second = { ...reference, id: "second", photoSha256: "c".repeat(64) };
    const original = [reference, second];
    const next = relabelFaceExample(original, personKey(reference.name), second.id, " Corrected person ");
    expect(next[0]).toBe(reference);
    expect(next[1]).toEqual({...second, name: "Corrected person"});
    expect(next[1]!.embedding).toBe(second.embedding);
    expect(original).toEqual([reference, second]);
    expect(savedPeople(next).map(person => person.examples)).toEqual([1, 1]);
  });
  it("moves the last example into an existing name using its spelling", () => {
    const other = {...reference, id: "other", name: "Another person", photoSha256: "c".repeat(64)};
    const next = relabelFaceExample([reference, other], personKey(reference.name), reference.id, " ANOTHER PERSON ");
    expect(savedPeople(next)).toEqual([{key: personKey(other.name), name: other.name, examples: 2}]);
    expect(next[0]!.id).toBe(reference.id);
    expect(next[0]!.sourceSha256).toBe(reference.sourceSha256);
  });
  it("rejects stale, wrong-person, malformed and cross-source corrections", () => {
    for (const name of ["", "\u0000", "x".repeat(81)]) {
      expect(() => relabelFaceExample([reference], personKey(reference.name), reference.id, name)).toThrow();
    }
    expect(() => relabelFaceExample([reference], "another person", reference.id, "Changed")).toThrow();
    expect(() => relabelFaceExample([reference], personKey(reference.name), "missing", "Changed")).toThrow();
    expect(() => relabelFaceExample([reference, {...reference, id: "foreign", sourceSha256: "c".repeat(64)}], personKey(reference.name), reference.id, "Changed")).toThrow();
  });
  it("rejects a conflicting legacy duplicate instead of silently merging evidence", () => {
    const other = {...reference, id: "other", name: "Another person"};
    expect(() => relabelFaceExample([reference, other], personKey(reference.name), reference.id, other.name)).toThrow(/already has/);
  });
  it("renames every example for one person while preserving evidence and other people", () => {
    const second = {...reference, id: "second", name: reference.name.toUpperCase(), photoSha256: "c".repeat(64), modelRevision: "c".repeat(64) + ":" + "d".repeat(64)};
    const other = {...reference, id: "other", name: "Other person", photoSha256: "d".repeat(64)};
    const original = [reference, second, other];
    const next = renameSavedPerson(original, personKey(reference.name), " Renamed person ");
    expect(next).toEqual([{...reference, name: "Renamed person"}, {...second, name: "Renamed person"}, other]);
    expect(next[2]).toBe(other);
    expect(next[0]!.embedding).toBe(reference.embedding);
    expect(original).toEqual([reference, second, other]);
  });
  it("allows spelling-case corrections for the same saved identity", () => {
    const next = renameSavedPerson([reference], personKey(reference.name), "FICTIONAL PERSON");
    expect(next[0]!.name).toBe("FICTIONAL PERSON");
    expect(personKey(next[0]!.name)).toBe(personKey(reference.name));
  });
  it("rejects renaming into an existing normalized name instead of combining people", () => {
    const other = {...reference, id: "other", name: "Café"};
    expect(() => renameSavedPerson([reference, other], personKey(reference.name), " CAFE\u0301 ")).toThrow(/already belongs/);
    expect(other.name).toBe("Café");
  });
  it("rejects invalid names, stale people and mixed-source lists before renaming", () => {
    for (const name of ["", "\u0000", "x".repeat(81)]) {
      expect(() => renameSavedPerson([reference], personKey(reference.name), name)).toThrow();
    }
    expect(() => renameSavedPerson([reference], "missing person", "Changed")).toThrow(/no longer exists/);
    expect(() => renameSavedPerson([reference, {...reference, id: "foreign", sourceSha256: "c".repeat(64)}], personKey(reference.name), "Changed")).toThrow();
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
      faceReferences: [reference, { ...reference, id: "second-example", photoSha256: "c".repeat(64), embedding: vector(0, 1) }],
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
    expect(restored.faceReferences).toEqual(archive.faceReferences);
    const edited = {...restored, faceReferences: relabelFaceExample(removeFaceExample(restored.faceReferences!, personKey(reference.name), "second-example"), personKey(reference.name), reference.id, "Corrected fictional person")};
    const editedSnapshot = await seal(owner, edited, key, salt, snapshot.epoch);
    const editedBackup = serializeBackup({id: owner, displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1}, editedSnapshot);
    const reopened = await unseal(owner, parseBackup(editedBackup).snapshot, key);
    validateRecoveredArchive(reopened);
    expect(reopened.faceReferences).toEqual([{...reference, name: "Corrected fictional person"}]);
    expect(editedBackup).not.toContain("Corrected fictional person");
    const renamed = {...reopened, faceReferences: renameSavedPerson(reopened.faceReferences!, personKey("Corrected fictional person"), "RENAMED FICTIONAL PERSON")};
    const renamedSnapshot = await seal(owner, renamed, key, salt, snapshot.epoch);
    const renamedBackup = serializeBackup({id: owner, displayName: "Fictional", accent: PROFILE_COLORS[0], createdAt: 1}, renamedSnapshot);
    const renamedRestored = await unseal(owner, parseBackup(renamedBackup).snapshot, key);
    validateRecoveredArchive(renamedRestored);
    expect(renamedRestored.faceReferences).toEqual([{...reference, name: "RENAMED FICTIONAL PERSON"}]);
    expect(renamedBackup).not.toContain("RENAMED FICTIONAL PERSON");
    expect(editedBackup).not.toContain(reference.name);
    expect(() => validateRecoveredArchive({...restored, faceReferences: [{...reference, sourceSha256: "c".repeat(64)}]})).toThrow();
    await expect(unseal("another-owner", snapshot, key)).rejects.toThrow();
  });
});
