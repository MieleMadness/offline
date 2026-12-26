// Roadmap 05: language-specific fixtures for keyword search parity between the
// preview archive (searchPreview) and saved encrypted history (scanSearch and
// readSearchPage). All names and text are fictional.
import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import {readSearchPage, scanSearch, searchRows} from "./saved-search";
import {searchPreview} from "./preview-search";
import type {SocialArchive} from "./social-model";

const source = "d".repeat(64);
const signal = new AbortController().signal;

interface Sample {author: string; text: string; sender: string; message: string}

// Fictional text in several scripts and languages, kept short apart from the
// late-match samples below.
const samples: Sample[] = [
  {author: "Jürgen Weiß", text: "Grüße aus der Bäckerstraße in München", sender: "Jürgen Weiß", message: "Schöne Grüße"},
  {author: "Hélène Léger", text: "Déjà vu à la crêperie près du château", sender: "Hélène Léger", message: "À bientôt, ça va?"},
  {author: "Iñaki Peña", text: "Mañana vamos a la montaña con niños", sender: "Iñaki Peña", message: "¿Qué tal el año?"},
  {author: "山田 花子", text: "東京で桜を見ました。とても綺麗でした。", sender: "山田 花子", message: "また来年もお花見しましょう"},
  {author: "ليلى", text: "مرحبا بكم في حديقة الزهور", sender: "ليلى", message: "صباح الخير يا أصدقاء"},
  {author: "נועה", text: "שלום מהים התיכון", sender: "נועה", message: "נתראה מחר"},
  {author: "Zoë 🌿", text: "Picnic 🎉🎂 with family 👨‍👩‍👧 at the lake", sender: "Zoë 🌿", message: "See you 👋🏽 soon"},
];

function previewArchive(rows: Sample[]): SocialArchive {
  return {
    posts: rows.map((row, i) => ({id: "p" + i, timestamp: 1_600_000_000 + i, author: row.author, text: row.text,
      sourcePath: "your_activity_across_facebook/posts/your_posts_1.json", mediaCount: 0})),
    conversations: rows.map((row, i) => ({id: "chat" + i, title: "Thread " + i, participants: [row.sender],
      lastTimestamp: 1_600_000_000 + i,
      messages: [{id: "m" + i, sender: row.sender, timestamp: 1_600_000_000 + i, text: row.message, attachments: 0}]})),
    dataCategories: [], filesRead: 2, htmlFilesRead: 0, jsonFilesRead: 2, filesSkipped: 0, formatHint: "JSON", warnings: [],
  };
}

function savedRecords(rows: Sample[]): HistoryRecord[] {
  return rows.flatMap((row, i): HistoryRecord[] => [
    {kind: "post", id: "post-" + i, value: {author: row.author, text: row.text, timestamp: 1_600_000_000 + i,
      sourcePath: "your_activity_across_facebook/posts/your_posts_1.json"}},
    {kind: "message", id: "message-" + i, value: {conversationId: "messages/inbox/thread" + i,
      sourcePath: "messages/inbox/thread" + i + "/message_1.json", title: "Thread " + i, participants: [row.sender],
      message: {text: row.message, sender: row.sender, timestamp: 1_600_000_000 + i}}},
  ]);
}

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function savedStore(records: HistoryRecord[], owner = "fictional-language") {
  const key = await crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
  const snapshot = await seal(owner, {
    report: {archiveName: "fictional.zip", totalFiles: 0, totalUncompressedBytes: 0, displayedFiles: 0, entries: [], sections: [], formatHint: "JSON"},
    social: {posts: [], conversations: [], dataCategories: [], filesRead: 0, jsonFilesRead: 0, htmlFilesRead: 0, filesSkipped: 0, warnings: [], formatHint: "JSON"},
  }, key, crypto.getRandomValues(new Uint8Array(16)));
  await saveSnapshot(owner, snapshot, null);
  const store = await HistoryStore.open(owner, snapshot, key);
  await store.append(source, null, records, null);
  return store;
}

