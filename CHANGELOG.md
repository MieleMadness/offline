# Changelog

## v0.5.1 — Unreleased Windows preview

- Request plain Cargo output for dependency matching even when CI forces color. Run the MSIX check only after its source and notice inputs are ready.

## v0.5.0 — Unreleased Windows preview

- Adopt the Offline Free Use and Sharing License 1.0. Choose Microsoft Store MSIX signing and separate test packaging from assigned Store identities.
- Package project source from Git, dependency notices and a privacy notice. Add a user guide and privacy-conscious bug report template.
- Show progress through inventory and preview. Cancel between ZIP entries, discard late results and retry without losing the previous preview.
- Preserve unreadable or externally updated profile catalogs. Keep session-only changes available with a warning.

## v0.4.0 — Unreleased Windows preview

- Show per-file preview counts and skip reasons, searchable by path. Trace posts, activity and individual messages to their source files.
- Compare paired HTML and JSON exports in tests. Read additional dates, ignore script and style text, and avoid classifying a downloads folder as advertising.
- Restrict the production WebView to local resources and IPC. Keep the live development server in the development policy.
- Set MieleMadness publisher details and propose free sharing with matching source and no resale. Include the terms in Windows packages.
- Add unsigned NSIS installation and upgrade checks on disposable Windows runners and rehearse MSIX packaging for the Microsoft Store. No public release or signing.

## v0.3.1 — Unreleased Windows preview

- Improve text contrast in both themes. Make scrollable content keyboard accessible and provide a navigation dialog at high zoom.
- Check the production frontend with axe and headless Edge using synthetic records at three window sizes, two zoom levels and both themes.

- Combine the Windows dialog, launch and path settings in one manifest and verify the local preview ZIP against its input files.
- Distinguish invalid input from each read limit and report HTML pages without preview records. Avoid empty conversations from unrecognized pages.

- Open each ZIP once and run inventory and parsing on a background worker. Count actual bytes read against the aggregate budget and warn about potential mixed-format duplicates.
- Fix stale timeline filters after profile switches and replacement imports. Add rename, confirmed removal and a warning when preferences cannot be saved.
- Show matching messages and page through imported history beyond the latest 500 messages.
- Recognize unnumbered message.json files, audio_files, later thread titles and HTML time elements with datetime attributes.
- Lock npm and Cargo dependencies. Build only the Rust library needed by the desktop executable, avoiding the Windows GNU DLL export limit.

## v0.3.0 — Family and HTML/JSON import

- Introduced family profile names, selectable accent avatars and a visible profile switcher.
- Assigned each in-memory ZIP preview to an explicit family profile; separated content on switching.
- Added a read-only, non-executing HTML adapter for commonly exported post, Messenger and data page structures.
- Routed bounded HTML and JSON file reads to the same social archive UI model.
- Added a format-aware import summary displaying HTML/JSON scans, skipped files and limitations.
- Added synthetic Rust HTML-only, mixed JSON/HTML and HTML message/post tests, plus TypeScript profile validation tests.
- Added a brand guide, family access/privacy specification, format compatibility plan and phased roadmap through 1.0.
- Synced package, Tauri, Rust and CI labels at 0.3.0. Full Windows verification is on demand.

**Known limits:** Profiles are organizational, not password locks; content is in memory and resets on exit. HTML parser only recognizes selected layouts; imported HTML is never executed. No actual media previews, persistent family vault, broad format compatibility, or release installer. Full verification pending.

## v0.2.0 — Verified technical baseline

- Chronological social-media-style timeline and posts filter.
- Messenger-style inbox and dated messages with participant names.
- "Your Data" category explorer from supported JSON records.
- Read-only bounded native JSON import and file provenance.
- Fast frontend PR checks, opt-in Windows CI, local PowerShell verifier.
- GitHub frontend and Windows native checks passed before merge; no public installer.

## v0.1.0 — Verified initial desktop baseline

- Tauri desktop ZIP inspector with read-only metadata scanning.
- Source file categories, counts, filename browsing and basic tests.
- Imported UI/UX Pro Max, Impeccable and Emil design skills; created project rules.
