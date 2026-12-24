// Roadmap 05: field-level coverage for keyword search, comparing which record
// fields the preview archive (searchPreview) and saved encrypted history
// (scanSearch + searchRows) actually search. All names and text are fictional.
//
// Fields both views search are asserted as parity. Fields or query shapes
// where the two views currently disagree are pinned as KNOWN DIVERGENCE so a
// future change in either view is noticed; they are reported, not fixed here.
import "fake-indexeddb/auto";
import {IDBFactory} from "fake-indexeddb";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {HistoryStore, type HistoryRecord} from "./history-store";
import {saveSnapshot, seal} from "./vault";
import {scanSearch, searchRows} from "./saved-search";
import {searchPreview} from "./preview-search";
import type {SocialArchive} from "./social-model";

const source = "e".repeat(64);
const signal = new AbortController().signal;
const when = 1_650_000_000;

interface Fixture {
  post: {author: string; text: string; sourcePath: string};
  chat: {title: string; participants: string[]; sender: string; text: string; folder: string};
  data: {categoryId: string; label: string; title: string; detail: string; sourcePath: string};
}

const fixture: Fixture = {
  post: {author: "Morgan Fictive", text: "Lantern festival by the river",
    sourcePath: "your_activity_across_facebook/posts/your_posts_1.json"},
  chat: {title: "Harbor Club", participants: ["Sasha Example", "Morgan Fictive"], sender: "Sasha Example",
    text: "Bring the lanterns tonight", folder: "messages/inbox/harborclub_123"},
  data: {categoryId: "places_visited", label: "Places", title: "Riverside check-in",
    detail: "Synthetic location note", sourcePath: "your_activity/places.json"},
};

function previewArchive(f: Fixture): SocialArchive {
  return {
    posts: [{id: "p0", timestamp: when, author: f.post.author, text: f.post.text, sourcePath: f.post.sourcePath, mediaCount: 0}],
    conversations: [{id: "chat0", title: f.chat.title, participants: f.chat.participants, lastTimestamp: when,
      messages: [{id: "m0", sender: f.chat.sender, timestamp: when, text: f.chat.text, attachments: 0}]}],
    dataCategories: [{id: f.data.categoryId, label: f.data.label, fileCount: 1,
      records: [{title: f.data.title, detail: f.data.detail, timestamp: when, sourcePath: f.data.sourcePath}]}],
    filesRead: 3, htmlFilesRead: 0, jsonFilesRead: 3, filesSkipped: 0, formatHint: "JSON", warnings: [],
  };
}

function savedRecords(f: Fixture): HistoryRecord[] {
  return [
    {kind: "post", id: "post-0", value: {author: f.post.author, text: f.post.text, timestamp: when, sourcePath: f.post.sourcePath}},
    {kind: "message", id: "message-0", value: {conversationId: f.chat.folder, sourcePath: f.chat.folder + "/message_1.json",
      title: f.chat.title, participants: f.chat.participants,
      message: {text: f.chat.text, sender: f.chat.sender, timestamp: when}}},
    {kind: "data", id: "data-0", value: {categoryId: f.data.categoryId, categoryLabel: f.data.label,
      record: {title: f.data.title, detail: f.data.detail, sourcePath: f.data.sourcePath, timestamp: when}}},
  ];
}

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

