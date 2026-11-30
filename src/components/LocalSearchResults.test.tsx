import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LocalSearchResults } from "./LocalSearch";
import { AiResultContent } from "./AiResultDetails";
import type { ImportedArchive } from "../social-model";

const archive: ImportedArchive = {
  report: { archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: [] },
  social: {
    posts: [], filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0, formatHint: "JSON", filesSkipped: 0, warnings: [],
    conversations: [{ id: "thread", title: "Fictional conversation", lastTimestamp: null,
      participants: ["Alex"], messages: [
        { id: "other", sender: "Alex", timestamp: null, text: "Unrelated message", attachments: 0 },
        { id: "match", sender: "Alex", timestamp: null, text: "Full message from the current preview", attachments: 0 },
      ] }],
    dataCategories: [{ id: "security", label: "Security", fileCount: 1, records: [
      { title: "Other device", detail: "Another record in the same file", sourcePath: "fictional-private-source.json", timestamp: null },
      { title: "Fictional login", detail: "Full private account record", sourcePath: "fictional-private-source.json", timestamp: null },
    ] }],
  },
};

const matches = [
  { id: "fictional-private-source.json", reason: "Fictional login details", categoryId: "security", target: { kind: "data", category: 0, index: 1 } as const },
  { id: "posts.json", reason: "Fictional birthday post", target: { kind: "post", index: 0 } as const },
  { id: "interests.json", reason: "Fictional ad interest", categoryId: "advertising" },
  { id: "photos/one.jpg", reason: "Local image similarity",
    target: { kind: "photo", member: "photos/one.jpg", zipPath: "private-local-path.zip" } as const },
];

function renderResults(showPrivate: boolean, results = matches) {
  return renderToStaticMarkup(<LocalSearchResults archive={archive} sourceZip={null} matches={results}
    showPrivate={showPrivate} onTogglePrivate={() => {}}/>);
}

describe("AI search result privacy", () => {
  it("omits private content and source names from concealed result markup", () => {
    const markup = renderResults(false);
    expect(markup).toContain("Show private values");
    expect(markup).toContain("Private data record");
    expect(markup).not.toContain("fictional-private-source.json");
    expect(markup).not.toContain("Fictional login details");
    expect(markup).toContain("Fictional birthday post");
    expect(markup).toContain("Fictional ad interest");
    expect(markup).toContain("photos/one.jpg");
    expect(markup).toContain("Open photo");
    expect(markup).not.toContain("View record");
    expect(markup).not.toContain("private-local-path.zip");
  });

  it("shows private values when requested and offers a way to hide them", () => {
    const markup = renderResults(true);
    expect(markup).toContain("Hide private values");
    expect(markup).toContain("View record");
    expect(markup).not.toContain("Full private account record");
    expect(markup).toContain("fictional-private-source.json");
    expect(markup).toContain("Fictional login details");
  });

  it("omits the privacy control when there are no private matches", () => {
    expect(renderResults(false, matches.slice(1))).not.toContain("Show private values");
  });
});

describe("opening AI results", () => {
  it("opens the exact message with its conversation context", () => {
    const markup = renderToStaticMarkup(<AiResultContent archive={archive} sourceZip={null}
      target={{ kind: "message", thread: 0, index: 1 }}/>);
    expect(markup).toContain("Fictional conversation");
    expect(markup).toContain("Full message from the current preview");
    expect(markup).not.toContain("Unrelated message");
  });

  it("opens the exact record even when multiple records share a source file", () => {
    const markup = renderToStaticMarkup(<AiResultContent archive={archive} sourceZip={null}
      target={{ kind: "data", category: 0, index: 1 }}/>);
    expect(markup).toContain("Full private account record");
    expect(markup).not.toContain("Another record in the same file");
  });
});
