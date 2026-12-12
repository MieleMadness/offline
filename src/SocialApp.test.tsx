// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import SocialApp from "./SocialApp";
import { PROFILE_STORAGE_KEY, deserializeProfiles } from "./profiles";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class { constructor(public onmessage: (value: unknown) => void) {} },
}));

beforeEach(() => {
  localStorage.clear();
  render(<SocialApp/>);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

function click(text: string) {
  fireEvent.click(screen.getByText(text));
}

function nameProfile(value: string, action = "Create profile") {
  fireEvent.change(screen.getByLabelText("Profile name"), { target: { value } });
  click(action);
}

async function load(name: string, text: string, count = 0) {
  vi.mocked(open).mockResolvedValueOnce("fixture.zip");
  const report = {
    archiveName: "fixture.zip", totalFiles: 1, totalUncompressedBytes: 100,
  };
  const social = {
    sources: [{ path: "posts.json", outcome: "Previewed", records: 1 }],
    filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0, filesSkipped: 0, warnings: [],
    dataCategories: [], formatHint: "JSON",
    posts: [{ id: "1", text, mediaCount: 0, sourcePath: "posts.json", timestamp: null }],
    conversations: count ? [{
      id: "chat", title: "Book club", participants: ["Lee"],
      messages: Array.from({ length: count }, (_, i) => ({
        id: String(i), text: i ? "Message " + i : "First edition", sender: "Lee", timestamp: null, attachments: 0,
        sourcePath: i ? "chat/message_1.json" : "chat/message_2.json",
      })),
    }] : [],
  };
  vi.mocked(invoke).mockResolvedValueOnce({ report, social });
  click("Import for " + name);
  await screen.findByText(text);
}

it("keeps three imports separate and resets filters on switch and replacement", async () => {
  nameProfile("Alex");
  await load("Alex", "Sunday");
  click("Add family member");
  nameProfile("Lee");
  await load("Lee", "Monday");
  click("Add family member");
  nameProfile("Sam");
  await load("Sam", "Tuesday");
  click("Posts with media");
  expect(screen.queryByText("Tuesday")).toBeNull();
  const profiles = deserializeProfiles(localStorage.getItem(PROFILE_STORAGE_KEY));
  fireEvent.change(screen.getByRole("combobox", { name: "Current family profile" }),
    { target: { value: profiles[0]!.id } });
  expect(screen.getByText("Sunday")).toBeTruthy();
  expect(screen.queryByText("Monday")).toBeNull();
  click("Posts with media");
  await load("Alex", "Wednesday");
  expect(screen.queryByText("Sunday")).toBeNull();
  expect(localStorage.getItem(PROFILE_STORAGE_KEY)).not.toContain("Wednesday");
});

it("locks selection during the picker and keeps the preview on cancel or failure", async () => {
  nameProfile("Alex");
  await load("Alex", "Keep this");
  const picker = screen.getByLabelText("Current family profile") as HTMLSelectElement;
  vi.mocked(open).mockResolvedValueOnce(null);
  click("Import for Alex");
  expect(picker.disabled).toBe(true);
  await waitFor(() => expect(picker.disabled).toBe(false));
  vi.mocked(open).mockResolvedValueOnce("bad.zip");
  vi.mocked(invoke).mockRejectedValueOnce("Cannot read ZIP");
  click("Import for Alex");
  await screen.findByText("Cannot read ZIP");
  expect(screen.getByText("Keep this")).toBeTruthy();
  expect(picker.disabled).toBe(false);
});

it("cancels the right job, ignores late results, and allows another import", async () => {
  nameProfile("Alex");
  await load("Alex", "Keep this");
  vi.mocked(open).mockResolvedValueOnce("replacement.zip");
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce((_command, args) => {
    const { progress } = args as { progress: { onmessage: (value: unknown) => void } };
    progress.onmessage({ stage: "preview", completed: 14, total: 20 });
    return new Promise(resolve => { finish = () => resolve(null); });
  }).mockResolvedValueOnce(undefined);
  click("Import for Alex");
  await screen.findByText("14 of 20 entries");
  const jobId = (vi.mocked(invoke).mock.calls[1]![1] as { jobId: string }).jobId;
  expect(screen.getByRole("progressbar", { name: "Building preview" })).toBeTruthy();
  click("Cancel import");
  expect(invoke).toHaveBeenLastCalledWith("cancel_import", { jobId });
  expect(screen.getByText("Cancelling import…")).toBeTruthy();
  finish();
  await screen.findByText("Import cancelled. Your previous preview is unchanged.");
  expect(screen.getByText("Keep this")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  await load("Alex", "New archive");
  expect(screen.queryByText("Keep this")).toBeNull();
});

it("keeps ownership through rename and confirms removal", async () => {
  nameProfile("Alex");
  await load("Alex", "Garden");
  click("Rename");
  nameProfile("Avery", "Save name");
  expect(screen.getByText("Avery's archive preview")).toBeTruthy();
  click("Remove…");
  click("Cancel");
  expect(screen.getByText("Garden")).toBeTruthy();
  click("Remove…");
  click("Remove profile");
  expect(screen.queryByText("Garden")).toBeNull();
  expect(localStorage.getItem(PROFILE_STORAGE_KEY)).toBe("[]");
});

it("moves keyboard focus to a fresh section and returns it after clearing search", async () => {
  nameProfile("Alex");
  await load("Alex", "Garden", 1);
  const main = screen.getByRole("main");
  main.scrollTop = 600;
  fireEvent.click(screen.getByRole("button", { name: /^Messages/ }));
  expect(main.scrollTop).toBe(0);
  expect(document.activeElement).toBe(main);
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const search = screen.getByRole("searchbox", { name: "Search people or messages" });
  expect(document.activeElement).toBe(search);
  fireEvent.change(search, { target: { value: "missing" } });
  fireEvent.keyDown(search, { key: "Escape" });
  expect(document.activeElement).toBe(main);
  expect(screen.getByRole("region", { name: "Conversation: Book club" })).toBeTruthy();
});

it("warns when changes cannot persist while allowing session use", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Storage blocked"); });
  nameProfile("Alex");
  expect(screen.getByRole("alert").textContent).toContain("could not be saved");
  expect(screen.getByText("Import for Alex")).toBeTruthy();
});

it("keeps damaged preferences intact while permitting a session-only profile", () => {
  cleanup();
  localStorage.setItem(PROFILE_STORAGE_KEY, "[broken");
  render(<SocialApp/>);
  nameProfile("Alex");
  expect(screen.getByRole("alert").textContent).toContain("could not be saved");
  expect(localStorage.getItem(PROFILE_STORAGE_KEY)).toBe("[broken");
});

it("does not overwrite a newer profile catalog from another window", () => {
  nameProfile("Alex");
  const newer = localStorage.getItem(PROFILE_STORAGE_KEY)!.replace("Alex", "Avery");
  localStorage.setItem(PROFILE_STORAGE_KEY, newer);
  click("Rename");
  nameProfile("Casey", "Save name");
  expect(screen.getByRole("alert").textContent).toContain("could not be saved");
  expect(localStorage.getItem(PROFILE_STORAGE_KEY)).toBe(newer);
});

it("finds messages beyond the previous 500-message cutoff and resets paging", async () => {
  nameProfile("Lee");
  await load("Lee", "Books", 501);
  fireEvent.click(screen.getByRole("button", { name: /^Messages/ }));
  const chat = within(screen.getByRole("region", { name: "Conversation: Book club" }));
  click("Older");
  expect(chat.getByText("Message 400")).toBeTruthy();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "EDITION" } });
  expect(chat.getByText("First edition")).toBeTruthy();
  expect(chat.queryByText("chat/message_2.json")).toBeNull();
  click("Show source paths");
  expect(chat.getByText("chat/message_2.json")).toBeTruthy();
  expect(chat.queryByText("Message 400")).toBeNull();
  fireEvent.change(search, { target: { value: "" } });
  expect(chat.getByText("Message 500")).toBeTruthy();
});