async function savedStore(records: HistoryRecord[], owner = "fictional-fields") {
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

type Tally = {post: number; message: number; summary: number; data: number};

async function tally(archive: SocialArchive, store: HistoryStore, query: string): Promise<{preview: Tally; saved: Tally}> {
  const hits = searchPreview(archive, query, "all", "all", 250).hits;
  const index = await scanSearch(store, source, query, signal, vi.fn());
  const rows = index ? searchRows(index, "all", "all", false) : [];
  return {
    preview: {post: hits.filter(h => h.kind === "post").length,
      message: hits.filter(h => h.id.startsWith("message:")).length,
      summary: hits.filter(h => h.id.startsWith("conversation:")).length,
      data: hits.filter(h => h.kind === "data").length},
    saved: {post: rows.filter(r => r.kind === "post").length,
      message: rows.filter(r => r.kind === "message" && !r.summary).length,
      summary: rows.filter(r => r.kind === "message" && r.summary).length,
      data: rows.filter(r => r.kind === "data").length},
  };
}

const t = (post: number, message: number, summary: number, data: number): Tally => ({post, message, summary, data});

describe("field-level keyword search coverage in preview and saved history", () => {
  it("searches the same post, message, thread and account-data fields in both views", async () => {
    const archive = previewArchive(fixture);
    const store = await savedStore(savedRecords(fixture));
    const cases: [field: string, query: string, expected: Tally][] = [
      ["post text + message text", "LANTERN", t(1, 1, 0, 0)],
      ["post author + thread participant", "morgan fictive", t(1, 0, 1, 0)],
      ["message sender", "Sasha Example", t(0, 1, 0, 0)],
      ["thread title", "harbor club", t(0, 0, 1, 0)],
      ["post source path", "your_posts_1.json", t(1, 0, 0, 0)],
      ["data title", "riverside", t(0, 0, 0, 1)],
      ["data detail", "location note", t(0, 0, 0, 1)],
      ["data category label", "PLACES", t(0, 0, 0, 1)],
      ["data source path", "your_activity/places.json", t(0, 0, 0, 1)],
      ["absent text", "nonexistent", t(0, 0, 0, 0)],
    ];
    for (const [field, query, expected] of cases) {
      expect(await tally(archive, store, query), field).toEqual({preview: expected, saved: expected});
    }
  });

  it("KNOWN DIVERGENCE: only saved history searches message source paths and data category IDs", async () => {
    const archive = previewArchive(fixture);
    const store = await savedStore(savedRecords(fixture));
    // Preview messages search sender + text, and thread summaries search title + participants;
    // the saved view also checks the message file path (as a thread summary).
    expect(await tally(archive, store, "harborclub_123/message_1.json"))
      .toEqual({preview: t(0, 0, 0, 0), saved: t(0, 0, 1, 0)});
    // Preview data search joins label, title, detail and path, but not the category ID.
    expect(await tally(archive, store, "places_visited"))
      .toEqual({preview: t(0, 0, 0, 0), saved: t(0, 0, 0, 1)});
  });

  it("KNOWN DIVERGENCE: only the preview matches a query spanning two fields", async () => {
    const archive = previewArchive(fixture);
    const store = await savedStore(savedRecords(fixture));
    // Preview joins fields with a space before matching; saved history checks each field separately.
    expect(await tally(archive, store, "Morgan Fictive Lantern"))
      .toEqual({preview: t(1, 0, 0, 0), saved: t(0, 0, 0, 0)});
    expect(await tally(archive, store, "Sasha Example Bring"))
      .toEqual({preview: t(0, 1, 0, 0), saved: t(0, 0, 0, 0)});
    expect(await tally(archive, store, "Places Riverside"))
      .toEqual({preview: t(0, 0, 0, 1), saved: t(0, 0, 0, 0)});
  });

  it("KNOWN DIVERGENCE: the preview truncates queries to 200 characters but saved history does not", async () => {
    const long: Fixture = {...fixture, post: {...fixture.post, text: "z".repeat(250)}};
    const archive = previewArchive(long);
    const store = await savedStore(savedRecords(long));
    const exact = "z".repeat(200);
    expect(await tally(archive, store, exact)).toEqual({preview: t(1, 0, 0, 0), saved: t(1, 0, 0, 0)});
    // The 201st character onward is ignored by the preview only.
    expect(await tally(archive, store, exact + "MISSING"))
      .toEqual({preview: t(1, 0, 0, 0), saved: t(0, 0, 0, 0)});
  });

  it("trims surrounding whitespace in both views and returns nothing for blank queries", async () => {
    const archive = previewArchive(fixture);
    const store = await savedStore(savedRecords(fixture));
    expect(await tally(archive, store, "  \t harbor club \n")).toEqual({preview: t(0, 0, 1, 0), saved: t(0, 0, 1, 0)});
    expect(await tally(archive, store, " \n\t ")).toEqual({preview: t(0, 0, 0, 0), saved: t(0, 0, 0, 0)});
  });
});
