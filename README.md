# Offline

**Offline** — *Your memories, on your terms.*

A privacy-first Windows desktop application for exploring downloadable social history, starting with Facebook. Offline turns exported posts into a chronological feed, organizes Messenger conversations by participant and date, and shows the account/activity records actually found in the files. No account login or cloud uploads.

> **v0.5.0 development preview.** Public distribution is pending Windows acceptance, export compatibility checks and installer verification. See the [release checklist](docs/RELEASE.md).

## The experience

| Area | What you'll see |
| --- | --- |
| My Timeline | Familiar post cards sorted by month and date, with year filters and attachment references |
| Messages | Conversation list by name, sender, dates and chronological message bubbles |
| Your Data | Categorized previews of account, advertising, searches, devices, locations and other exported activity |
| Archive Files | Read-only ZIP inventory for original filenames, sizes and metadata |
| Family Profiles (preview) | Create, rename, switch and remove local profiles. Each holds one ZIP preview per session. |

Select a profile and choose **Import for** to open its ZIP. A successful import replaces that person's preview. Cancelling or encountering an error preserves the previous preview. Removing a profile clears its preview and saved name. Keep your ZIP for future imports.

The progress bar counts ZIP entries separately for inventory and preview. **Cancel import** stops at the next entry boundary. Already reading a large file? Let that read finish. Offline discards its result. Choose **Import for** again to retry from the beginning.

Press **Ctrl+K** to search the current section and **Esc** to clear the search. Messages shows matching senders or message text. If only the conversation name or participant list matches, the whole imported thread appears. Use **Older** and **Newer** for pages of 100 messages. Clear the search to return to the latest page.

Open **Source files and results** above the preview to search HTML and JSON paths or isolate files that contributed no records. Posts and activity show the original path. In Messages, turn on **Show source paths** to see which part each message came from. Filenames can contain private names, so leave them out of bug reports.

At higher zoom, use **Open navigation** to reach profiles and library sections. Press **Esc** to close the dialog and return to the button. On the first launch, **Set up a profile** takes you directly to the name field.

**Import both Facebook export formats:** ZIP bundles with **JSON** or **HTML** content are recognized and routed to format-specific parsers that populate the same views. This is *initial preview support*, not universal compatibility with every Meta export variation. The import summary explains what was scanned or skipped.

## Important family privacy distinction

Family profiles currently organize content in app memory. Names/colors can be saved as local app preferences, but imported post/message contents are **not** persisted between app restarts. Profile switching is **not authentication or encryption**; everyone using the same Windows login could potentially switch to another person's preview. For private family use before encrypted profile vaults ship, use separate Windows user accounts and do not import sensitive archives when someone else has access to your OS session.

Individual archives remain read-only. Offline never requests Facebook credentials or uploads ZIP content.

## Local development on Windows

Prerequisites: Node.js 22+, Rust (MSVC), Visual Studio C++ Build Tools, and the Tauri 2/WebView2 Windows prerequisites.

```powershell
git clone https://github.com/MieleMadness/offline.git
cd offline
npm ci
npm run tauri dev
```

Local validation (recommended after each cohesive change):

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1
```

When a milestone requires a Windows binary:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\verify-local.ps1 -BuildDesktop
```

Run `npm run test:accessibility` after building the frontend to check keyboard behavior, contrast and layout in Microsoft Edge. The test uses synthetic records, intercepts requests locally and needs Edge installed.

GitHub runs frontend checks on pull requests. Manual workflow dispatch or a temporary `[windows]` PR title marker also requests Windows compilation, Edge checks, package verification and disposable installer tests. These checks publish no binaries.

## Current safety and limitations

- Only local ZIP imports, never unzip/export to disk or execute imported HTML/JavaScript.
- HTML is parsed as inert text/DOM; exports with unrecognized HTML layouts may show empty/missing sections.
- JSON and HTML file reading is bounded to protect memory; current limits are 1,000 candidate files, 4 MiB per text file, and 48 MiB text data per archive, with additional post/message/record caps.
- UTF-8 HTML is supported; HTML using other encodings may be skipped with a warning.
- Media referenced by a post is not yet decoded or displayed.
- Some export timestamps are ambiguous; timezone-less HTML dates are approximate, and unsupported dates remain undated.
- Some encrypted Messenger history may not appear in a standard Facebook export.
- Family archive imports are currently session-only; multi-file reconciliation and persistent storage are future milestones.
- Only synthetic data should be used in tests, issues and CI logs.

## Project guide

- [Getting started and troubleshooting](docs/USER_GUIDE.md)
- [Privacy notice](docs/PRIVACY.md)
- [Brand, fonts, palette and interface style](docs/BRAND_GUIDE.md)
- [Complete phased roadmap](docs/ROADMAP.md)
- [Family architecture and protection requirements](docs/FAMILY_ARCHITECTURE.md)
- [HTML and JSON import strategy](docs/IMPORT_FORMATS.md)
- [Security boundaries](docs/SECURITY.md)
- [Required three design skills](docs/DESIGN_SKILLS.md)
- [Changelog](CHANGELOG.md)

## Free use and sharing

Copyright © 2026 MieleMadness. The [Offline Free Use and Sharing License 1.0](LICENSE) makes Offline free and source-available. Anyone, including a business, can use and modify it. Redistributors must provide matching source, keep the terms and notices, identify changes and share for free. Selling copies or forks, charging for access and including Offline in paid bundles are prohibited. Optional paid services and voluntary donations are allowed. Third-party components retain their licenses. Your archives and your output remain yours.

The no-sale restriction falls outside the [Open Source Definition](https://opensource.org/osd). The Windows packages include source and third-party notices. Microsoft Store MSIX certification is the selected signing route. [Distribution and signing](docs/RELEASE.md) are still in progress.
