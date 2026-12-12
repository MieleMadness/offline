# Offline — Product Roadmap

**Product:** Offline — *Your memories, on your terms.*  
**Primary platform:** Windows desktop, local-only.  
**Release discipline:** Follow Open-Photo's existing rule. After a **verified green milestone**, the next feature phase increments the 0.x minor by **+0.1** (0.2.0 → 0.3.0). If a phase's build goes red, fix it with a **+0.0.1 patch** (0.3.0 → 0.3.1), not another minor jump. Keep `package.json`, Cargo, Tauri, workflow labels, docs and release tags in sync. Do not call a partial frontend check a green Windows build.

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

## Phase 2 — v0.3.x: Family identities and both import formats

The [0.3.1 technical baseline](https://github.com/MieleMadness/offline/actions/runs/48936672034) passed Windows compilation and the [local synthetic acceptance exercise](PREVIEW-0.3.1-QA.md). The following checklist also records follow-up work in 0.4.0.
### 2A — Product/brand contracts
- [x] Define brand, semantic palette, typography, layout, tone and family identity cues in `docs/BRAND_GUIDE.md`.
- [x] Define permissions/data ownership, sharing defaults, and actual security boundary in `docs/FAMILY_ARCHITECTURE.md`.
- [x] HTML/JSON common model and support levels in `docs/IMPORT_FORMATS.md`.

### 2B — Family profile foundations
- [x] Create, rename and switch local profiles. Save profile metadata when local storage is available.
- [ ] First-run personal vs family library chooser.
- [x] Bind imports to the selected profile before opening the picker and reset filters on switches and replacements.
- [ ] Persist profile-specific indexes after the storage design review in phase 3.
- [ ] No private data in shared global search, logs, temp files or test fixtures.
- [x] UI distinguishes organizational profiles from actual encrypted/password-protected vaults.
- [x] Profile deletion requires confirmation, scope warning and backup guidance.

### 2C — HTML + JSON adapters
- [x] Detect HTML, JSON and mixed ZIP content and report file counts, skipped files and preview records.
- [x] Parse HTML as native DOM/text and extract selected post, Messenger and account layouts.
- [x] Report each text read limit separately, distinguish invalid files from readable HTML without preview records, and skip empty conversations.
- [x] Surface ZIP source paths on posts, messages and activity records. Flag unrecognized HTML layouts.
- [ ] Distinguish additional export layouts and variants with versioned fixtures.
- [x] Compare normalized posts, messages and search activity across paired synthetic HTML and JSON exports.
- [ ] Keep JSON adapter working; normalized output identical by category across formats.
- [x] Synthetic fixtures for HTML and JSON, unknown dates, Unicode, archived JSON threads and multiple parts in one ZIP.
- [x] Add a filterable import report with per-file counts, skip reasons and an explicit detail limit.

**Exit gate:** A family of 3+ profiles can import *different* HTML and JSON synthetic exports without data mixing; core screens populated from both. Rust/frontend tests and an on-demand Windows milestone compile green.

## Phase 3 — v0.4.x onward: Durable local library and search (IN PROGRESS)

The [0.4.0 Windows baseline](https://github.com/MieleMadness/offline/actions/runs/48939099454) passed installation, upgrade and uninstall checks. The 0.5.1 preview continues import recovery and distribution work. Persistent indexes and media playback are still planned.
- [ ] Profile-scoped SQLite schema, migrations, backups and import/source provenance.
- [ ] Multiple ZIPs/parts per person and cross-format duplicate detection with review.
- [ ] Fast full-text search by person, content, date, source and category.
- [x] Run bounded import off the UI thread using one open ZIP.
- [x] Show per-pass progress, support cancellation between ZIP members and preserve the last successful preview.
- [x] Avoid overwriting damaged profile catalogs or a newer catalog detected before saving.
- [ ] Resume a partial import safely. Current retries start from the beginning.
- [ ] Preserve archive originals; notify if a moved/missing file affects previews.
- [ ] Strong per-profile storage/access boundaries. Formal security design before storing sensitive records persistently.

**Exit gate:** Reboot/reopen retains distinct profiles and indexes; large synthetic datasets are indexed without hangs/leaks.

## Phase 4 — Rich social feed and memories (PLANNED)
- [ ] Real images/videos from local archive with verified archive paths, MIME validation and thumbnail caching.
- [ ] Date/person/year filters, post expansion, albums, reels/stories/check-ins where present.
- [ ] Comments/reactions when exported and supported; clear provenance and missing-data messages.
- [ ] Media viewer with keyboard navigation, accessible alt/labels where available, lightweight slideshow.
- [ ] Optional favorites/bookmarks and private collections; no fake social interactions.

**Exit gate:** Real synthetic ZIP media appears inside the right dated posts; rendering is safe and performant on large exports.

## Phase 5 — v0.6.x: Conversations and connections
- [ ] Messenger conversation history complete with sender, dates, media attachments and thread parts.
- [x] Search imported conversations, senders and text. Page through imported history.
- [ ] Add date, attachment and participant filters.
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
- [x] Automated Edge accessibility, contrast, focus and overflow checks across 900/1280/1440 layouts in both themes, including simulated zoom.
- [ ] Verify native text scaling, full keyboard flow, focus visibility and screen reader announcements on Windows.
- [ ] Backup/restore testing, corrupted archive and crash recovery, disk-space management.
- [ ] Developer-facing instructions and end-user help for every feature.

**Exit gate:** User acceptance against representative redacted exports and offline-first security checklist.

## Phase 9 — v1.0.0: Public desktop release
- [x] Configure MieleMadness publisher metadata and add unsigned NSIS and MSIX packaging checks to the opt-in Windows workflow.
- [x] Adopt the custom no-sale license and include committed source and dependency notices in Windows packaging.
- [x] Select Microsoft Store MSIX signing and document [Partner Center setup](STORE.md).
- [ ] Reserve the Store identity and test the signed Store build, including offline startup and update behavior.
- [ ] Windows installer, icon, publisher details, code signing (when available), reproducible release workflow and checksum.
- [ ] Complete redistribution review for third-party tools, runtime and notices.
- [ ] Manual multi-profile acceptance, HTML+JSON acceptance, security/privacy audit, accessibility and uninstall/backup tests.
- [x] Add a [user guide](USER_GUIDE.md), [privacy notice](PRIVACY.md), preview format matrix, changelog and bug report template.
- [ ] Release only when GitHub and local Windows gates are green; label known limitations transparently.

## Beyond 1.0 (optional, not a prerequisite)
- Instagram export, additional social platforms, portable encrypted family backups.
- Offline-only semantic AI discovery, duplicates and contextual memory search with opt-in local models.
- Cross-device family sync only if opt-in encryption and trustworthy sharing can be built.

## Next coding order
1. Finish the [0.5.1 Windows gates](RELEASE.md), including native accessibility, package lifecycle and compatibility checks (#7).
2. Expand paired HTML/JSON fixtures (#6) to more layouts and test large archives before raising preview limits.
3. Review profile storage, backup and deletion semantics before implementing SQLite. Keep archive content in memory meanwhile.
4. Add verified local media previews (#5) after source provenance is reliable.
