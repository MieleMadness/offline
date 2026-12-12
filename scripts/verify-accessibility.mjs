// Exercise the production frontend with synthetic IPC and no live server.
import { strict as assert } from "node:assert";
import { chromium } from "playwright-core";
import { createRequire } from "node:module";

const axePath = createRequire(import.meta.url).resolve("axe-core/axe.min.js");
const failures = new Set();
const browser = await chromium.launch({ channel: "msedge" });

function mockDesktop() {
  let stop;
  let first = true;
  window.__TAURI_INTERNALS__ = {
    transformCallback() { return 1; },
    async invoke(command, args) {
      if (command === "plugin:dialog|open") return "sample.zip";
      if (command === "cancel_import") return stop();
      if (command !== "import_archive") throw new Error("Unexpected command " + command);
      if (first) {
        first = false;
        args.progress.onmessage({ stage: "inventory", completed: 140000, total: 250000 });
        await new Promise(resolve => { stop = resolve; });
        throw "Import cancelled.";
      }
      return {
        report: {
          archiveName: "sample.zip", totalFiles: 1, totalUncompressedBytes: 234, displayedFiles: 1,
          entries: [{ path: "posts/summer.json", bytes: 234, section: "posts", kind: "json" }],
        },
        social: {
          sources: [
            { path: "posts/summer.json", outcome: "Previewed", records: 1 },
            { path: "posts/unreadable.json", outcome: "Invalid JSON", records: 0 },
          ],
          filesRead: 1, jsonFilesRead: 1, htmlFilesRead: 0, formatHint: "JSON", filesSkipped: 1,
          warnings: ["Skipped 1 file (invalid JSON or non-UTF-8 HTML)."],
          posts: [{ id: "a", text: "Summer trip", author: "Alex", mediaCount: 1,
            timestamp: 1700000000, sourcePath: "posts/summer.json" }],
          dataCategories: [{ id: "searches", label: "Search history", fileCount: 1,
            records: [{ title: "Peaches", detail: "Fruit", timestamp: 1700000000, sourcePath: "searches.json" }] }],
          conversations: [{ id: "chat", participants: ["Lee"], title: "Summer book club",
            messages: Array.from({ length: 101 }, (_, i) => ({
              id: String(i), sender: "Lee", text: "Edition " + i, timestamp: 1700000000 + i, attachments: 0,
              sourcePath: "inbox/book_club/message_1.json",
            })) }],
        },
      };
    },
  };
}

async function verify(width, height, zoom, colorScheme) {
  // Browser zoom reduces the available CSS viewport and scales rendered pixels.
  const viewport = { width: Math.floor(width / zoom), height: Math.floor(height / zoom) };
  const compact = viewport.width <= 720;
  const label = [width, height, zoom, colorScheme].join(" / ");
  const page = await browser.newPage({ viewport, deviceScaleFactor: zoom, colorScheme, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  page.on("pageerror", error => failures.add(error.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === "http://localhost" && /^\/(assets\/[\w.-]+)?$/.test(url.pathname)) {
      return route.fulfill({ path: "dist" + (url.pathname === "/" ? "/index.html" : url.pathname) });
    }
    failures.add("Unexpected network request " + url.origin);
    return route.abort();
  });
  await page.addInitScript(mockDesktop);
  await page.goto("http://localhost/");
  await page.addScriptTag({ path: axePath });
  const button = name => page.getByRole("button", { name, exact: true });
  const focusIs = locator => locator.evaluate(el => el === document.activeElement);
  async function audit(view) {
    const issues = await page.evaluate(async () => {
      const result = await window.axe.run();
      return result.violations.flatMap(v => v.nodes.map(n =>
        [v.id, n.target.join(" "), n.any[0]?.data?.contrastRatio].join(" ")));
    });
    for (const issue of issues) failures.add([colorScheme, view, issue].join(" "));
    const overflow = await page.locator("body, main, .soc-sidebar, .soc-topbar, .soc-inbox, .soc-chat, .soc-import-summary, .soc-progress")
      .evaluateAll(els => els.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.className || e.tagName));
    for (const area of overflow) failures.add([label, view, "overflow", area].join(" "));
  }
  await button("Set up a profile").waitFor();
  await audit("Welcome");
  await button("Set up a profile").click();
  const name = page.getByLabel("Profile name");
  assert(await focusIs(name), label + " profile focus");
  await name.fill("A".repeat(50));
  await page.keyboard.press("Enter");
  await button("Choose your Facebook ZIP").click();
  await page.getByRole("progressbar", { name: "Checking archive entries" }).waitFor();
  await audit("Import progress");
  await button("Cancel import").focus();
  await page.keyboard.press("Enter");
  await page.getByText("Import cancelled.", { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains("soc-import"));
  await button("Choose your Facebook ZIP").click();
  await page.getByText("Summer trip").waitFor();
  const sourceToggle = page.getByText("Source files and results", { exact: true });
  await sourceToggle.click();
  const sourceList = page.getByRole("list", { name: "Source files" });
  await sourceList.getByText("Invalid JSON").waitFor();
  await page.getByLabel("Only files without preview records").check();
  assert.equal(await sourceList.getByRole("listitem").count(), 1);
  await audit("Import details");
  await sourceToggle.click();
  const openMenu = button("Open navigation");
  if (compact) {
    await openMenu.focus();
    await page.keyboard.press("Enter");
    await audit("Navigation");
    await page.keyboard.press("Escape");
    assert(await focusIs(openMenu), label + " restore focus");
    assert.equal(await page.getByRole("navigation").count(), 0);
  }
  for (const title of ["My timeline", "Messages", "Your data", "Archive files"]) {
    if (compact) await openMenu.click();
    await page.getByRole("navigation").getByText(title, { exact: true }).click();
    assert(await focusIs(page.getByRole("main")), label + " section focus");
    await audit(title);
    if (title === "Messages") {
      await button("Older").click();
      await page.getByLabel("Show source paths").check();
      await page.getByText("inbox/book_club/message_1.json", { exact: true }).waitFor();
      await page.locator("article").getByText("Edition 0", { exact: true }).waitFor();
      await audit("Older");
    }
    await page.keyboard.press("Control+k");
    const search = page.getByRole("searchbox");
    assert(await focusIs(search), label + " search focus");
    await search.fill("no such record");
    await audit(title + " empty");
    await page.keyboard.press("Escape");
    assert.equal(await search.inputValue(), "");
    assert(await focusIs(page.getByRole("main")), label + " return from search");
  }
  await page.close();
  console.log("Checked", label);
}

try {
  for (const theme of ["light", "dark"]) {
    for (const [width, height] of [[900, 620], [1280, 800], [1440, 900]]) {
      for (const zoom of [1, 1.5]) await verify(width, height, zoom, theme);
    }
  }
} finally {
  await browser.close();
}
assert.deepEqual([...failures], []);
