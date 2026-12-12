# Offline — Product Roadmap

**Product:** Offline — *Your memories, on your terms.*  
**Primary platform:** Windows desktop, local-only.  
**Release discipline:** Follow Open-Photo's existing rule. After a **verified green milestone**, the next feature phase increments the 0.x minor by **+0.1** (0.2.0 → 0.3.0). If a phase's build goes red, fix it with a **+0.0.1 patch** (0.3.0 → 0.3.1), not another minor jump. Keep `package.json`, Cargo, Tauri, workflow labels, docs and release tags in sync. Do not call a partial frontend check a green Windows build.

## Integration priorities for December 12, 2026

Offline is a development preview. Start integration from [0.36.1 with verified ZIP reads](https://github.com/MieleMadness/offline/commit/c2c17d6b351e8f0527a86e48424d7399a05dfa72). The default branch still contains the [0.3.0 preview](https://github.com/MieleMadness/offline/commit/58bb138ff0eb4088e3ee78de3000aa778aa4ce69). No single build has passed all of the checks below.

### What the evidence covers

| Revision | Verified scope | Work still open |
| --- | --- | --- |
| [Combined 0.36.1](https://github.com/MieleMadness/offline/commit/ca9562e1ae5ce480a53000d0c8a74ea0e5014179) | Combines [#41](https://github.com/MieleMadness/offline/pull/41) and [#42](https://github.com/MieleMadness/offline/pull/42). Local verification recorded 204 frontend and 78 Rust passes, two ignored Rust tests and a Windows executable. | Encrypted saved batches are readable. Ordinary imports, timeline, messages and search still use previews. The [#42 workflow](https://github.com/MieleMadness/offline/actions/runs/47008501812) skipped native checks. |
| [ZIP review](https://github.com/MieleMadness/offline/commit/c2c17d6b351e8f0527a86e48424d7399a05dfa72) | Three focused Windows tests passed. A separate synthetic test exercised two readers, 32 reads, closure and an unchanged source hash. | [Reconnect](https://github.com/MieleMadness/offline/blob/c2c17d6b351e8f0527a86e48424d7399a05dfa72/src/SocialApp.tsx#L382-L400) still compares inventory. Gallery, inline images and image search can reopen a path. The focused checks do not establish installer readiness. |
| [0.5.1 packaging, #43](https://github.com/MieleMadness/offline/pull/43) | [Windows CI](https://github.com/MieleMadness/offline/actions/runs/48942070488) passed frontend, native import, portable ZIP, NSIS install and upgrade, WebView2, uninstall and unsigned MSIX checks. | Session previews on this branch lack the encrypted workspace features. The packaging and ZIP branches changed 27 files in common. Review the changes individually and rerun the checks together. |

### Implementation order

1. **Verify the original ZIP for every media read.** Bind reconnect, gallery, inline images and AI search to the active workspace and SHA-256 verified file. Reject a replacement with the same names and sizes. Test locking, switching profiles, cancellation and late results with synthetic archives. Keep originals read-only. See [#3](https://github.com/MieleMadness/offline/issues/3), [#5](https://github.com/MieleMadness/offline/issues/5) and [#9](https://github.com/MieleMadness/offline/issues/9).
2. **Establish a combined Windows baseline.** Bring across import progress and cancellation, accessibility, packaging and notices from #43 in focused changes. Compare [index checkpoints](https://github.com/MieleMadness/offline/commit/7d9f1f62e75fb093f1aeaae800fcd40034d40533) with existing recovery before porting missing behavior. Run frontend, locked Rust, native UI and installer lifecycle checks on the same revision. Record results before retiring any superseded proposals.
3. **Complete history import and browsing.** Add explicit start, pause, resume and coverage reporting. Test interrupted imports and recovery before enabling full history. Page timeline, conversations and search across saved batches. Measure large archives and expand paired HTML and JSON fixtures. See [#2](https://github.com/MieleMadness/offline/issues/2), [#6](https://github.com/MieleMadness/offline/issues/6) and [#10](https://github.com/MieleMadness/offline/issues/10).
4. **Finish media and family workflows.** Verify inline photos, video support, resumable indexing and duplicate review. Keep sharing opt-in and test revocation under [#11](https://github.com/MieleMadness/offline/issues/11).
5. **Qualify a release.** Complete [Windows accessibility](https://github.com/MieleMadness/offline/issues/7), offline behavior, privacy, restore, compatibility, redistribution and signing checks. Test an installed upgrade and recovery with synthetic profiles before public distribution.

The milestones below preserve the original plan and branch-specific checklists. Use the priorities above for current sequencing. Assign the next feature version after the combined baseline passes.

## Design principles
- **Social feed first:** Users browse posts, memories, people and dates; raw ZIP names are a secondary troubleshooting area.
- **Family ready:** Every archive belongs to one profile; private by default. Optional shared memories are opt-in.
- **Both official export formats:** HTML and JSON use distinct secure parsing adapters that populate one canonical record model.
- **Local by design:** No Meta credentials, remote services or automatic uploads; originals remain unchanged.
- **Truth over appearance:** No invented activity, friends, media, statistics or misleading support claims.
- **Accessibility:** Keyboard and assistive technology, responsive layout, light/dark, reduced motion and local font availability.
- **Fast iteration:** Local test/build first; lightweight PR checks; Windows full compile only for milestones and on-demand release gates.

## Phase 0 — v0.1.0: Desktop foundation (MERGED / VERIFIED)
- [x] Tauri/React/Rust desktop app, read-only ZIP inventory, file categories, source counts.
- [x] Native ZIP picker, synthetic tests and Windows compile.
- [x] Three design skills in `.agents/skills/`, contributor instructions and repo structure.

**Exit gate:** Full Windows tests and desktop compile green. Completed.

## Phase 1 — v0.2.0: Social-first preview (MERGED / VERIFIED)
- [x] Timeline with date grouping, post body and media-reference indicators.
- [x] Messenger-style people list and messages with sender/date.
- [x] Your Data explorer from recognized JSON records.
- [x] Read-only bounded JSON importer and light/dark responsive interface.
- [x] CI changes: fast frontend on PR; native Windows compile on demand.
- [ ] Hands-on Windows visual acceptance and representative export compatibility beyond synthetic fixtures (tracked separately; **no public installer** until passed).

**Exit gate:** GitHub Windows and frontend success; completed as technical development baseline, not a production release.

## Phase 2 — v0.3.x: Family identities and both import formats (CURRENT)
### 2A — Product/brand contracts
- [x] Define brand, semantic palette, typography, layout, tone and family identity cues in `docs/BRAND_GUIDE.md`.
- [x] Define permissions/data ownership, sharing defaults, and actual security boundary in `docs/FAMILY_ARCHITECTURE.md`.
- [x] HTML/JSON common model and support levels in `docs/IMPORT_FORMATS.md`.

### 2B — Family profile foundations
- [ ] First-run personal vs family library chooser; create, rename and switch local profiles.
- [ ] Per-profile archive ownership: explicit import target, no automatic cross-profile merging.
- [ ] Persist profile metadata and index scope locally; prevent stale async import from switching owner.
- [ ] No private data in shared global search, logs, temp files or test fixtures.
- [ ] UI distinguishes organizational profiles from actual encrypted/password-protected vaults.
- [ ] Profile deletion requires confirmation, scope warning and backup guidance.

### 2C — HTML + JSON adapters
- [ ] Auto-detect HTML vs JSON inside ZIP; provide a preview of detected/unsupported sections.
- [ ] Safe HTML parser (DOM/text, **never** render imported HTML in live WebView).
- [ ] Extract representative HTML posts, Messenger threads and account/activity entries with timestamps and provenance.
- [ ] Keep JSON adapter working; normalized output identical by category across formats.
- [ ] Synthetic fixture matrix for both export formats, missing/ambiguous timestamps, archived threads and multiple parts.
- [ ] Import health screen: what was found, imported, skipped, incompatible and why.

**Exit gate:** A family of 3+ profiles can import *different* HTML and JSON synthetic exports without data mixing; core screens populated from both. Rust/frontend tests and an on-demand Windows milestone compile green.

## Phase 3 — v0.4.x: Durable local library and search
- [ ] Profile-scoped SQLite schema, migrations, backups and import/source provenance.
- [ ] Multiple ZIPs/parts per person and cross-format duplicate detection with review.
- [ ] Fast full-text search by person, content, date, source and category.
- [ ] Incremental/background import with progress, cancellation, retry and resource budgets.
- [ ] Preserve archive originals; notify if a moved/missing file affects previews.
- [ ] Strong per-profile storage/access boundaries. Formal security design before storing sensitive records persistently.

**Exit gate:** Reboot/reopen retains distinct profiles and indexes; large synthetic datasets are indexed without hangs/leaks.

## Phase 4 — v0.5.x: Rich social feed and memories
- [ ] Real images/videos from local archive with verified archive paths, MIME validation and thumbnail caching.
- [ ] Date/person/year filters, post expansion, albums, reels/stories/check-ins where present.
- [ ] Comments/reactions when exported and supported; clear provenance and missing-data messages.
- [ ] Media viewer with keyboard navigation, accessible alt/labels where available, lightweight slideshow.
- [ ] Optional favorites/bookmarks and private collections; no fake social interactions.

**Exit gate:** Real synthetic ZIP media appears inside the right dated posts; rendering is safe and performant on large exports.

## Phase 5 — v0.6.x: Conversations and connections
- [ ] Messenger conversation history complete with sender, dates, media attachments and thread parts.
- [ ] Search across people/conversations; filter by date, attachments and participant.
- [ ] Friend/follower/group/event relationship views from exported data.
- [ ] Conversation output (readable HTML/PDF/text) for the archive owner; no accidental sharing.
- [ ] Explicit missing encrypted-chat warnings and documented import limitations.

**Exit gate:** Large conversations remain responsive; a thread never crosses profile boundaries.

## Phase 6 — v0.7.x: Understand Your Data
- [ ] Clear categorized views for searches, ads/interests, third-party/off-platform events, account settings, logins/devices, locations/check-ins and reactions where included.
- [ ] Timeline/filter/source detail for each supported data type, with privacy-sensitive defaults.
- [ ] Explain in plain language what each exported field represents, citing export source, avoiding unsupported inferences.
- [ ] Data export/retention controls, privacy report and profile-specific delete/reindex.
- [ ] User-controlled summary metrics (only where computed from actual records).

**Exit gate:** The app clearly distinguishes what was supplied in the ZIP from what may exist on Meta's systems.

## Phase 7 — v0.8.x: Family Memories & strong private vaults
- [ ] Per-profile encryption at rest and vetted key management; strong isolation even under a shared Windows account if a profile password is used.
- [ ] Family Memories view built from **explicitly selected** posts/media. Consent and revocation are mandatory.
- [ ] No automatic sharing of messages, searches, precise locations, logins or advertising activity.
- [ ] Family member roles, profile switch authentication/lock, recovery/backup guidance.
- [ ] Tests against cross-profile search results, cache leakage and sharing after revocation.

**Exit gate:** External threat review and data-isolation tests. Do not label a profile as secured until real encryption/authentication exists.

## Phase 8 — v0.9.x: Compatibility, scale and polish
- [ ] More Facebook export vintages, HTML layouts and JSON schemas; multiple selected data categories; multipart ZIP.
- [ ] Documented compatibility matrix with synthetic fixtures, safe fallbacks and accuracy checks.
- [ ] 10k/100k+ content performance benchmarks, thumbnail budgets, search scale and stress tests.
- [ ] Browser-like accessibility audit, dark/light focus and contrast, 900/1280/1440 resolutions.
- [ ] Backup/restore testing, corrupted archive and crash recovery, disk-space management.
- [ ] Developer-facing instructions and end-user help for every feature.

**Exit gate:** User acceptance against representative redacted exports and offline-first security checklist.

## Phase 9 — v1.0.0: Public desktop release
- [ ] Windows installer, icon, publisher details, code signing (when available), reproducible release workflow and checksum.
- [ ] App license decided; third-party skill licenses and bundled runtime attribution retained.
- [ ] Manual multi-profile acceptance, HTML+JSON acceptance, security/privacy audit, accessibility and uninstall/backup tests.
- [ ] User guide, supported-format matrix, changelog and issue templates.
- [ ] Release only when GitHub and local Windows gates are green; label known limitations transparently.

## Beyond 1.0 (optional, not a prerequisite)
- Instagram export, additional social platforms, portable encrypted family backups.
- Offline-only semantic AI discovery, duplicates and contextual memory search with opt-in local models.
- Cross-device family sync only if opt-in encryption and trustworthy sharing can be built.

## Original preview coding order (historical)
**First** profile-scoped import ownership and basic profile management. **Then** HTML adapter + common data model. **Then** write regression tests covering family isolation and HTML/JSON parity. Branch per cohesive milestone, batch dependent changes locally, keep Windows CI opt-in until release check. Issue trackers: #5 media, #6 Facebook compatibility, #7 visual acceptance.
