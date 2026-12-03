import {describe, expect, it} from "vitest";
import {historyRecordView} from "./history-view";
import type {HistoryRecord} from "./history-store";

describe("saved history text projection", () => {
  it("retains message sender, conversation, Unicode and source provenance", () => {
    const row = historyRecordView({kind: "message", id: "fictional", value: {
      title: "Fictional family", sourcePath: "messages/fictional.json",
      message: {sender: "Fictional Alex", text: "Hello 👋\nSecond line", timestamp: 0},
    }});
    expect(row).toMatchObject({title: "Fictional Alex · Fictional family", body: "Hello 👋\nSecond line",
      timestamp: 0, source: "messages/fictional.json", concealed: false});
  });
  it("conceals account title, body, date and source until explicitly revealed", () => {
    const record: HistoryRecord = {kind: "data", id: "fictional", value: {record: {
      title: "Fictional private title", detail: "Fictional private detail", timestamp: 123, sourcePath: "private/fictional.json",
    }}};
    const hidden = historyRecordView(record);
    expect(hidden).toMatchObject({concealed: true, timestamp: null, source: "", body: ""});
    expect(JSON.stringify(hidden)).not.toContain("Fictional private");
    expect(historyRecordView(record, true)).toMatchObject({title: "Fictional private title", body: "Fictional private detail", timestamp: 123});
  });
  it("tolerates legacy records without coercing objects or trusting invalid dates", () => {
    const row = historyRecordView({kind: "post", id: "old", value: {author: {}, text: {secret: "fictional"}, timestamp: Infinity, sourcePath: []}});
    expect(row).toMatchObject({title: "Saved post", body: "", timestamp: null, source: ""});
    expect(historyRecordView({kind: "message", id: "old", value: {message: null}}).title).toBe("Unknown sender");
  });
  it("bounds displayed strings and leaves markup as plain text", () => {
    const row = historyRecordView({kind: "post", id: "fictional", value: {
      text: "<script>fictional()</script>" + "x".repeat(10_000), timestamp: 253_402_300_800,
    }});
    expect(row.body).toHaveLength(8_001); expect(row.body).toContain("<script>"); expect(row.body.endsWith("…")).toBe(true);
    expect(row.timestamp).toBeNull();
  });
});