/** Number of direct matches per kind in each view. Thread-title-only summaries are excluded on both sides. */
async function counts(archive: SocialArchive, store: HistoryStore, query: string) {
  const preview = searchPreview(archive, query, "all", "all", 250).hits;
  const index = await scanSearch(store, source, query, signal, vi.fn());
  const saved = index ? searchRows(index, "all", "all", false) : [];
  return {
    preview: {post: preview.filter(h => h.kind === "post").length,
      message: preview.filter(h => h.id.startsWith("message:")).length},
    saved: {post: saved.filter(r => r.kind === "post").length,
      message: saved.filter(r => r.kind === "message" && !r.summary).length},
  };
}

// Each call saves a fresh first snapshot (previousRevision null), so each needs
// its own owner; reusing one trips the vault's revision guard.
let excerptOwner = 0;
async function excerpts(text: string, query: string) {
  const archive = previewArchive([{author: "Fictional", text, sender: "Fictional", message: text}]);
  const store = await savedStore(savedRecords([{author: "Fictional", text, sender: "Fictional", message: text}]),
    "fictional-excerpt-" + ++excerptOwner);
  const preview = searchPreview(archive, query).hits.map(hit => hit.excerpt);
  const index = (await scanSearch(store, source, query, signal, vi.fn()))!;
  const rows = searchRows(index, "all", "all", false);
  const saved = (await readSearchPage(store, index.checkpoint, rows, 0, query, signal)).map(hit => hit.detail!.excerpt);
  return {preview, saved};
}

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("language-specific search parity between preview and saved history", () => {
  it("finds the same posts and messages for accented, CJK, RTL and emoji queries in either case", async () => {
    const archive = previewArchive(samples);
    const store = await savedStore(savedRecords(samples));
    const cases: [string, number, number][] = [
      // query, expected posts, expected messages
      ["GRÜSSE", 0, 0], // No full case folding: ß is not expanded to ss.
      ["GRÜẞE", 1, 1], // Capital sharp s lowercases to ß.
      ["bäckerstraße", 1, 0],
      ["DÉJÀ VU", 1, 0],
      ["À BIENTÔT", 0, 1],
      ["hélène", 1, 1],
      ["MAÑANA", 1, 0],
      ["IÑAKI", 1, 1],
      ["桜", 1, 0],
      ["山田", 1, 1],
      ["お花見", 0, 1],
      ["حديقة", 1, 0],
      ["ليلى", 1, 1],
      ["שלום", 1, 0],
      ["נתראה", 0, 1],
      ["🎂", 1, 0],
      ["👨‍👩‍👧", 1, 0],
      ["👋🏽", 0, 1],
      ["ZOË 🌿", 1, 1],
    ];
    for (const [query, posts, messages] of cases) {
      const result = await counts(archive, store, query);
      expect(result, query).toEqual({preview: {post: posts, message: messages}, saved: {post: posts, message: messages}});
    }
  });

  it("keeps a late non-Latin match inside both excerpts without splitting surrogate pairs", async () => {
    for (const [filler, needle] of [["München ", "Brezel"], ["東京タワー", "富士山"], ["مرحبا ", "قمر"], ["שלום ", "ירח"]] as const) {
      const text = filler.repeat(Math.ceil(400 / filler.length)) + needle + " " + filler.repeat(40);
      const {preview, saved} = await excerpts(text, needle);
      expect(preview, needle).toHaveLength(2);
      expect(saved, needle).toHaveLength(2);
      for (const excerpt of [...preview, ...saved]) {
        expect(excerpt).toContain(needle);
        expect(excerpt).not.toMatch(loneSurrogate);
      }
    }
  });

  // Current documented limitation: neither view applies Unicode normalization,
  // so composed (NFC) and decomposed (NFD) spellings do not match each other.
  // The assertion is parity: both views treat each form the same way.
  it("treats composed and decomposed accents identically in preview and saved history", async () => {
    const composed = "Café crème".normalize("NFC");
    const decomposed = "Café crème".normalize("NFD");
    expect(composed).not.toBe(decomposed);
    const rows: Sample[] = [
      {author: "Fictional A", text: "Morning " + composed, sender: "Fictional A", message: "NFC " + composed},
      {author: "Fictional B", text: "Evening " + decomposed, sender: "Fictional B", message: "NFD " + decomposed},
    ];
    const archive = previewArchive(rows);
    const store = await savedStore(savedRecords(rows));
    for (const [query, posts, messages] of [
      [composed, 1, 1], [decomposed, 1, 1], ["CAFÉ".normalize("NFC"), 1, 1], ["CAFÉ".normalize("NFD"), 1, 1],
      ["cafe", 1, 1], // Only the decomposed record contains the base letter e immediately after "caf".
    ] as const) {
      const result = await counts(archive, store, query);
      expect(result, query.normalize("NFD") === query ? "NFD " + query : query)
        .toEqual({preview: {post: posts, message: messages}, saved: {post: posts, message: messages}});
    }
  });

  // Facebook JSON exports can carry UTF-8 bytes escaped as Latin-1 code points
  // (e.g. "Ã©" for é). The native JSON adapter (social.rs string_at)
  // stores the decoded string without repair, so the frontend receives "Ã©".
  // This pins that current behavior: no silent rewriting, and both views agree.
  it("keeps Facebook-style Latin-1 mojibake unrepaired and searchable identically in both views", async () => {
    const mojibake = JSON.parse('"Caf\\u00c3\\u00a9 au lait \\u00f0\\u009f\\u0098\\u0080"') as string;
    expect(mojibake).toBe("CafÃ© au lait ð\u009f\u0098\u0080");
    const rows: Sample[] = [{author: "RenÃ©e", text: mojibake, sender: "RenÃ©e", message: mojibake}];
    const archive = previewArchive(rows);
    const store = await savedStore(savedRecords(rows));
    for (const [query, expected] of [["café", 0], ["😀", 0], ["renée", 0], ["CAFÃ©", 1], ["renÃ©e", 1]] as const) {
      const result = await counts(archive, store, query);
      expect(result, query).toEqual({preview: {post: expected, message: expected}, saved: {post: expected, message: expected}});
    }
    const hit = searchPreview(archive, "au lait").hits.find(h => h.kind === "post");
    expect(hit?.excerpt).toBe(mojibake);
    expect(hit?.title).toBe("RenÃ©e");
  });

  // "a" plus 100 emoji puts the match at unit 201. The preview window starts at
  // 201 - 65 = 136 and the saved window at 201 - 75 = 126: both even, so both
  // land on a low surrogate unless a guard steps back.
  const emojiLead = "a" + "😀".repeat(100) + "needle" + " tail".repeat(60);

  it("does not split an emoji surrogate pair at the start of a long saved-history excerpt", async () => {
    const {saved} = await excerpts(emojiLead, "needle");
    expect(saved).toHaveLength(2);
    for (const excerpt of saved) {
      expect(excerpt).toContain("needle");
      expect(excerpt).not.toMatch(loneSurrogate);
    }
  });

  // Regression: preview-search.ts excerpt() previously had no surrogate-pair guard.
  it("does not split an emoji surrogate pair at the start of a long preview excerpt", async () => {
    const {preview} = await excerpts(emojiLead, "needle");
    expect(preview).toHaveLength(2);
    for (const excerpt of preview) {
      expect(excerpt).toContain("needle");
      expect(excerpt).not.toMatch(loneSurrogate);
    }
  });

  // Regression: both excerpt() functions located the match in the lowercased
  // string but sliced the original. U+0130 (Turkish dotted capital I)
  // lowercases to two UTF-16 units outside a Turkish locale, which shifted the
  // window past the match. Offsets are now mapped back via search-text.ts.
  it("keeps a match after many Turkish capital İ characters inside both excerpts", async () => {
    expect("İ".toLocaleLowerCase()).toHaveLength(2);
    // 60 repetitions contain 240 İ characters, a 240-unit shift: larger than the
    // 65/75-unit lead-in plus the remaining 230/260-unit excerpt window.
    const text = "İZMİR İĞDIR İSTANBUL ".repeat(60) + "needle" + " z".repeat(400);
    const {preview, saved} = await excerpts(text, "needle");
    expect(preview).toHaveLength(2);
    expect(saved).toHaveLength(2);
    for (const excerpt of saved) expect(excerpt).toContain("needle");
    for (const excerpt of preview) expect(excerpt).toContain("needle");
  });

  const family = "👨‍👩‍👧";
  /** The family emoji appears whole or not at all: no orphaned person, ZWJ or surrogate half. */
  const expectWholeFamily = (excerpt: string, label: string) => {
    expect(excerpt, label).not.toMatch(loneSurrogate);
    expect(excerpt.split(family).join(""), label).not.toMatch(/👨|👩|👧|\u200D/u);
  };

  it("keeps an emoji inside the match intact and on the original characters", async () => {
    const text = "😀".repeat(150) + " Cake🎂Party " + "tail ".repeat(80);
    const {preview, saved} = await excerpts(text, "cake🎂party");
    expect(preview).toHaveLength(2);
    expect(saved).toHaveLength(2);
    for (const excerpt of [...preview, ...saved]) {
      expect(excerpt).toContain("Cake🎂Party");
      expect(excerpt).not.toMatch(loneSurrogate);
    }
  });

  it("never cuts a ZWJ family emoji at the start of an excerpt", async () => {
    // Offsets 55..80 sweep both the preview (match - 65) and saved (match - 75) start through the family.
    for (let gap = 55; gap <= 80; gap++) {
      const text = "x".repeat(300) + family + "y".repeat(gap) + "needle" + " tail".repeat(80);
      const {preview, saved} = await excerpts(text, "needle");
      for (const excerpt of [...preview, ...saved]) {
        expect(excerpt, "gap " + gap).toContain("needle");
        expectWholeFamily(excerpt, "gap " + gap);
      }
    }
  });

  it("never cuts a ZWJ family emoji at the end of an excerpt", async () => {
    // Preview ends at match + 165 and saved at match + 185; sweep the family across both.
    for (let gap = 145; gap <= 185; gap++) {
      const text = "x".repeat(400) + "needle" + "y".repeat(gap) + family + "z".repeat(300);
      const {preview, saved} = await excerpts(text, "needle");
      for (const excerpt of [...preview, ...saved]) {
        expect(excerpt, "gap " + gap).toContain("needle");
        expectWholeFamily(excerpt, "gap " + gap);
      }
    }
  });

  it("maps Turkish İ and ı before and within the match back to the original characters", async () => {
    const text = "İ".repeat(300) + " ılık " + "x ".repeat(20) + "İZMİR Needle " + "z ".repeat(200);
    for (const [query, expected] of [["İZMİR NEEDLE", "İZMİR Needle"], ["needle", "Needle"], ["ılık", "ılık"]] as const) {
      const {preview, saved} = await excerpts(text, query);
      expect(preview, query).toHaveLength(2);
      expect(saved, query).toHaveLength(2);
      for (const excerpt of [...preview, ...saved]) expect(excerpt, query).toContain(expected);
    }
  });

  it("handles Turkish İ, astral emoji and ZWJ sequences together", async () => {
    const text = ("İ😀" + family + " ").repeat(50) + "Grüße İZMİR 🎉 Needle " + (family + " ").repeat(60);
    const {preview, saved} = await excerpts(text, "İZMİR 🎉 NEEDLE");
    expect(preview).toHaveLength(2);
    expect(saved).toHaveLength(2);
    for (const excerpt of [...preview, ...saved]) {
      expect(excerpt).toContain("İZMİR 🎉 Needle");
      expectWholeFamily(excerpt, "combined");
    }
  });

  it("still selects the same records for Turkish dotted capital İ text in both views", async () => {
    const rows: Sample[] = [{author: "Fictional", text: "İZMİR İĞDIR İSTANBUL ".repeat(60) + "needle",
      sender: "Fictional", message: "İstanbul"}];
    const archive = previewArchive(rows);
    const store = await savedStore(savedRecords(rows));
    for (const [query, posts, messages] of [["needle", 1, 0], ["İSTANBUL", 1, 1], ["izmir", 0, 0]] as const) {
      expect(await counts(archive, store, query), query)
        .toEqual({preview: {post: posts, message: messages}, saved: {post: posts, message: messages}});
    }
  });
});
