import { describe, expect, it } from "vitest";
import { fingerprint, packVector, searchIndex, textChunks, validIndex, type TextIndex } from "./text-index";
import type { ImportedArchive } from "./social-model";

function archiveWithPosts(texts: string[]): ImportedArchive {
  return {
    report: { archiveName: "synthetic.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 0,
      displayedFiles: 0, entries: [], sections: [] },
    social: { posts: texts.map((text, i) => ({
      id: "post" + i, text, timestamp: null, author: null, mediaCount: 0, sourcePath: "posts.json",
    })), conversations: [], dataCategories: [], filesRead: 1, jsonFilesRead: 1,
    htmlFilesRead: 0, formatHint: "JSON", filesSkipped: 0, warnings: [] },
  };
}

describe("workspace text indexing", () => {
  it("includes late records and the end of long Unicode records without splitting surrogate pairs", () => {
    const long = "🌻".repeat(500) + "Umbrella near the end";
    const chunks = textChunks(archiveWithPosts([...Array(35).fill("Pasta"), long]));
    expect(chunks.some(chunk => chunk.id === "post-35" && chunk.text.includes("Umbrella"))).toBe(true);
    expect(chunks.flatMap(chunk => Array.from(chunk.text)).every(character =>
      !/^[\uD800-\uDFFF]$/.test(character))).toBe(true);
    expect(chunks.filter(chunk => chunk.id === "post-35")).toHaveLength(2);
  });

  it("binds the cache to content, sources and model revision", async () => {
    const chunks = textChunks(archiveWithPosts(["Rain"]));
    const hash = await fingerprint(chunks);
    const index: TextIndex = { version: 1, modelRevision: "revision-one", fingerprint: hash,
      dimensions: 2, vectors: [packVector([1, 0])] };
    expect(validIndex(index, hash, "revision-one", 1)).toBe(true);
    expect(validIndex(index, hash, "revision-two", 1)).toBe(false);
    expect(validIndex(index, await fingerprint(textChunks(archiveWithPosts(["Sun"]))), "revision-one", 1)).toBe(false);
    expect(validIndex({ ...index, vectors: ["invalid"] }, hash, "revision-one", 1)).toBe(false);
    expect(validIndex({ ...index, vectors: [] }, hash, "revision-one", 1)).toBe(false);
    expect(validIndex({ ...index, vectors: [] }, hash, "revision-one", 1, true)).toBe(true);
  });

  it("includes messages and account records only from the supplied profile snapshot", () => {
    const first = archiveWithPosts(["Family lunch"]);
    first.social.conversations = [{
      id: "thread-1", title: "Fictional Aunt", lastTimestamp: null,
      participants: ["Fictional Aunt", "Alex"], messages: [{
        id: "message-1", sender: "Alex", timestamp: null,
        text: "Synthetic secret message", attachments: 0,
      }],
    }];
    first.social.dataCategories = [{
      id: "advertising", label: "Ad interests", fileCount: 1,
      records: [{ title: "Fictional market", detail: "Garden decor",
        timestamp: null, sourcePath: "ads/interests.json" }],
    }];
    const chunks = textChunks(first);
    expect(chunks.map(chunk => chunk.id)).toContain("message-0-0");
    expect(chunks.map(chunk => chunk.id)).toContain("data-0-0");
    const other = archiveWithPosts(["Different household"]);
    expect(textChunks(other).some(chunk => chunk.text.includes("secret message"))).toBe(false);
  });

  it("carries account categories into ranked results without invalidating version 1 indexes", async () => {
    const archive = archiveWithPosts([]);
    archive.social.dataCategories = [{
      id: "security", label: "Account security", fileCount: 1,
      records: [{ title: "Fictional login", detail: "Device A", timestamp: null, sourcePath: "security.json" }],
    }];
    const chunks = textChunks(archive);
    const legacyChunks = [{ id: "data-0-0", source: "security.json", text: "Fictional login\nDevice A" }];
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(legacyChunks)));
    const legacyFingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    expect(await fingerprint(chunks)).toBe(legacyFingerprint);

    const index: TextIndex = { version: 1, modelRevision: "synthetic", fingerprint: legacyFingerprint,
      dimensions: 2, vectors: [packVector([1, 0])] };
    expect(validIndex(index, await fingerprint(chunks), "synthetic", 1)).toBe(true);
    expect(await searchIndex(index, chunks, [1, 0], () => false)).toEqual([
      { id: "security.json", reason: "Similarity 1.000 · Fictional login\nDevice A", categoryId: "security",
        target: { kind: "data", category: 0, index: 0 } },
    ]);
  });

  it("ranks compressed vectors, keeps the best section per record and stops a cancelled search", async () => {
    const chunks = [
      { id: "one", source: "umbrella", text: "early section" },
      { id: "two", source: "pasta", text: "dinner" },
      { id: "one", source: "umbrella", text: "later rainy section" },
    ];
    const index: TextIndex = { version: 1, modelRevision: "synthetic", fingerprint: "synthetic",
      dimensions: 2, vectors: [[0, 1], [-1, 0], [1, 0]].map(packVector) };
    const results = await searchIndex(index, chunks, [1, 0], () => false);
    expect(results).toHaveLength(2);
    expect(results[0]!.reason).toContain("later rainy");
    expect(await searchIndex(index, chunks, [1, 0], () => true)).toEqual([]);
    expect(() => packVector([0, 0])).toThrow();
    expect(() => packVector([NaN, 1])).toThrow();
  });
});
