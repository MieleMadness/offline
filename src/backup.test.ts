import { describe, expect, it } from "vitest";
import { openSavedArchive, parseBackup, recoveredProfileName, requireSessionPreviewConfirmation, serializeBackup, validateRecoveredArchive } from "./backup";
import {toggleFavorite} from "./favorites";
import { deriveKey, seal, unseal } from "./vault";
import { PROFILE_COLORS, type FamilyProfile } from "./profiles";
import type { ImportedArchive } from "./social-model";

const profile: FamilyProfile = { id: "family-owner-01234", displayName: "Sam", accent: PROFILE_COLORS[0], createdAt: 123 };
const archive: ImportedArchive = {
  report: { archiveName: "synthetic.zip", formatHint: "Mixed", totalFiles: 1, totalUncompressedBytes: 38,
    displayedFiles: 0, entries: [], sections: [] },
  social: {
    posts: [{ id: "p1", timestamp: null, author: "Sam", text: "A private synthetic memory", mediaCount: 0, sourcePath: "posts/one.json" }],
    conversations: [], dataCategories: [], filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0,
    formatHint: "JSON", filesSkipped: 0, warnings: [],
  },
};

describe("portable encrypted backup recovery", () => {
  it("binds favorites to the archive and rejects duplicate, unsafe or out-of-range links",()=>{
    const sourceSha256="a".repeat(64);
    const target={kind:"photo" as const,key:"photos/fictional.png",label:"Trip"};
    const items=toggleFavorite([],target);
    expect(toggleFavorite(items,target)).toEqual([]);
    const copy={...archive,sourceSha256,favorites:{sourceSha256,items}};
    validateRecoveredArchive(copy);
    expect(()=>validateRecoveredArchive({...copy,sourceSha256:"c".repeat(64)})).toThrow();
    for(const bad of [items.concat(items),Array(501).fill(items[0]),...[{key:"../photo.png"},{key:"https://test/photo.png"},
      {kind:"post",key:"1"},{kind:"savedPost",key:"0/500"},{kind:"chat",key:"missing"},{collection:"x".repeat(61)}]
      .map(change=>[{...items[0],...change}])]) {
      expect(()=>validateRecoveredArchive({...copy,favorites:{sourceSha256,items:bad}})).toThrow();
    }
  });

  it("validates optional engagement from a recovered preview",()=>{
    const copy=structuredClone(archive);
    copy.social.posts[0]!.engagement={likes:0, views:199};
    expect(()=>validateRecoveredArchive(copy)).not.toThrow();
    copy.social.posts[0]!.engagement={views:-1};
    expect(()=>validateRecoveredArchive(copy)).toThrow(/malformed post/);
  });

  it("round-trips the protected snapshot without including plaintext social content", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey("synthetic secret", salt);
    const sourceSha256="b".repeat(64);
    const saved:ImportedArchive={...archive,sourceSha256,favorites:{sourceSha256,items:[
      {kind:"post",key:"0",label:"A private synthetic memory",collection:"Secret outings"},
      {kind:"photo",key:"photos/lake.jpg",label:"lake.jpg",collection:"Secret outings"},
    ]}};
    const snapshot = { ...(await seal(profile.id, saved, key, salt)), credential: "passphrase" as const };
    const contents = serializeBackup(profile, snapshot);
    expect(JSON.parse(contents).version).toBe(2);
    expect(contents).not.toContain("A private synthetic memory");
    expect(contents).toContain("Sam"); // intentionally visible metadata
    const restored = parseBackup(contents);
    expect(restored.snapshot.epoch).toBe(snapshot.epoch);
    expect(restored.profile).toEqual(profile);
    const restoredKey = await deriveKey("synthetic secret", restored.snapshot.salt);
    const decoded = await unseal(profile.id, restored.snapshot, restoredKey);
    validateRecoveredArchive(decoded);
    expect(contents).not.toContain("Secret outings");
    expect(contents).not.toContain("lake.jpg");
    expect(decoded).toEqual(saved);
    await expect(unseal("other-profile-123", restored.snapshot, restoredKey)).rejects.toThrow();
  });

  it("requires confirmation for the exact session preview that would be replaced", () => {
    expect(() => requireSessionPreviewConfirmation(null, null)).not.toThrow();
    expect(() => requireSessionPreviewConfirmation(archive, archive)).not.toThrow();
    expect(() => requireSessionPreviewConfirmation(archive, null)).toThrow(/confirm replacement/i);
    const differentPreview = { ...archive };
    expect(() => requireSessionPreviewConfirmation(differentPreview, archive)).toThrow(/confirm replacement/i);
  });

  it("rejects corrupt fields, malformed encoding and unsupported versions", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey("synthetic secret", salt);
    const safe = JSON.parse(serializeBackup(profile, await seal(profile.id, archive, key, salt)));
    expect(() => parseBackup(JSON.stringify({ ...safe, version: 6 }))).toThrow(/unsupported/);
    expect(() => parseBackup(JSON.stringify({ ...safe, version: 1 }))).toThrow(/unsupported encryption/);
    expect(() => parseBackup(JSON.stringify({ ...safe, snapshot: {...safe.snapshot, epoch: undefined} }))).toThrow(/unsupported encryption/);
    expect(() => parseBackup(JSON.stringify({ ...safe, profile: { ...profile, id: "__proto__" } }))).toThrow(/invalid profile/);
    expect(() => parseBackup(JSON.stringify({ ...safe, snapshot: { ...safe.snapshot, iv: "$$$$" } }))).toThrow(/invalid encrypted/);
    expect(() => parseBackup(JSON.stringify({ ...safe, snapshot: { ...safe.snapshot, salt: "AAAA" } }))).toThrow();
    expect(() => parseBackup("{bad")).toThrow(/not a valid/);
  });

  it("detects ciphertext tampering and wrong credentials", async () => {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey("1234567890", salt);
    const safe = JSON.parse(serializeBackup(profile, await seal(profile.id, archive, key, salt)));
    const encoded = safe.snapshot.ciphertext as string;
    safe.snapshot.ciphertext = (encoded[0] === "A" ? "B" : "A") + encoded.slice(1);
    const restored = parseBackup(JSON.stringify(safe));
    await expect(unseal(profile.id, restored.snapshot, key)).rejects.toThrow();
    const wrong = await deriveKey("00000000", restored.snapshot.salt);
    await expect(unseal(profile.id, restored.snapshot, wrong)).rejects.toThrow();
  });

  it("rejects tampered or oversized optional text indexes and accepts older snapshots", () => {
    const sample: ImportedArchive = JSON.parse(JSON.stringify(archive));
    const valid = {
      version: 1 as const, modelRevision: "local-digest",
      fingerprint: "a".repeat(64), dimensions: 2, vectors: ["fwA="],
    };
    expect(() => validateRecoveredArchive(sample)).not.toThrow();
    expect(() => validateRecoveredArchive({...sample, textIndex: valid})).not.toThrow();
    expect(() => validateRecoveredArchive({...sample, textIndex: {...valid, vectors: ["!invalid!"]}}))
      .toThrow(/search index/);
    expect(() => validateRecoveredArchive({...sample, textIndex: {...valid, dimensions: 500000}}))
      .toThrow(/search index/);
    expect(() => validateRecoveredArchive({...sample, textIndex: {...valid, vectors: Array(20001).fill("fwA=")}}))
      .toThrow(/search index/);
  });

  it("opens a saved archive without its invalid search indexes, but still refuses other damage", () => {
    const sourceSha256 = "a".repeat(64);
    const textIndex = {version: 1 as const, modelRevision: "local-digest",
      fingerprint: "a".repeat(64), dimensions: 2, vectors: ["fwA="]};
    const textCheckpoint = {version: 1 as const, sourceSha256, total: 3, index: textIndex};
    const good = {...structuredClone(archive), sourceSha256, textIndex, textCheckpoint};
    expect(openSavedArchive(good)).toEqual({archive: good, indexDropped: false});
    const badText = {...textIndex, vectors: ["!invalid!"]};
    for (const [change, dropped] of [
      [{imageIndex: {version: 1}}, ["imageIndex"]],
      [{textIndex: badText}, ["textIndex"]],
      [{textCheckpoint: {...textCheckpoint, total: 1}}, ["textCheckpoint"]],
      [{imageIndex: null, textIndex: badText, textCheckpoint: {}}, ["imageIndex", "textIndex", "textCheckpoint"]],
    ] as const) {
      const saved = {...good, ...change};
      const before = structuredClone(saved);
      const opened = openSavedArchive(saved);
      expect(opened.indexDropped).toBe(true);
      const expected: Record<string, unknown> = {...saved};
      for (const name of dropped) delete expected[name];
      expect(opened.archive).toEqual(expected);
      expect(saved).toEqual(before);
      // Restore stays strict. The opened copy can be saved and restored.
      expect(() => validateRecoveredArchive(saved)).toThrow();
      expect(() => validateRecoveredArchive(opened.archive)).not.toThrow();
      for (const damage of [
        {social: {...good.social, posts: [{id: 1}]}},
        {favorites: {sourceSha256, items: [{kind: "post"}]}},
        {sourceSha256: "invalid"},
        {faceReferences: [{}]},
      ]) expect(() => openSavedArchive({...saved, ...damage})).toThrow();
    }
  });

  it("validates inventory entries and sections before accepting a restored preview", () => {
    const entry = { path: "photos/one.jpg", section: "photos", bytes: 38, kind: "JPG" };
    const section = { id: "photos", label: "Photos", count: 1, bytes: 38 };
    const report = { ...archive.report, displayedFiles: 1, entries: [entry], sections: [section] };
    expect(() => validateRecoveredArchive({ ...archive, report })).not.toThrow();

    for (const invalid of [
      { ...report, entries: [null] },
      { ...report, entries: [{ ...entry, path: 4 }] },
      { ...report, entries: [{ ...entry, section: "unknown" }] },
      { ...report, entries: [{ ...entry, bytes: -1 }] },
      { ...report, sections: [{ ...section, label: {} }] },
      { ...report, displayedFiles: 0 },
    ]) {
      expect(() => validateRecoveredArchive({ ...archive, report: invalid })).toThrow();
    }
  });

  it("rejects nested values that cannot be rendered or searched", () => {
    const message = { id: "m1", sender: "Sam", timestamp: 1, text: "Hello", attachments: 1,
      mediaPaths: ["messages/one.jpg"] };
    const chat = { id: "c1", title: "Chat", lastTimestamp: 1, participants: ["Sam"], messages: [message] };
    const item = { title: "Device", detail: "Fictional device", sourcePath: "account.json", timestamp: null };
    const category = { id: "security", label: "Account", fileCount: 1, records: [item] };
    const social = { ...archive.social, conversations: [chat], dataCategories: [category] };
    expect(() => validateRecoveredArchive({ ...archive, social })).not.toThrow();

    for (const invalid of [
      { ...social, posts: [{ ...social.posts[0], author: {} }] },
      { ...social, conversations: [{ ...chat, participants: [42] }] },
      { ...social, conversations: [{ ...chat, messages: [{ ...message, mediaPaths: [null] }] }] },
      { ...social, dataCategories: [{ ...category, records: [{ ...item, timestamp: "yesterday" }] }] },
      { ...social, warnings: [{}] },
    ]) {
      expect(() => validateRecoveredArchive({ ...archive, social: invalid })).toThrow();
    }
  });

  it("keeps restored identity stable and handles duplicate profile names", () => {
    const existing = [{ ...profile, id: "other-family-0987" }];
    expect(recoveredProfileName(profile, existing)).toBe("Sam (restored 2)");
    expect(recoveredProfileName(profile, [])).toBe("Sam");
    expect(() => validateRecoveredArchive({ social: {}, report: {} })).toThrow();
  });
});
