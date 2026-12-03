import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ImportedArchive } from "../social-model";
import Messages from "./Messages";

const ordinaryMessages = Array.from({ length: 250 }, (_, i) => ({
  id: "message-" + i, sender: "Jules", timestamp: 1_700_000_001 + i,
  text: "Ordinary conversation update", attachments: 0,
}));
const archive: ImportedArchive = {
  report: { archiveName: "fictional.zip", formatHint: "JSON", totalFiles: 1, totalUncompressedBytes: 0,
    displayedFiles: 0, entries: [], sections: [] },
  social: {
    posts: [], dataCategories: [], filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0,
    formatHint: "JSON", filesSkipped: 0, warnings: [],
    conversations: [{
      id: "thread", title: "Weekend plans", participants: ["Jules", "Morgan"], lastTimestamp: 1_700_000_250,
      messages: [{ id: "old", sender: "Morgan", timestamp: 1_700_000_000,
        text: "Fictional orchid picnic", attachments: 0 }, ...ordinaryMessages],
    }],
  },
};

describe("conversation search", () => {
  it("shows a matching message older than the initial conversation window", () => {
    const markup = renderToStaticMarkup(<Messages archive={archive} query=" ORCHID " sourceZip={null}/>);
    expect(markup).toContain("Fictional orchid picnic");
    expect(markup).toContain("Filtered by conversation search");
    expect(markup).not.toContain("older messages");
  });

  it("keeps the normal history window for a name-only match or a cleared query", () => {
    for (const query of ["Weekend plans", ""]) {
      const markup = renderToStaticMarkup(<Messages archive={archive} query={query} sourceZip={null}/>);
      expect(markup).toContain("Ordinary conversation update");
      expect(markup).toContain("older messages");
      expect(markup).not.toContain("Fictional orchid picnic");
    }
  });
});
