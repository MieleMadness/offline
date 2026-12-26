# Offline engineering handoff

## Current assignment for Claude

**Roadmap item 06, Windows ZIP opening.** Determine why a read-only open sometimes takes about 11 seconds before hashing starts. Claude owns the independent diagnosis. Codex owns integration, testing and the roadmap. Start with a written review. Coordinate before changing production code or launching parallel benchmarks.

The reference build is [0.79.0 at 0b6080d](https://github.com/MieleMadness/offline/commit/0b6080d410653b5b532b09a160ad885ffe10069c) on [draft PR #89](https://github.com/MieleMadness/offline/pull/89). Its [Windows and frontend checks passed](https://github.com/MieleMadness/offline/actions/runs/51405702628). This is an unreleased engineering baseline. Check the current branch before using these numbers. The older preview clone example in the README targets a different revision.

Use the existing project on D: in this workspace. The older C: Documents entry points to the same working tree. Keep one source checkout, with GitHub for source history and review. Keep build caches, local diagnostics and generated files under ignored `out/` or the harness's isolated temporary folder. Never commit real export data, raw diagnostic traces, machine identifiers or access tokens. See [AGENTS.md](../AGENTS.md), [privacy](PRIVACY.md) and [verified media](VERIFIED_MEDIA.md).

## Trace the request

| Component | What to check |
| --- | --- |
| [Workspace media](../src/workspace-media.ts) | New import calls `read_profile_archive`. Reconnect calls `open_media_source`. Report which path was measured. |
| [Native source](../src-tauri/src/faces.rs) | `open_locked` opens read-only with Windows `FILE_SHARE_READ`. The timer includes path checks and the open call. Full SHA-256 verification uses explicit offsets, checks length and EOF, and rewinds the same handle. |
| [Inventory](../src-tauri/src/archive.rs) and [preview](../src-tauri/src/social.rs) | Inventory collects validated document positions. Preview reads content after directory validation. Preserve saved full-history cursor order and text budgets. |
| [Gallery](../src-tauri/src/media.rs) | Eligible Windows imports prepare an index from the parsed directory. Reuse is capped at 8 MiB and bound to the locked source. Measure first page and visible thumbnails separately. |
| [PowerShell generator](../scripts/verify-gallery-stress.ps1) and [driver](../scripts/check-gallery-stress.mjs) | The generator owns the temporary ZIP. The driver checks repeated imports, original fingerprints, lock lifetime, revocation and gallery results. |

## What the evidence supports

- The [standalone control](ACCEPTANCE.md#independent-read-only-opens) reproduced the long wait on C: and D: before launching the app. Both default and sequential access saw it. That isolates an operating-system open delay without identifying the component responsible.
- [Repeated imports on PR #89](https://github.com/MieleMadness/offline/pull/89) measured **11,010, 0 and 1 ms** for the same 649 MB file. The corresponding import times were 12,297, 1,215 and 1,189 ms. A 50,000-photo fixture with an extra 1 GiB of stored payload opened in 4 ms or less in all four standalone probes. File size alone is insufficient to predict the wait.
- The [paired inventory comparison](ACCEPTANCE.md#import-pass-comparison) improved from 673 to 218 ms. That test excludes opening and hashing. Keep it separate from end-to-end measurements.

## Reproduce on Windows

Use PowerShell 7, the [Windows Rust toolchain](RUST_TOOLCHAIN.md) and the project dependencies. The following commands assume the standard Cargo output location unless `CARGO_TARGET_DIR` is set. Use one host at a time.

```powershell
git status -sb
git log -1 --oneline
npm run build
cargo build --locked --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,gallery-qa --example workspace_qa
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'src-tauri/target' }
$exe = Join-Path $target 'release/examples/workspace_qa.exe'
$case = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto','-ImportFirst','-Count','200000','-UniquePaths')
pwsh @case -VerifyPasses 3
pwsh @case -ProbeOpen
```

Each command generates a different fixture. Passes within one command share a file. The probe command opens the ZIP several times before the host runs, so its subsequent import is a separate condition. See [full acceptance procedure](ACCEPTANCE.md#import-timing-and-windows-file-opens) for the remaining layouts.

## Claude's first review and next experiment

Claude Code reviewed published source excerpts and synthetic measurements with tools disabled. The review identified an important timing gap. The existing `-ProbeOpen` runs **after** `Get-FileHash` has already read the ZIP. It cannot measure the first open after creation. A wait involving a filesystem filter, another process holding a handle, or a Windows opportunistic lock remains a hypothesis. No component has been identified.

### First follow-up by Codex

After Claude's review, a temporary standalone copy of the generator used the 200,000-photo settings above. Each fresh ZIP was 649,124,676 bytes. The control started a stopwatch at ZIP writer disposal, waited for the selected interval, then timed only `File.OpenHandle` with read access, read-only sharing and no access hint. It ran before the generator's first file-size query or hash. After closing the handle it hashed the ZIP, repeated the open and hashed again. Both post-open hashes matched within each run. No app ran in this control.

| Time since writer closed | First open | Open after hashing |
| ---: | ---: | ---: |
| 1 ms | 11,005 ms | 11,001 ms |
| 60,005 ms | 11,015 ms | 11,012 ms |

One sample per condition shows that waiting a minute did not eliminate the delay here. It cannot distinguish work triggered by opening the file from a filesystem or handle wait. Do not add a sleep to the importer. The temporary control is separate from the committed `-ProbeOpen` command.

### Next review

1. Make the pre-hash measurement reproducible in an opt-in synthetic harness. Start a monotonic timer after the ZIP writer closes. Create a fresh file for each age, and vary the delay before the first read-only open. Avoid metadata probes and hashing before that measurement. Keep the regular app verification sequence unchanged.
2. Record elapsed age, open time, byte count, time after hashing and independent fingerprint agreement. Alternate run order and repeat each condition. A change with age would justify investigating post-creation work but would not prove it. A slow open at every age would not rule out background work that outlasts the tested ages.
3. Compare the same generator on the mini PC and external storage when available. Change one factor at a time. Report the spread and all slow runs. Keep any system tracing local and scoped to the synthetic workload. A list of installed filters cannot establish causation.

Do not disable scanning, add exclusions, relax sharing, skip integrity checks or change the original archive. Stop on a mismatch. No production workaround is justified by the current evidence.

### First-open benchmark (implemented and run by Claude)

Steps 1 and 2 above now exist as the opt-in `-FirstOpen` mode of the [generator](../scripts/verify-gallery-stress.ps1), with helpers in [first-open-benchmark.ps1](../scripts/first-open-benchmark.ps1). It launches no host and needs no build. Regular runs are unchanged, and `-Executable` remains mandatory without `-FirstOpen`. See the [procedure and results](ACCEPTANCE.md#first-open-benchmark).

```powershell
pwsh -NoProfile -File scripts/first-open-benchmark.test.ps1
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 200000 -UniquePaths -VariedPhotos -FirstOpenRepeats 3
```

Measured results: all five fresh 200,000-entry opens took 11.0 seconds, across both name encodings. At 60 seconds, one of three opens was slow. In each slow sample, the reopen after hashing also took about 11 seconds. Fingerprints always matched.

Second run with `-FirstOpenWorkspace` (scratch on D:, default temp on C:): all four 200,000-entry opens took 11.0 seconds, including both at 60 seconds. On this machine the wait also occurred outside C: and system temp. A 50,000-entry run with `-FirstOpenResults` produced valid JSON whose summary matched its samples. It also showed that fixtures differ in bytes between samples because of entry timestamps. Next step: on a second machine, run `-FirstOpenRepeats 4 -FirstOpenAgesMs 0,60000,180000` on each volume. Report how often the wait occurs at each age. Age results are correlational. A wait that fades with age would be consistent with post-write processing but would not prove it. A wait that persists would not rule out background work that lasts longer than the tested ages or runs on its own schedule. Attributing the wait to a component needs local tracing scoped to the synthetic workload.

#### Content and extension variants (measured 2026-12-24)

`-FirstOpenVariants Zip,ZipAsDat,FillerAsZip,FillerAsDat` separates file content (real ZIP or same-length random filler) from extension (`.zip` or `.dat`). If the wait follows the extension, a scanner or filter keyed on file type is the most likely cause. If it follows the content, something that parses ZIPs is.

Result: the tests passed, then one run of the commands below (all 28 cases, including later additions, pass as of 2026-12-24). Scratch was on D: (NTFS, fixed, not linked), 200,000 entries, 649,124,676 bytes in every sample, all fingerprints matched, 2 samples per variant at age 0:

| Variant | open median ms | reopen median ms | hash ms |
|---|---|---|---|
| Zip | 11006.7 | 11003.4 | ~12200–13000 |
| ZipAsDat | 11004.6 | 11011.4 | ~12200–12500 |
| FillerAsZip | 4.0 | 1.2 | ~860–900 |
| FillerAsDat | 3.7 | 0.8 | ~820–880 |

The roughly 11 s wait **follows the content, not the extension**. Renaming a ZIP to `.dat` changes nothing. Same-length filler opens in about 4 ms. Reopening right after the hash waits again, so the result is not cached per file. Hashing ZIP content is also about 14 times slower. That points to something that inspects ZIP content on every open (most likely real-time antivirus archive scanning). This was not confirmed: no security settings were inspected or changed. With only n=2 per variant on one machine, treat this as a strong indication, not a proof.

Follow-up fixes to the scripts, after this run, with tests rerun and passing: a sample whose length differs from the length probe is now flagged `Rejected='length'`. It stays in the raw samples but is left out of the summary. In regular (host) mode, a fingerprint cross-check failure no longer hides an earlier host or app exit failure. It is reported as a warning instead. The benchmark was not rerun after these fixes. Commands:

```powershell
pwsh -NoProfile -File scripts/first-open-benchmark.test.ps1
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 200000 -UniquePaths -VariedPhotos -FirstOpenAgesMs 0 -FirstOpenRepeats 2 -FirstOpenVariants Zip,ZipAsDat,FillerAsZip,FillerAsDat -FirstOpenWorkspace -FirstOpenResults out/first-open-variants.json
```

Review fixes from an independent read-only review:
- A cleanup error no longer replaces the measurement failure. This covers the per-sample cleanup (`Invoke-FirstOpenStep`) and the workspace cleanup.
- Fixture removal reports the file name, attempt count and last error.
- Mismatch errors name the sample, the variant, and the expected and actual sizes or both hashes.
- The JSON adds `failedSample`, `failedVariant` and `failedPhase`.
- The drive report adds filesystem, drive type, a system-drive flag and a linked-scratch flag. The same object goes to the console line and to the JSON `drive` field.

Still open:
- The GPU-counter warnings drop the exception message.
- Bus or media type and Defender state are not recorded.
- ZIP-only variant runs (`Zip,ZipAsDat`) have no length probe to compare against.
- Proposal, not implemented: hold one history reader across pause/resume in `HistoryImportControls` so a resume no longer reopens and re-hashes the ZIP (about 23 s per resume). See the assessment below.

### Paused-history reader assessment (2026-12-24, read-only)

This is a review only. No code was changed.
- **Locking.** The ZIP is opened with `FILE_SHARE_READ` (`faces.rs:114`). While paused, the user cannot rename, move or delete it. A hung app keeps the lock. Each held session takes one of four slots (`history_sources.rs:63`).
- **Cancellation.** Today the reader closes in `history-run.ts` `finally` and is tied to the workspace lease signal. A reader held after `finish(lease)` would escape profile lock, workspace switch and replacement. It needs its own abort path for those cases, unmount, an idle timer and a release control. Resuming without the file dialog also changes the UI text and flow, so it is not UI-free.
- **Privacy.** The native session keeps the open archive and validated member order, which contain personal file names (`history_sources.rs:8,115`). The JS closure keeps the path.
- **Alternatives without native or UI changes:** none skip the hash. `Lease::open` always runs the full SHA-256 check (`history_sources.rs:110`), and TypeScript cannot read size or modification time (no fs plugin). A fingerprint-first check needs a native protocol change.
- **Recommendation:** if approved as a UI task, hold the reader for a few minutes at most. Release it on lock, switch, replacement, unmount and window close.

### Search parity outcomes (2026-12-24)

The excerpt mapping and emoji/flag boundary fixes are implemented in `src/search-text.ts` with tests. Two of 383 tests timed out on the first full run and passed on two reruns. The three field differences remain open, with recommendations in [the roadmap](ROADMAP.md). The preview does not highlight matches (`QuickSearch.tsx:97`). Saved history does.

### Search and benchmark diagnostics polish (2026-12-24)

- Saved-history `describe()` lowercases each candidate field once and passes that lowercased copy to `findMatchRange(text, needle, folded?)`, so a located hit is not lowercased again. Matching is unchanged. The preview path is unchanged because the string it matches and the string it builds the excerpt from are different. Spy tests in `src/search-text.test.ts` count the calls.
- `Get-FirstOpenRedactedText` replaces temp and workspace paths with `<temp>` and the user profile with `<profile>` in cleanup warnings and removal errors. Final cleanup, host shutdown and the length probe (which now runs through `Invoke-FirstOpenStep`) no longer hide the primary error. After a successful run, a workspace cleanup failure is now an error instead of a warning. Gaps: short 8.3 path forms are not matched, and a Ctrl+C stop is not recorded as the primary error.
- Checks: first-open script tests pass, 386/386 Vitest tests pass with no timeouts, and `tsc -b` and `vite build` succeed. The two earlier timeouts were never named. Likely causes are the 600,000-iteration PBKDF2 tests (`vault`, `backup`, `face-data`) and the large-text tests under the 5 s default.
- Proposed next tasks that need no hardware: record per-test durations to name the slow tests; derive one test key per file or use fewer test iterations, keeping one test at the production count; set explicit timeouts on the large-text tests; include the exception message in the GPU-counter warnings.

The ignored `out/first-open-control.ps1` remains the one-sample reference. The new mode replaces its single age with a schedule, adds a second fingerprint path and stops on the first failure.

## Connected history timing

On December 25, 2026, a 649,124,676-byte synthetic ZIP took 11,003 ms to open on D: and same-length filler took 2.7 ms. Both sets of fingerprints matched. The Windows component causing the initial delay remains unidentified.

v0.80.0 reuses the profile’s existing read-only connection with an independent logical cursor and weak ownership. Each history session verifies the full SHA-256 digest and checks the expected profile fingerprint. Only the active history session holds its directory. Close, cancellation and EOF retire that session. A profile without a connection uses the picker. Never retain a history lease while paused.

Run `cargo test --locked --manifest-path src-tauri/Cargo.toml compare_connected_history_open -- --ignored --nocapture` on Windows with space for a temporary synthetic ZIP. One local debug run used a 638,578,017-byte ZIP with 200,001 entries. Preparation included the full hash, ZIP parsing and document ordering. The first page was read and checked separately.

| Order | Access | Preparation |
| --- | --- | ---: |
| 1 | Connected | 1,726 ms |
| 2 | Reopen | 12,365 ms |
| 3 | Reopen | 12,642 ms |
| 4 | Connected | 1,524 ms |

The mean difference was 10.88 seconds on one PC. Both paths used the same hashing code. These numbers exclude initial connection, file selection and saving batches. Repeat on other hardware before extrapolating.

The field differences listed above were resolved in v0.80.0. Per-test timings identified the aggregate reference budget fixture at 1,299 ms before and 51 ms after counting serialized bytes incrementally. The two previous timeout names remain unknown. Production verification settings are unchanged.

## Return to integration

Report the tested revision, command, fixture, pass count, per-stage timings, integrity results, competing explanations and a falsifiable next step. Identify which observations were measured directly. Use [the roadmap](ROADMAP.md) for remaining work and [release discipline](RELEASE.md) for code changes. Run `npm test`, `npm run build` and `cargo test --locked --manifest-path src-tauri/Cargo.toml` for implementation changes. Report Windows installer results separately.
