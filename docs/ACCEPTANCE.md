# Offline — Family archive acceptance checklist

## Import timing and Windows file opens

Use the optimized [gallery test host](#verifying-and-reopening-shared-and-legacy-folders) built with `gallery-qa`. A normal app build omits these timers. The test driver uses a newly generated ZIP and an isolated WebView2 profile. Each pass reserves a new import, compares the native digest with the independent fingerprint, checks the inventory totals and tests the read lock. Closing the old connection must revoke its token before another import. PowerShell checks the ZIP again after the host exits.

```powershell
$exe = 'src-tauri/target/release/examples/workspace_qa.exe'
$import = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto','-ImportFirst')
pwsh @import -Count 200000 -UniquePaths -VerifyPasses 3
pwsh @import -Count 100000 -UniquePaths -PathRepeats 16 -LegacyNames -VerifyPasses 3
pwsh @import -Count 100000 -DisjointPaths -PathRepeats 42 -VerifyPasses 2
pwsh @import -Count 200000 -UniquePaths -ExtraMovies 2047
pwsh @import -Count 250000 -DisjointPaths
pwsh @import -Count 200000 -UniquePaths -ProbeOpen
```

The native timer records the read-only open, full fingerprint, ZIP parse, inventory, social preview, optional photo index, and directory retention or disposal. The driver also measures the entire import call, including the WebView2 round trip. The first photo page is timed separately. An elapsed value of zero means less than one millisecond. Native timing lines contain elapsed times and a cache status only.

### Independent read-only opens

`-ProbeOpen` measures four .NET opens of the same generated ZIP before launching the application. Each uses read access and read-only sharing. The middle two request sequential access. All four handles close before the app starts. Run this control separately because it can change subsequent timings.

| Synthetic ZIP and temporary volume | Default | Sequential | Sequential | Default |
| --- | ---: | ---: | ---: | ---: |
| 200,000 photos, 649 MB, C: | 11,018 ms | 11,010 ms | 11,001 ms | 1 ms |
| 200,000 photos, 649 MB, D: | 11,016 ms | 11,007 ms | 11,014 ms | 11,004 ms |
| 100,000 deep paths, 559 MB, C: | 11,007 ms | 11,005 ms | 11,001 ms | 11,013 ms |
| 100,000 legacy names, 365 MB, C: | 6 ms | 1 ms | <1 ms | <1 ms |

The delay reproduced without the app running. Moving the synthetic test to D: and requesting sequential access did not reliably shorten it. The measurements do not establish a file-size threshold, identify the Windows component responsible or describe external-drive behavior. They do not justify changing the production sharing mode or verification. For the D: control only, the test process used the checkout's ignored output directory for TEMP and TMP.

### First-open benchmark

`-FirstOpen` times the first read-only open of a newly written ZIP. It builds no app and launches no host. Each sample writes a fresh fixture with the same generator options and seed. Fixtures have the same length but are not byte-identical, because ZIP entries keep the current write time. Fingerprints are therefore compared within a sample, not across samples. A monotonic clock starts when the ZIP writer closes. The script sleeps until the target age, then times `File.OpenHandle` with read access, read-only sharing and no access hint. No metadata query, hash or other open comes first. Ages alternate in ABBA order across rounds.

After the timed open, each sample hashes with `Get-FileHash`, times a second open, then hashes again on that handle with positional reads. That second pass checks length and EOF. The handle length, the listing and both fingerprints must agree. Any mismatch or open failure stops the run. The fixture is deleted after each sample, and the temporary folder is removed at the end.

```powershell
pwsh -NoProfile -File scripts/first-open-benchmark.test.ps1
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 50000 -FirstOpenRepeats 1 -FirstOpenAgesMs 0
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 200000 -UniquePaths -VariedPhotos -FirstOpenRepeats 3
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 200000 -LegacyNames -VariedPhotos -FirstOpenRepeats 2 -FirstOpenAgesMs 0
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 50000 -FirstOpenAgesMs 0,10 -FirstOpenRepeats 1 -FirstOpenResults out/first-open-claude-check.json
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -FirstOpen -Count 200000 -UniquePaths -VariedPhotos -FirstOpenAgesMs 0,60000 -FirstOpenRepeats 2 -FirstOpenWorkspace
```

The default ages are 0 and 60000 ms. Under `pwsh -File`, a list such as `-FirstOpenAgesMs 0,60000` arrives as one string. The script splits it on commas and checks each value. Each sample line reports target and actual age, open, hash, reopen, write and delete times and the byte count. The summary for each age lists the minimum, median and maximum open, slow opens at or above `-FirstOpenSlowMs` (default 1000 ms) and the slow sample numbers. The optional `-FirstOpenResults <new>.json` file holds the same data plus generator parameters and the volume root. It redacts temporary paths and refuses to overwrite an existing file. It also records the default temp volume and whether `-FirstOpenWorkspace` was used.

`-FirstOpenWorkspace` puts the scratch folder in a new `out/first-open-scratch-<guid>` folder inside the checkout instead of system temp. It leaves TEMP and TMP unchanged. The script refuses a linked `out` folder. Cleanup deletes only that run's `first-open-<n>.zip` or `.dat` files and `first-open-length-probe.zip`, never recurses or follows links, and removes the folder only if it is empty. Otherwise it keeps the folder and prints a warning. Both modes print only the scratch and default temp drive letters and the free space, and stop before generating fixtures if less than 4 GiB plus any payload is free. The first sample can overshoot age 0 by about 30 ms of first-call overhead, so ages below about 50 ms are not distinct. Host-only options such as `-ProbeOpen`, `-StartupOnly` and `-Frames` are rejected. Six ages and ten repeats are the maximum. A 200,000-photo sample writes about 649 MB with `-UniquePaths` and 468 MB with `-LegacyNames`.

`-FirstOpenVariants` (1 to 4 of `Zip`, `ZipAsDat`, `FillerAsZip`, `FillerAsDat`) is for separating content from extension. Filler is seeded random data of the same length as the ZIP, with no `0x50` byte, so it cannot contain a ZIP signature. The length is taken from a probe ZIP that is deleted before the first sample. A sample whose length differs from the probe is kept in `samples` with `Rejected: "length"`, left out of `summary`, and fails the run. First measured run (2026-12-24, D:, n=2 per variant): Zip and ZipAsDat opened in a median of about 11,005 ms, while FillerAsZip and FillerAsDat opened in about 4 ms. The wait follows the content, not the extension. Runs that use variants other than `Zip` write format 2 JSON. The JSON also records `failedSample`, `failedVariant`, `failedPhase` and a `drive` object (letter, filesystem, drive type, system drive, linked scratch), the same object the console line prints. See the [handoff](ENGINEERING_HANDOFF.md#content-and-extension-variants-measured-2026-12-24) for the commands and full results.

#### First-open results (2026-12-24, local Windows 11 machine, default temp volume, one run each)

| Fixture | Target age | Samples | Open ms (min / median / max) | Slow opens (sample) | Reopen ms median |
| --- | --- | --- | --- | --- | --- |
| 50,000, 111 MB | 0 | 1 | 729 / 729 / 729 | 0 | 1.4 |
| 200,000 `-UniquePaths -VariedPhotos`, 649 MB | 0 | 3 | 11002 / 11010 / 11010 | 3 (1, 4, 5) | 11005 |
| same | 60000 | 3 | 1.1 / 1.1 / 11001 | 1 (2) | 1.6 |
| 200,000 `-LegacyNames -VariedPhotos`, 468 MB | 0 | 2 | 11004 / 11013 / 11022 | 2 (1, 2) | 11003 |

All fingerprints matched. Every slow open took 11.0 seconds (11000 to 11022 ms). In each slow sample, the second open after `Get-FileHash` also took about 11 seconds, and the hash took 12 to 16 seconds instead of about 1 second. Fast samples had opens near 1 ms and hashes near 1 second. Five of five fresh 200,000-entry opens were slow. At 60 seconds, the round-1 sample was slow, and the two later samples were fast. The 111 MB fixture opened in 729 ms, below the threshold but well above 1 ms.

The wait reproduced without the app and with both name encodings. It recurred on the second open after hashing and occurred at least once 60 seconds after writing. These observations do not identify the Windows component responsible or establish a cause. Age is not isolated from other activity on the machine, so background or post-write work is not ruled out by any result here. With so few samples, the runs do not establish a size threshold or a reliable age cutoff. They were all on one volume of one machine.

#### Second volume and results file (2026-12-24, same machine, one run each)

| Fixture | Scratch | Target age | Samples | Open ms (min / median / max) | Slow opens (sample) | Reopen ms median |
| --- | --- | --- | --- | --- | --- | --- |
| 50,000, 111 MB, `-FirstOpenResults` | C: (temp) | 0 | 1 | 3165 | 1 (1) | 3.5 |
| same | C: (temp) | 10 (actual 38) | 1 | 2667 | 1 (2) | 1.8 |
| 200,000 `-UniquePaths -VariedPhotos`, 649 MB | D: (`-FirstOpenWorkspace`) | 0 | 2 | 11002 / 11006 / 11010 | 2 (1, 4) | 11008 |
| same | D: (`-FirstOpenWorkspace`) | 60000 | 2 | 11001 / 11013 / 11026 | 2 (2, 3) | 5502 |

The JSON file was valid, and its summary matched its samples. All fingerprints matched. On D:, all four opens took 11.0 seconds, including both at 60 seconds. Three of the four reopens after hashing also waited about 11 seconds, and their hashes took 12.7 to 13.3 seconds. Sample 2 reopened in 1.2 ms and hashed in 0.8 seconds. The 111 MB opens took 2.7 and 3.2 seconds this time, compared with 729 ms earlier, but their reopens were fast. The scratch folder was removed. On this machine the 11-second wait occurred both in C: temp and in the D: workspace. These were single runs on one machine, so they do not show whether a per-volume or machine-wide component is involved. They neither establish a cause nor rule out background work.

### Import pass comparison

Run `cargo test --release --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,gallery-qa --lib compare_inventory_and_preview_passes -- --ignored --nocapture`. The test alternates the two implementations on 100,000 synthetic photo paths and two JSON documents, six samples each. It compares the serialized report and social preview on every run. With ZIP opening, hashing and directory parsing outside the timer, local medians were 673 ms for separate passes and 218 ms for a combined pass. This isolates the duplicate directory walk. Both modes use the current inventory code.

The profile importer collects validated JSON and HTML entry numbers during inventory. It reads content only after the full directory succeeds. The same balanced preview order and text budgets apply. Independent social scans and resumable history still perform their own validation. A regression fixture places the documents after 5,001 photos and compares the inventory and preview with the independent readers.

### Windows import results

Each row lists consecutive fresh imports of the same fixture with v0.79.0. Values are milliseconds. The photo page starts after the import returns. The fixtures have no text records, so these desktop runs measure media-heavy ZIPs. The paired test and mixed-format tests above cover preview ordering.

| Fixture | Read-only open | Inventory | Photo index preparation | Full import | First photo page |
| --- | ---: | ---: | ---: | ---: | ---: |
| 200,000 shared-parent photos | 1 / 1 / <1 | 526 / 361 / 381 | 174 / 154 / 144 | 1,656 / 1,284 / 1,282 | 14 / 19 / 19 |
| 100,000 legacy names | <1 / 1 / 1 | 238 / 216 / 219 | 96 / 89 / 87 | 927 / 865 / 848 | 13 / 14 / 12 |
| 100,000 deep paths | 11,016 / 11,014 | 2,499 / 1,519 | 348 / 443 | 16,024 / 14,606 | 21 / 27 |
| 200,000 photos and 2,049 MOVs | 11,016 | 1,625 | 433 | 14,751 | 28 |
| 250,000 unrelated folders | 11,008 | 629 | 215 | 12,894 | 24 |

All ten imports passed. Each of the five fixtures passed both independent fingerprint checks. The mixed fixture also verified Live Photo matches and clip access. The first page measures metadata return, before visible thumbnails.

A separate v0.78.0 control after the standalone opens took 1,913 ms on the shared-parent layout, 1,164 ms on the legacy layout and 13,198 ms on the deep layout. The old build did not time its file open during import. System load and file caching varied. The combined pass saved CPU work, but the deep-folder total was slower in the new desktop runs. For the 250,000-entry run, 11,008 of 12,894 ms elapsed before hashing. The remaining 1,886 ms included 506 ms hashing, 390 ms parsing, 629 ms inventory, 215 ms gallery preparation and 95 ms releasing the large directory, plus rounding and IPC.

## Fresh searches and first gallery visits

The synthetic Windows driver now checks five unrelated searches on the first visit to a new connection before applying any other filter. They cover a long folder and filename match, a miss, two other paths and a filename. Each search checks the result count and original ZIP slot. Repeated and narrowed searches run separately on a later visit.

Use the [optimized test host](#verifying-and-reopening-shared-and-legacy-folders) and the same v0.78.0 scripts for both versions. The three-pass cases close the source and reject stale tokens between connections. The first two passes query the initial page immediately. The last pass checks visible thumbnails before querying. Each run uses an isolated, recently generated ZIP.

```powershell
$exe = 'src-tauri/target/release/examples/workspace_qa.exe'
$gallery = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto')
pwsh @gallery -Count 200000 -UniquePaths -VerifyPasses 3
pwsh @gallery -Count 100000 -DisjointPaths -LegacyNames -PathRepeats 16 -VerifyPasses 3
pwsh @gallery -Count 100000 -DisjointPaths -PathRepeats 42 -VerifyPasses 3
pwsh @gallery -Count 200000 -UniquePaths -ImportFirst
pwsh @gallery -Count 200000 -UniquePaths -ExtraMovies 2047 -ImportFirst
pwsh @gallery -Count 250000 -DisjointPaths
```

A query can reuse the lowercase form of a shared directory segment. Only exact matches at complete slash boundaries qualify. The matcher keeps enough text on both sides to find terms spanning either boundary. The unreduced path still determines exact folder membership, display spelling and file identity. Unit tests compare the optimized results against whole-path Unicode lowercase matching, including Greek final sigma, dotted I and multibyte boundaries.

On Windows, a fresh import can prepare a compact index when the directory exceeds the gallery reader budget and has at least 4,096 potential photos. The optimization uses the inventory's parsed ZIP and cached local header positions. Only an index within the existing 8 MiB reuse limit stays with the read-locked source. A failed optimization leaves gallery validation on demand. Cancellation prevents the import from registering its source. Ordinary reconnects still verify the original and defer indexing until the first gallery request.

### Paired filter comparison

To isolate search work from disk and desktop timing, run `cargo test --release --locked --manifest-path src-tauri/Cargo.toml --lib compare_fresh_search_filters -- --ignored --nocapture`. The test alternates the earlier whole-path matcher (mode 0) and the new matcher (mode 1) on the same in-memory names. It checks every result position and reports 20 samples per mode and layout. Local optimized medians in milliseconds follow.

| Synthetic paths | Whole path | Shared folder text |
| --- | ---: | ---: |
| 200,000 photos with shared parents | 27.6 | 23.2 |
| 100,000 legacy names after decoding | 261.1 | 17.2 |
| 100,000 paths over 80 levels deep | 38.0 | 28.4 |

These timings exclude reading and decoding ZIP names. They measure one part of a search. The legacy case is especially sensitive to Unicode lowercase conversion near the beginning of a long path.

### Desktop measurements

Times below are in milliseconds on one Windows PC. Each index starts at gallery creation and ends when the first 24 records return. Search is the median of the five unrelated queries across all connections in that row. The deep-folder baseline used one connection. The final build used three to repeat the earlier verification failure case. The other reconnect comparisons used three per build. Each import used one.

| Archive | v0.77 first index | v0.78 first index | v0.77 fresh search | v0.78 fresh search |
| --- | ---: | ---: | ---: | ---: |
| 200,000 shared-parent photos, reconnect | 756 / 844 / 1,281 | 711 / 774 / 2,082 | 67 | 54 |
| 100,000 legacy filenames, reconnect | 763 / 682 / 731 | 594 / 566 / 571 | 329 | 56 |
| 100,000 deep paths, reconnect | 1,094 | 1,127 / 1,327 / 1,003 | 178 | 123 |
| 200,000 shared-parent photos, fresh import | 1,521 | 15 | 147 | 51 |

The fresh import through the first results took 4,476 ms on v0.77 and 13,063 ms on v0.78, including 13,046 ms in the latter import. Preparing the optional index shifts work to import. The timer does not isolate the file-open step during import. This result does not establish an end-to-end speedup. On reconnect, the shared-parent and deep fixtures still waited about 11 seconds for the read-only Windows file handle before hashing. All three legacy opens took about 1 ms each. The shared-parent results still vary under load. A preliminary v0.78 build recorded a 329 ms shared-parent median and first indexes of 1,544–3,952 ms. It is excluded from the final-build table.

A preliminary deep-folder run failed the native byte-count guard while the independent PowerShell fingerprints matched. The cause is unconfirmed. Native verification now reads from explicit offsets, requires EOF at the recorded length, rechecks file size and rewinds. A test moves a cloned handle's cursor between reads and checks the whole-file digest. No failed read is accepted as a complete ZIP.

All six final desktop fixtures passed, including both independent fingerprint checks. The mixed import with 2,049 MOVs returned its first gallery page in 16 ms after import and preserved sibling and renamed Live Photo matches. At 250,000 entries the first index took 1,072 ms, the following two took 21 and 15 ms, and median fresh search took 79 ms. The fixtures exercise generated media and recently written files. External storage and integrated graphics remain separate tests.

## Verifying and reopening shared and legacy folders

Build the isolated release example with opt-in native timings. The normal build leaves them disabled. Only elapsed times appear in the native log. Each command below generates a new synthetic archive. Repeated verification closes each previous connection, rejects its old token and verifies the entire ZIP again. Gallery visits then use the last connection.

```powershell
npm run build
cargo build --locked --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,gallery-qa --example workspace_qa
$exe = 'src-tauri/target/release/examples/workspace_qa.exe'
$gallery = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto')
pwsh @gallery -Count 100000 -DisjointPaths -PathRepeats 42 -VerifyPasses 3
pwsh @gallery -Count 200000 -UniquePaths -VerifyPasses 3
pwsh @gallery -Count 200000 -UniquePaths -ExtraMovies 2047
pwsh @gallery -Count 100000 -DisjointPaths -LegacyNames -PathRepeats 16
```

The legacy case adds a CP437-encoded Café component to every path. Its decoded names total over 32 MiB. The gallery can reconstruct a name from the raw bytes only when each byte maps consistently to the parser's exact spelling. The 128-entry character table counts toward the 8 MiB reopening budget. Conflicting replacements and wider offsets can still require full strings. If those exceed the 32 MiB path allowance, the gallery tries shared prefixes and finally keeps just the current page.

### Verification diagnostics

In a preliminary repeat of the deep-folder test, Node's final sequential stream delivered 563,065,688 bytes for a 559,002,456-byte file. The native verifier had accepted the original fingerprint three times. Independent PowerShell fingerprints before and after the test matched. The run failed and is excluded from the timings. This reproduces a read anomaly. The earlier v0.75.0 failure lacked byte counts, so its cause remains unconfirmed.

The driver now hashes explicit file ranges, requires EOF at the original length and checks the file metadata again. It compares both reads with PowerShell's original digest and size. PowerShell repeats its check even when the driver fails. Rust also rejects early EOF, extra data and size changes. No mismatch triggers an automatic retry or a relaxed comparison.

### Local Windows measurements

The optimized WebView2 test opens the first 24 entries, checks the visible canvases and repeats twice without disconnecting the source. Index time includes beginning the session in v0.77.0. The v0.76.0 first visit started timing just after beginning the session and paused before rendering. Compare repeat visits directly. All gallery times exclude ZIP verification.

| ZIP | First index | Next two indexes | Next two visits through visible photos | New search | Repeat query on another page |
| --- | ---: | ---: | ---: | ---: | ---: |
| 200,000 photos under shared parents, v0.76.0 | 1,277 ms | 1,226 / 1,023 ms | 1,466 / 1,209 ms | 45 ms | 12 ms |
| 200,000 photos under shared parents, v0.77.0 | 2,087 ms | 22 / 21 ms | 344 / 407 ms | 163 ms | 15 ms |
| 100,000 deep unrelated paths, v0.77.0 | 3,798 ms | 46 / 44 ms | 411 / 330 ms | 482 ms | 16 ms |
| 100,000 unrelated CP437 paths, v0.77.0 | 1,312 ms | 24 / 21 ms | 252 / 269 ms | 580 ms | 17 ms |
| 200,000 photos and 2,049 MOVs, v0.77.0 | 1,031 ms | 19 / 16 ms | 255 / 223 ms | 103 ms | 14 ms |

All four v0.77.0 runs passed both fingerprint checks. The mixed run also checked a same-name MOV, a renamed asset match and access to clip bytes after the last reopen. The synthetic MOVs test structure and lookup only.

The shared-parent fixture has 200,000 photos in individual folders under common ancestors. Its first visit and new search were slower than the baseline. Uncached searches now read blocks of names from the verified file. A repeated filter reuses its results. Machine load varied between runs. These are single observations on recently generated files, with no claim about cold storage or other hardware.

The three deep-folder opens spent 11,003–11,042 ms acquiring a read-only file handle, 413–1,224 ms hashing, and 452–1,470 ms parsing. The three shared-parent opens spent 11,000–11,007 ms acquiring that handle. The legacy ZIP opened in 2 ms before hashing. The measurements identify the slow call, but don't establish why Windows sometimes took longer. Keep the read lock and whole-file verification in place.

## First indexing at the ZIP entry limit

Use the optimized [gallery test host](#reopening-oversized-galleries). Run the same test scripts with each version. The fixture generator creates one temporary ZIP per run. At 250,000 photos the ZIP already reaches the entry limit, so the script refuses extra members.

```powershell
$exe = 'src-tauri/target/release/examples/workspace_qa.exe'
$gallery = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto')
pwsh @gallery -Count 100000 -DisjointPaths -PathRepeats 42
pwsh @gallery -Count 250000 -DisjointPaths
pwsh @gallery -Count 200000 -UniquePaths
pwsh @gallery -Count 200000 -DisjointPaths -ExtraMovies 2047
```

In v0.76.0 the gallery validates each photo name without constructing a Windows path for it. It plans prefix sharing against the existing ZIP directory before copying any names. When the packed names would exceed 32 MiB, it goes straight to verified offsets. The tests cover traversal and control characters, Unicode, prefix eviction, exact storage limits, oversized names and malformed headers.

The Windows offset table uses 32 bytes per ordinary photo, or 8,000,000 bytes for 250,000 photos. It stores ZIP slot and length together, uses positions relative to the central directory and keeps full 64-bit positions in a separate list when needed. Translated names and extra positions count toward the same 8 MiB reuse budget. A table above that limit works during the visit and is discarded at gallery close. The 8 MiB limit applies only to this reusable photo table. It does not cap peak process memory or the ZIP parser.

| Synthetic ZIP | First index v0.75.0 | First index v0.76.0 | First visible photos v0.75.0 | First visible photos v0.76.0 |
| --- | ---: | ---: | ---: | ---: |
| 100,000 unrelated folders, 42 two-folder repetitions | 2,218 ms | 1,630 ms | 2,727 ms | 2,216 ms |
| 250,000 unrelated folders | 1,969 ms | 1,347 ms | 2,525 ms | 1,738 ms |
| 200,000 unique folders with shared parents | 1,585 ms | 1,096 ms | 2,119 ms | 1,533 ms |
| 200,000 unrelated folders and 2,049 MOVs | 1,603 ms | 768 ms | 1,990 ms | 1,121 ms |

The first index includes returning 24 records. First visible photos adds the time for the initially visible canvases. Both exclude verification. With 250,000 photos, indexing on two later visits dropped from 1,443 and 1,910 ms to 16 and 15 ms. Sampled peak private memory of the native process in that case was 497 MiB before and 473 MiB afterward.

Each cell is one local observation with a recently generated ZIP. Computer load and filesystem cache state varied. For example, the unchanged verification step took 12,321 ms and 1,265 ms in the two 250,000-photo runs. These results do not establish cold-drive performance or a guaranteed speedup. The tests check page identity, closed sessions, unexpected filename/index combinations, searches, folder selection and the last thumbnail.

An initial v0.75.0 run on the 42-repeat fixture reported a final fingerprint mismatch. Its measurements were excluded. The cause was not established. The test now also computes an independent Windows SHA-256 fingerprint before and after running the host. Both checks passed on all eight runs included in the table. The mixed archive also verified Live Photo matching, full-size viewing data and clip access.

## Reopening oversized galleries

On Windows, the gallery can reuse verified photo offsets when ZIP directories exceed the gallery reader budget. Before v0.77.0, packed names also had to exceed 32 MiB. The source keeps the immutable table only when the reserved row, wide-offset and translated-name storage fits in 8 MiB. MOV descriptors retain their own limits of 16,384 clips and 2 MiB of names. The table belongs to the same open, read-locked file. Reconnecting always checks the original ZIP again. Closing the gallery drops the visible name list and search results. Closing the source releases its metadata after outstanding operations finish.

For a visible tile the native reader checks the requested ZIP index and exact name against the validated page. A unit test checks that this leaves the file cursor untouched. Off-page requests still check the parsed spelling or original central name. The reader checks image sizes and integrity as before.

Build the optimized synthetic host and run in a local Windows session. The host is a test example excluded from the installer. Allow space for one temporary ZIP at a time, plus the build and WebView2 profile.

```powershell
npm run build
cargo build --locked --release --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --example workspace_qa
$exe = 'src-tauri/target/release/examples/workspace_qa.exe'
$common = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-Count','100000','-StartupOnly','-TimeReopen','-VariedPhotos','-Frames','Auto')
pwsh @common -DisjointPaths -PayloadGiB 2
pwsh @common -DisjointPaths -ExtraMovies 2047
pwsh @common
pwsh @common -DisjointPaths -PayloadGiB 2 -AssetPhotos -ImportFirst
pwsh @common -DisjointPaths -ExtraMovies 2047 -DuplicateAsset
```

The fixture has 100,000 photo entries. The 2.48 GB case includes two additional 1 GiB stored binary members after the photos so verification covers the extra bytes without changing the image indices. Each visit checks the same 24 metadata records and waits for the visible canvases in the four-column test panel. The totals below add indexing and visible thumbnail time, excluding the separate verification step and test pauses. Use the same measurement scripts on each revision.

| Layout and version | Verify and open | First gallery | First reopen | Second reopen |
| --- | ---: | ---: | ---: | ---: |
| 2.48 GB unrelated folders, v0.74.0 | 1,740 ms | 906 ms | 598 ms | 598 ms |
| 2.48 GB unrelated folders, v0.75.0 | 1,621 ms | 780 ms | 180 ms | 164 ms |
| Unrelated folders and 2,049 MOVs, v0.74.0 | 353 ms | 787 ms | 699 ms | 704 ms |
| Unrelated folders and 2,049 MOVs, v0.75.0 | 362 ms | 738 ms | 163 ms | 166 ms |
| Short paths, v0.74.0 | 211 ms | 484 ms | 298 ms | 306 ms |
| Short paths, v0.75.0 | 207 ms | 466 ms | 300 ms | 303 ms |

On the 2.48 GB ZIP the two reopens spent 450 and 452 ms indexing before the change, then 10 and 11 ms afterward. The short-path control uses the existing shared ZIP reader and showed little change. Each row represents a single run on a recently generated local file. Filesystem caching, processor load and WebView2 initialization affect these timings. Repeat on a cold external drive for slow-storage coverage.

The fresh 2.48 GB import took 1,943 ms for verification, inventory and social preview. The gallery then took 770 ms, 164 ms and 179 ms on consecutive visits. The test verifies the 5,000-entry preview limit and the full fingerprint. Separate MOV checks cover same-folder names, a renamed Live Photo, ambiguous identifiers, clip access after reopening, a wrong ZIP index and distant searches.

### Mini PC follow-up

Use the optimized host above for the same 30-pass check with 14 reopenings. Confirm the reported renderer is the integrated GPU, and record the panel dimensions, actual scale, late tiles and memory samples. A software renderer is a separate comparison. Leave personal archives out of the test.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -Passes 30 -ReopenEvery 2 -Frames Auto -VariedPhotos -ExtendedScroll -CheckViewer -ReadDelayMs 30 -HighDpi -MeasureClose -RequireReady
```

The v0.75.0 RTX 3060 run at 150% scaling used an 870 × 547 panel. It recorded four fast thumbnail requests, zero late tiles across 21,352 observations, 60 animation callbacks per second and 419.9 MiB of WebView2 private memory 15 seconds after closing. Different panel dimensions change the visible tile count.

## Extended fast scrolling

Use a local Windows session with a built frontend. Build the debug host with the embedded app so it can run without a development server.

```powershell
npm run build
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol --example workspace_qa
$exe = 'src-tauri/target/debug/examples/workspace_qa.exe'
$common = @('-NoProfile','-File','scripts/verify-gallery-stress.ps1','-Executable',$exe,'-Count','100000','-ReopenEvery','2','-VariedPhotos','-ExtendedScroll','-CheckViewer','-MeasureClose')
pwsh @common -Passes 6 -Frames Auto -ReadDelayMs 30
pwsh @common -Passes 30 -Frames Auto -RequireReady
pwsh @common -Passes 6 -Frames Auto -ReadDelayMs 30 -HighDpi -RequireReady
pwsh @common -Passes 6 -Frames Software -ReadDelayMs 30 -RequireReady
```

The ZIP contains 100,000 entries. Each of the three pages visited uses 24 different generated JPEGs, ranging from 320 × 240 to 4032 × 3024. The remaining entries reuse the small fixture. The host loads the production thumbnail component, follows the [frame measurement procedure](#gallery-frame-measurements) and repeats the six-second fast segment five times without a settling pause. Each batch must travel at least 85% of the scroll range. The 45 fast round trips are on the last page. A tile counts as late each time a callback sees at least a quarter of its height without a ready canvas. One tile can count several times. `-RequireReady` fails if any such observation occurs in steady or fast scrolling.

Use the first gallery command with the same test scripts and host for both thumbnail implementations. The test bundle counts thumbnail requests and holds each real ZIP response for 30 ms before delivery during the frame test. This exercises the two-read queue under controlled delay. The production app has no delay or instrumentation. The original issue was intermittent without added delay. A separate six-pass reference run on v0.73.0 had zero late observations.

| Six passes, RTX 3060, 125% scaling, 30 ms added delay | v0.73.0 | v0.74.0 |
| --- | ---: | ---: |
| Fast thumbnail requests | 720 | 4 |
| Late / visible tile observations | 1,085 / 22,708 | 0 / 22,692 |
| Fast callbacks with an incomplete tile | 708 / 1,803 | 0 / 1,801 |
| Fast callbacks per second | 60.0 | 60.0 |
| Peak ready tiles during fast scrolling | 18 | 24 |
| WebView2 peak private memory | 745.9 MiB | 447.4 MiB |
| WebView2 private memory 15 seconds after closing | 725.2 MiB | 415.7 MiB |

The gallery looks 320 CSS pixels beyond the scrolling panel in each direction. A completed thumbnail that leaves this area gets a 400 ms grace period for reversals. All 24 tiles on the page may briefly be ready. Requests outside the margin are canceled or their late results discarded. Component cleanup clears pixels immediately, including during the grace period. The test checks distant rows after stopping, then verifies full-size image dimensions, focus return and the source fingerprint.

Three further v0.74.0 runs used `-RequireReady`. Each completed 45 fast round trips at 60 callbacks per second with four thumbnail requests during fast scrolling and no late tiles in either scroll segment.

| Graphics and scale | Passes | Added delay | Fast tile observations | WebView2 private memory 15 s after close |
| --- | ---: | ---: | ---: | ---: |
| RTX 3060, 125% | 30 | None | 22,692 | 432.0 MiB |
| RTX 3060, 150% | 6 | 30 ms | 22,704 | 434.6 MiB |
| Microsoft Basic Render Driver, 125% | 6 | 30 ms | 22,700 | 145.6 MiB |

The 30-pass case reopened the gallery 14 times before the frame test. Memory can still remain above the pre-open level. These tests cover repeated scrolling after the initial viewport loads. They do not establish cold-start latency, physical frame presentation, or performance on integrated graphics and real external drives.

## Gallery memory after close

Build the Windows debug workspace_qa example and run each case in a new PowerShell process. For a comparison, use the same measurement scripts with each version of the thumbnail component. The 100,000 entries repeat four synthetic JPEGs from 320 × 240 through 4032 × 3024. Each pass visits a 24-photo page at the beginning, end or middle. The test closes and reopens the gallery every two passes, reverses direction rapidly and samples steady and fast scrolling.

```powershell
$exe = 'src-tauri/target/debug/examples/workspace_qa.exe'
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -Passes 6 -ReopenEvery 2 -Frames Auto -MeasureClose
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -Passes 10 -ReopenEvery 2 -Frames Auto -MeasureClose -CheckViewer
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -Passes 6 -ReopenEvery 2 -Frames Software -MeasureClose -CheckViewer
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -Passes 30 -ReopenEvery 2 -Frames Auto -MeasureClose -CheckViewer
```

The matched six-pass runs used automatic graphics on one Windows PC with an RTX 3060 and a 1320 × 820 WebView. The host samples private bytes about every 200 ms. Renderer and GPU process memory are subsets of the WebView2 total. These figures exclude the native host and do not measure dedicated video memory. The verified ZIP stays connected through the final gallery sample. The test never forces garbage collection.

| Private memory in MiB | v0.72.0 | v0.73.0 |
| --- | ---: | ---: |
| WebView2 before opening | 214.2 | 218.8 |
| WebView2 sampled peak | 613.5 | 385.9 |
| WebView2 about 1 second after closing | 572.2 | 375.0 |
| WebView2 after 6 seconds | 566.2 | 373.1 |
| WebView2 after 15 seconds | 566.2 | 371.2 |
| GPU process after 15 seconds | 424.1 | 229.9 |
| Renderer after 15 seconds | 79.9 | 81.0 |

The new run stayed 152.4 MiB above its starting point after 15 seconds, down from 352.0 MiB. Both versions recorded 60 animation callbacks per second during fast scrolling with zero missing visible thumbnails. Callback timing does not establish physical display latency.

The ten-pass automatic and six-pass software runs also checked opaque square tiles, full-size landscape and portrait image widths, arrow navigation and focus return after Escape. After 15 seconds the ten-pass automatic run measured 411.7 MiB and the six-pass software run measured 158.7 MiB. Both verified cleared canvases, rejected closed sessions and an unchanged ZIP fingerprint. Memory rose across intermediate closes in both runs.

A 30-pass automatic run with 14 reopenings also verified both image dimensions and keyboard controls. WebView2 started at 219.9 MiB, peaked at 484.4 MiB after 20 passes and fell to 381.3 MiB after 26. After the final close it measured 392.5 MiB at the first sample, 273.4 MiB at 6 seconds and 271.6 MiB at 15 seconds. Steady scrolling had one 53.6 ms interval. Fast scrolling averaged 60 callbacks per second with two tiles still loading across 4,492 visible tile observations. These samples show delayed memory reclamation. Repeat with varied photos, high display scaling and integrated graphics before drawing conclusions about a steady limit.

## Archive opening and first page

Use the same synthetic Windows debug host and fixture generator on both revisions. The first three runs reconnect a saved profile. The last one reserves a fresh import, verifies the full source fingerprint, checks all inventory counts and the 5,000-row preview limit, then opens the gallery on the returned connection.

```powershell
$exe = 'src-tauri/target/debug/examples/workspace_qa.exe'
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 2047 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -AssetPhotos -ImportFirst -StartupOnly
```

| 100,000 photos | Verify and open v0.71.0 | Verify and open v0.72.0 | First page v0.71.0 | First page v0.72.0 |
| --- | ---: | ---: | ---: | ---: |
| Short paths | 9,740 ms | 358 ms | 4,973 ms | 584 ms |
| Unrelated deep folders | 7,610 ms | 753 ms | 6,572 ms | 2,520 ms |
| Unrelated deep folders and 2,049 MOVs | 9,756 ms | 758 ms | 10,858 ms | 2,649 ms |

Each timing is a single observation. Verification includes the full SHA-256 pass and opening the ZIP. The first page includes indexing and returning 24 records. These exclude fixture generation, thumbnail decoding, and display. The generator writes the ZIP immediately before each run, so the filesystem cache can influence results. These debug measurements do not predict cold-drive or optimized installer performance.

The fresh import with two MOVs took 6,001 ms for verification, inventory and social preview plus 2,642 ms for the first photo page. The mixed reconnect found the renamed Live Photo in 144 ms. Sampled peak native private memory changed from 54 to 71 MiB for short paths, 252 to 223 MiB for deep paths and 257 to 253 MiB for the mixed reconnect. Short-lived peaks can fall between samples.

The source remains read-locked on Windows. Check SHA-256 equivalence across chunk boundaries, cancellation, unsupported compression, encrypted entries, damaged headers, exact MOV case and duplicate suppression. A temporary 128 KiB filter skips impossible sibling names. Possible matches still require an exact ZIP lookup and renamed Apple assets remain eligible. Test distant reads after a second operation moves the shared file cursor. Recheck repeated gallery close and reopen, full-size viewing, video seeking and source revocation.

## Thumbnails above the reader limit

Use the Windows debug workspace example and the synthetic generator described below. BeyondBudget exceeds 40 MiB of ZIP directory metadata at 100,000 photos. UniquePaths varies every leaf folder. This exceeded the 32 MiB path budget in v0.67.0. See [unique photo folders](#unique-photo-folders) for the current comparison.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -BeyondBudget -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -BeyondBudget -Frames Auto -Passes 4 -ReopenEvery 2
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -UniquePaths -StartupOnly
```

Measure native calls for the same JPEG twice after page indexing, including IPC and excluding browser drawing. These local debug observations use simple synthetic images and can vary with machine load.

| Layout | Version | ZIP verification | First page | Thumbnail 1 | Thumbnail 2 |
| --- | --- | ---: | ---: | ---: | ---: |
| Repeated deep folders | 0.66.0 | 9.03 s | 7.09 s | 2,029 ms | 2,115 ms |
| Repeated deep folders | 0.67.0 | 8.01 s | 6.97 s | 17 ms | 6 ms |
| Unique deep folders | 0.67.0 | 8.77 s | 6.04 s | 15 ms | 6 ms |

For the v0.67.0 unique-folder baseline, check that a mismatched index fails and then request the last page. Its final thumbnail took 46 ms after the page scan. Page changes can still require another directory scan. Only the current page's verified positions are kept when the path index overflows. For current full-size and Live Photo measurements see [viewer checks](#full-size-images-and-live-photos).

With repeated folders, verify exact folder counts, a single search match, distant pages, reopening, cleanup and ZIP fingerprint. The separate default-graphics run completed 24 page jumps in 423 ms. Native private bytes peaked near 190 MiB during the run, measured 20 MiB on the last pass and 14 MiB after gallery close. WebView2 still held about 580 MiB at that point. The fast run had zero incomplete samples in 360 intervals and averaged 60 callbacks per second. The longest steady interval was 167 ms. See [frame measurement limits](#gallery-frame-measurements).

The native tests exercise stored and DEFLATE ranges, exact path and index matching, Unicode and folder lookup, size and CRC mismatch, truncation, a damaged payload, a same-stem MOV and invalid image headers. Range metadata remains inside the native gallery session.

## Unique photo folders

Use the same Windows debug host commands as above. For each of 100,000 synthetic JPEGs, `-UniquePaths` adds a distinct folder beneath one of two deep branches. The two runs below use `-StartupOnly` with the extended paging checks and identical fixture layout. Timings start after source verification and initial indexing. Each value is one observation in milliseconds.

| Operation | v0.67.0 | v0.68.0 |
| --- | ---: | ---: |
| Jump to the last 24 photos | 4,536 | 31 |
| Read the final thumbnail | 94 | 115 |
| Filter to one exact folder | 4,361 | 64 |
| Find one path across folder boundaries | 4,598 | 243 |
| Search returning 50,000 photos | 4,975 | 248 |
| Jump to the last results with case and whitespace changed | 5,189 | 29 |

The initial wait varied substantially. Source verification took 7.17 and 14.60 seconds respectively, and indexing took 4.92 and 11.58 seconds. Repeat measurements before drawing conclusions about startup or individual thumbnail latency.

The compact index reuses a recent parent prefix when the leaf folder changes. Both gallery indexes keep one filtered list of 32-bit positions per session. A narrower substring can reuse that list within the same folder. Test against a fresh scan for Unicode, exact folder boundaries, no matches, wider queries and offsets past the end.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -UniquePaths -Frames Auto -Passes 4 -ReopenEvery 2
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -DisjointPaths -StartupOnly
```

The default graphics run verified the source in 11.95 s and indexed it in 8.51 s. It completed 24 jumps in 563 ms and reopened before the third of four passes. Native private memory peaked near 209 MiB and measured 12 MiB after gallery close. WebView2 still held 574 MiB. The fast sample averaged 60 callbacks per second with no partial or missing samples in 361 intervals. Two steady intervals exceeded 50 ms, reaching 169 ms. See [frame measurement limits](#gallery-frame-measurements).

## Large Live Photo collections

Run the Windows debug gallery host against 100,000 synthetic photos. The harness adds one same-stem clip and puts a renamed MOV with the JPEG's Apple identifier after the filler clips. ExtraMovies counts only the fillers. Add DuplicateAsset to give the first filler the same identifier. TrackPadding inserts a 16 KiB track table into each stored filler.

```powershell
$exe = 'src-tauri/target/debug/examples/workspace_qa.exe'
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 2047 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 2047 -DuplicateAsset -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 9998 -TrackPadding -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -LongPaths -ExtraMovies 9998 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 16382 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable $exe -Count 100000 -DisjointPaths -ExtraMovies 16383 -StartupOnly
```

| MOV count and layout | Expected result | First tagged thumbnail | Subsequent full-size request |
| --- | --- | ---: | ---: |
| 2,049, unrelated folders | Renamed match | 149 ms | 10 ms |
| 2,049, duplicate ID | No match | 156 ms | 9 ms |
| 10,000, stored track tables | Renamed match | 210 ms | 14 ms |
| 10,000, retained directory, compressed fillers | Renamed match | 921 ms | 14 ms |
| 16,384, unrelated folders | Renamed match | 1,413 ms | 15 ms |
| 16,385, unrelated folders | Outside lookup | 1,173 ms | 12 ms |

Each row is one v0.71.0 run after indexing. The earlier v0.70.0 run missed clip 2,049 after 2,430 ms. In the 16,384-clip run, indexing took 10.89 seconds and native private memory peaked around 263 MiB. The structural clips exercise matching and file access. Real footage can reach the metadata or inflation budgets earlier. Duplicate detection covers inspected identifiers only. Native tests also exercise long names, nested metadata, malformed box boundaries and the inflation charge for skipped tracks.

## Full-size images and Live Photos

Run both builds with the updated synthetic Windows debug harness. LivePhotos adds a same-stem, mixed-case MOV beside the second JPEG. AssetPhotos also places a fictional Apple identifier in a JPEG maker note and in a renamed MOV in a different folder.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -DisjointPaths -LivePhotos -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -DisjointPaths -AssetPhotos -Frames Auto -Passes 4 -ReopenEvery 2
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -UniquePaths -AssetPhotos -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -LongPaths -AssetPhotos -StartupOnly
```

| Request after indexing, in ms | v0.69.0 | v0.70.0 |
| --- | ---: | ---: |
| Full-size JPEG without a pair | 1,642 | 44 |
| Same-stem thumbnail | 1,553 | 17 |
| Same-stem full-size image | 1,814 | 7 |
| Check stream eligibility and retrieve small MOV | 3,815 | 8 |

Each value is one WebView2 request sequence on the same 100,000-photo layout. Initial source verification took 8.14 and 8.41 seconds respectively. Indexing took 8.17 and 10.26 seconds. The structural MOV fixture exercises byte access and container validation. Measure first decoded frames and audio separately with playable footage.

In the separate graphics run, the renamed match took 26 ms for the thumbnail and 11 ms for the full-size image. Verify that only the renamed match reports an Apple identifier. The gallery completed 24 jumps in 346 ms and reopened before pass three. Fast scrolling averaged 60.1 callbacks per second with no incomplete samples. Two steady intervals exceeded 50 ms.

On v0.70.0, the medium LongPaths run fetched the MOV in 11 ms. The disjoint run with both pairs fetched it in 10 ms and found the renamed asset in 31 ms. For the v0.70.0 baseline, repeat the DisjointPaths startup check with `-ExtraMovies 2046` and `-ExtraMovies 2047`. The matching MOV comes last. At 2,048 clips the first tagged thumbnail matched in 184 ms. At 2,049 the bounded ZIP scan took 2,430 ms and returned no match for the out-of-scope clip. The next full-size request reused that miss in 14 ms. These tiny synthetic clips test lookup limits. Larger metadata and media payloads may take longer.

Check stored and compressed MOVs, duplicate identifiers, metadata fallback for incomplete clip sets, exact names and indexes, invalid containers, CRC errors, truncation and the 64 MiB playback boundary. Check that the active gallery reuses a retained ZIP reader for video access and that closing a gallery detaches that reader.

## Unrelated photo folders

Use the DisjointPaths command above with 100,000 synthetic JPEGs. Each name begins with a different top-level folder and ends with its own leaf folder. The packed path strings exceed 32 MiB. In v0.68.0 only the current page retained thumbnail ranges. Version 0.69.0 records validated central directory positions in the open session. New searches read names in 128 KiB blocks and paging reuses filtered positions. The gallery stores the ZIP reader's spelling when it differs from the raw filename. If those translated names exceed 32 MiB, the page-only fallback remains available.

| Operation after opening (ms) | v0.68.0 | v0.69.0 |
| --- | ---: | ---: |
| Last page | 10,875 | 19 |
| Last thumbnail | 167 | 61 |
| Exact folder | 11,542 | 58 |
| One matching path | 10,396 | 147 |
| 50,000 matches | 12,705 | 181 |
| Last page of the same search | 11,258 | 23 |

These are individual Windows debug runs on the same fixture layout. Source verification took 15.68 and 9.75 seconds respectively, and indexing took 12.56 and 8.03 seconds. Machine load varied between runs. The new run also narrowed the broad search to one result in 99 ms and found a different result outside the previous set in 170 ms.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -DisjointPaths -Frames Auto -Passes 4 -ReopenEvery 2
```

The graphics run completed 24 page jumps in 396 ms and reopened the gallery before pass three. Native private memory peaked near 255 MiB, measured 17 MiB during pass four and 13 MiB after close. WebView2 still held 584 MiB. Fast scrolling averaged 60 callbacks per second across 361 intervals with no incomplete samples. Two steady intervals exceeded 50 ms, reaching 133 ms. See [frame measurement limits](#gallery-frame-measurements).

Native checks compare pages with fresh scans across block boundaries, including mixed Unicode, CP437, exact folders, skipped entries, mismatched thumbnail names and a truncated directory.

## Gallery startup and long paths

Build the Windows debug workspace example with the custom protocol. Use a separate PowerShell 7 process per measurement. The startup check times source verification, the first gallery page, then two native thumbnail requests for the same JPEG. It checks source revocation and the original ZIP fingerprint. No photo is extracted.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -StartupOnly
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -StartupOnly -LongPaths
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -StartupOnly -BeyondBudget
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -LongPaths -Frames Auto -Passes 4 -ReopenEvery 2
```

LongPaths adds 16 folder levels to every photo, making the ZIP directory about 35 MiB. BeyondBudget adds 24 levels, exceeding both the 40 MiB reader cutoff and the uncompressed path budget used in v0.66.0. See the v0.67.0 comparison above for shared folder prefixes. The limits count all entries and the bytes from the central directory through the end of the file. They do not specify heap size.

Local Windows debug measurements using the same synthetic generator and software graphics mode. Source verification is separate from the page and thumbnail timings. The first two reads include validated ZIP access and IPC. They exclude drawing and browser decode.


| Paths | Version | Verify | First page | First thumbnail | Second thumbnail |
| --- | --- | ---: | ---: | ---: | ---: |
| Short | 0.65.0 | 6.23 s | 3.69 s | 2,199 ms | 6 ms |
| Short | 0.66.0 | 7.94 s | 4.50 s | 24 ms | 6 ms |
| LongPaths | 0.65.0 | 8.30 s | 12.70 s | 3,267 ms | 3,193 ms |
| LongPaths | 0.66.0 | 11.27 s | 8.92 s | 10 ms | 24 ms |
| BeyondBudget | 0.66.0 | 10.76 s | 18.24 s | 4,678 ms | 3,259 ms |

Short rows show per-column medians of three runs. The other rows are single observations. Combined page and first thumbnail time after verification ranged from 5.44 to 9.45 seconds on 0.65.0 and 3.77 to 11.66 seconds on 0.66.0. The medians were 5.89 and 4.53 seconds. Machine load varied considerably. The consistent gain was avoiding an extra directory read for the first thumbnail. Source verification still hashes the entire ZIP. In v0.66.0 each thumbnail above the reader limit could take seconds.

A separate LongPaths run exercised four passes across two openings with default graphics. Folder filtering and search took 190 ms together. Native private memory dropped from about 142 MiB during the last pass to 12.5 MiB after close. WebView2 still held about 566 MiB then. Fast scrolling averaged 60 callbacks per second with 8 of 361 samples incomplete. A steady interval reached 139 ms. Longer sessions and slower storage need further measurement.

## Gallery frame measurements

After building the debug Windows workspace example, run these commands with a local desktop session. Use 50000 for the smaller fixture. Without `-Frames`, the original software stress test still runs.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -Passes 1 -Frames Auto
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -Passes 1 -Frames Software
```

Auto leaves graphics selection to WebView2. Software passes `--disable-gpu` only to the isolated test. Inspect the reported WebGL renderer and the change in 3D engine running time for the test WebView2 process tree. Missing counters, software adapters and disabled WebGL can limit this evidence. These counters sample an interval around the scroll sequence, may include other WebView work and are independent of the frame timer.

The hidden test host needs an active WebView document. Mount the last 24 production photo cards in a four-column scrolling panel. Wait for the first viewport and sample 1.5 seconds at rest. Then run three steady round trips in six seconds and nine fast round trips in six seconds. Count a sample as incomplete when any card with at least one quarter of its height visible lacks a ready canvas. Record the number of intervals over 1.5 times the idle median and over 50 ms. Check scroll travel, preloading, final recovery and canvas disposal independently of speed.

The test measures requestAnimationFrame callback cadence. It cannot count frames physically presented, capture tearing or measure input latency. The grid uses production card code and CSS with synthetic short-path JPEGs. Timing varies with machine load, screen size and refresh rate.

Local debug run with a 950 × 640 CSS pixel panel. Auto reported the NVIDIA GeForce RTX 3060 through D3D11. Software reported the Microsoft Basic Render Driver. Both modes registered some 3D engine activity, so the engine counters alone cannot identify hardware rendering.

| Photos | Mode | Steady callbacks/s | Fast callbacks/s | Fast p95 interval | Incomplete fast samples | Peak ready cards |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 50,000 | Auto, original window margin | 59.7 | 60.0 | 18.0 ms | 39/360 | 16 |
| 100,000 | Auto, original window margin | 59.8 | 60.0 | 18.4 ms | 40/360 | 16 |
| 50,000 | Auto, panel margin | 59.6 | 60.0 | 17.2 ms | 0/360 | 20 |
| 100,000 | Auto, panel margin | 59.7 | 60.0 | 17.0 ms | 0/360 | 20 |
| 50,000 | Software, panel margin | 60.1 | 60.0 | 19.1 ms | 0/360 | 20 |
| 100,000 | Software, panel margin | 60.0 | 60.0 | 17.8 ms | 0/361 | 20 |

A 320-pixel panel margin also eliminated incomplete samples but reached 24 ready canvases. In that short test the v0.65.0 choice of a 160-pixel panel margin kept the same readiness with fewer loaded cards. See [extended fast scrolling](#extended-fast-scrolling) for the later tradeoff under delayed reads. The original window margin was clipped by the inner panel. The improvement is earlier thumbnail readiness. Callback rates were similar across all runs.

Each final Auto steady run had one interval over 50 ms (55.6 and 55.1 ms). No final fast interval exceeded 25 ms. These are individual measurements, with no timing pass threshold. The QA host loads the card component directly from source. The production app keeps automatic graphics selection.

## Mixed-resolution gallery

Run in PowerShell 7 on Windows after building the debug workspace example with the custom protocol. Each invocation creates its own temporary synthetic ZIP and WebView2 profile.

```powershell
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 50000 -Passes 3
pwsh -NoProfile -File scripts/verify-gallery-stress.ps1 -Executable src-tauri/target/debug/examples/workspace_qa.exe -Count 100000 -Passes 6
```

The fixture cycles through four simple JPEGs at 320×240, 720×1280, 1920×1080 and 4032×3024 under distinct names. Check exact folder counts, a single search match and 24 distant page jumps. Mount production photo cards in a two-column test grid with 24 items per page. Time seven scroll stops per pass, polling for four visible canvases every 50 ms. Cycle through first, last and middle pages. With multiple passes, make 40 rapid jumps and verify the last viewport fills. Check canvas cleanup, revoked gallery and source access and the original ZIP hash.

Sample host and descendant WebView2 process private bytes about every 200 ms with GPU acceleration off. Peaks are separate samples and may miss short spikes. Timings include the test bridge and polling. These are local debug observations. They do not measure frame rate, GPU memory or real camera file throughput.

| Photos | First seven stops, v0.63.0 | First seven stops, v0.64.0 | Subsequent seven stops | Native peak | WebView2 peak | Native after gallery close |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 50,000 | 44.55 s | 1.64 s | 0.69–0.73 s | 39 MiB | 166 MiB | 12 MiB |
| 100,000 | 98.36 s | 2.50 s | 0.64–0.71 s | 77 MiB | 191 MiB | 13 MiB |

The baseline used one pass. Peak and close figures describe the updated three- and six-pass runs. The two versions used the same fixture generator and grid. Other machine activity varied between runs. Initial indexing took another 1.77 and 3.80 seconds respectively, excluding source verification. At 100,000 photos a comparison build using browser bitmap resizing peaked at 297 MiB in WebView2 over six passes. Windows scaling reduced that peak, though WebView2 retained about 187 MiB shortly after closing the updated gallery.

For a separate lifecycle run use `-Count 100000 -Passes 10 -ReopenEvery 2`. Across five openings on one verified connection, native private bytes sampled after each second pass ranged from 62 to 65 MiB. WebView2 ranged from 135 to 143 MiB. Immediately after close native usage varied, then measured 13 MiB at the final delayed sample. This short run does not establish long-term memory stability.

## Local video playback

The Windows workspace test builds a fictional ZIP with an album, a PNG, a tiny generated VP8 WebM and a missing clip. Check the unavailable count, membership and exact indices. Reject an incorrect index, play the returned binary through WebView2 and confirm 32 × 24 dimensions. Close the connection and reject both discovery and playback with closed or omitted tokens.

For a local UI check, record synthetic 480 × 270 canvas frames as H.264 MP4 and VP8 WebM. Use differently named JSON and HTML albums with three images and one video each. Link the MP4 in a post and add one absent image to the HTML. In a separate test WebView2 profile, confirm album covers, mixed grids, item counts, inline reference, playback and seek to 1.3 seconds in both clips. Close one player and disconnect the other. Verify the video elements are paused with no source, old tokens fail and the ZIP hash is unchanged. These checks do not establish support for every track encoding.

## Large video streaming

The isolated Windows workspace check uses two generated WebM clips with the second frame cluster beyond a 65 MiB gap. Both are in the Colors album. One is stored directly in the ZIP and the other uses DEFLATE. Confirm the small-clip command refuses both, then play them with the actual album controls. Check for a private address without a member path, seek to 2.55 seconds, rewind to 0.06 seconds and confirm decoded data is ready each time. Close the viewer and check the original ZIP hash.

The locked Rust tests check open-ended, suffix, overlapping, malformed and out-of-range requests, member and index mismatches, the 1 MiB response bound, damaged container headers, checksum failure, stream replacement and revocation after reset. They also check range arithmetic at 4 GiB. The playback fixtures do not exercise a four-hour recording or a 4 GiB decode.

For an additional local check, insert a 96 MiB free-space box before the first fragment of a synthetic 480 × 270 H.264 MP4, updating the fragment’s random-access offset. Connect the ZIP in a fresh debug WebView2 profile. Open a stored copy in a post and a compressed copy in a message. Seek forward to 2.25 seconds and back to 0.2 seconds. Disconnect during an album open and check the source fingerprint again.

In a local run the native test process peaked at 38.2 MiB sampled every 120 ms. Its separate WebView2 processes, browser buffering and system file cache are excluded. The short padded clips test offsets and memory handling. Longer and higher-bitrate recordings may behave differently.

## Thumbnail memory

In separate, fresh debug WebView2 profiles, connect a synthetic ZIP with 72 distinct 1,920 × 1,280 JPEGs containing numbered frames. Disable GPU acceleration for the comparison. Use a 1,600 × 1,840 viewport so every photo on a 24-item page can load. Wait for actual image decode or all 24 thumbnail canvases to finish, pause 900 ms and advance twice. Disconnect and check the ZIP fingerprint. Sample the working sets of the test host’s WebView2 browser and its immediate subprocesses approximately every 180 ms. Exclude the native host.

| Local observation | Full image cards | Two concurrent 512-pixel thumbnails |
| --- | ---: | ---: |
| Highest sampled combined WebView2 working set | 911 MiB | 490 MiB |
| Time until each page was ready | 240–266 ms | 407–429 ms |
| Image dimensions on a card | 1,920 × 1,280 | 512 × 341 |

This is a local comparison, with browser processes starting around 325 MiB before gallery navigation. Working sets include caches and can count shared pages multiple times. Results vary by machine and source files. In another pass, open the viewer and confirm the original 1,920-pixel width. Disconnect and verify the old canvases are detached and zero-sized. The Windows test mounts the album browser in an isolated window, moves the cover out of view and back, opens a photo and video and verifies thumbnail cleanup.

## Indexed photo reads

Run the locked Windows native tests with fictional files. Check the entry and directory byte thresholds, uncached fallback, interleaved reads on one handle, source revocation, and repeated wrong index, unsafe path and invalid type failures.

For the local timing comparison, use two folders named `Lake` and `Lakes` with alternating filenames and 10,012 copies of an 800 × 500 synthetic PNG. In a fresh isolated debug WebView2 instance, verify the import, the last four gallery items, the exact folder count (5,006), and a single filtered match at ZIP index 10,010. Then time 24 concurrent indexed photo requests through browser image decode. Check all dimensions and verify the input SHA-256 again.

One local run took 3,048 ms for the page before directory reuse and 141 ms with reuse. Import and initial gallery indexing are outside those timings. Repeated image data, a warm filesystem and a debug build limit what this comparison can predict. Use this as a functional regression check. Timing varies by machine.

## v0.52.2 — Constrained recovery

Run [the constrained rehearsal](HISTORY_BACKUPS.md#constrained-memory-checks). Confirm the renderer reports the requested bound, the streamed file exceeds 490 MiB, the restored profile reopens after catalog loss and 90,000 source positions and IDs match. The hosted pressure step must fail safely after eight staged pages, release reserved space and recover the same fictional backup. Check the native and frontend file boundaries and older checkpoint counter reconstruction.

## v0.51.0 — Restore storage and restart recovery

Follow the [large archive checks](HISTORY_BACKUPS.md#large-archive-checks). Verify eight staged pages before interruption and zero remaining pages after startup. Stop during the final head write, restart and require an empty vault for this owner. Complete the restore, remove only the fictional catalog entries and launch another process. Require exactly one family profile, the expected saved checkpoint and all unique posts after resuming. Check the reported IndexedDB sizes alongside the backup size. Unit tests cover blocked concurrent writes, missing rows, failed cleanup, catalog corruption, renames, name collisions and deletion.

## v0.50.0 — Interrupted transfers

Run the [interruption checks](HISTORY_BACKUPS.md#interrupted-transfers). Require the native child exit code, no incomplete file and unchanged prior backup. On hosted Windows require a real full-volume write error and successful retry. Verify quota rollback, exit during strict restore publication, no partial vault after restart and one recovered catalog entry. Keep hardware power loss separate.

## v0.49.0 — Transfer feedback

Run the [large history checks](HISTORY_BACKUPS.md#large-archive-checks). Both export and restore cancel after 24 MiB and retry from the beginning. Confirm the same target works, the canceled restore leaves no rows, progress increases to the expected total, and finalization is reported. The Windows test reads free space without filling the drive. Run `node scripts/check-preview-backup-browser.mjs` for the mocked restore controls, secret reset, retry and narrow layout. Check the unavailable, low quota and low drive branches with the storage guidance unit tests.

## v0.48.0 — Streaming backup and recovery

Run the [large-archive checks](HISTORY_BACKUPS.md#large-archive-checks). At 24,000 records the backup must exceed 128 MiB. Exit the disposable restore host after staging eight pages. Confirm the profile is absent on restart and the same file restores without orphaned pages. Resume to 25,000 records and verify one oversize diagnostic. Confirm the original ZIP and backup hashes are unchanged.

For an optional [near-limit run](HISTORY_BACKUPS.md#near-limit-rehearsal), add `-NearLimit` to the in-process invocation. Expect a file over 330 MiB, 295 recovered pages, 60,000 unique posts on completion and one oversized document skipped.

## v0.47.0 — Large history and compact recovery

Run the [large-archive checks](HISTORY_BACKUPS.md#large-archive-checks) on Windows. Verify three partial resumes above the old recovery ceiling, independent version 5 restore, one oversized file skipped, and all 18,000 posts after reconnecting the original ZIP. Check both inputs remain unchanged. Review timing and sampled memory separately from correctness. Unit tests cover mixed checkpoint reads, downgrade attempts, malformed frames and budget refusal without overwriting the last good snapshot.

## v0.46.0 — Interrupted history and independent restore

Follow the [Windows recovery checks](HISTORY_BACKUPS.md#windows-recovery-checks). In addition to the three-process run, exercise missing and altered early pages, orphaned history, failure before commit, interruption after commit before progress, and retries from the same cursor. Reject damaged history before reading further from the ZIP. Verify that an independent restore can finish with just the encrypted file and passphrase, then reconnect the original export to continue.

## v0.36.1 — Saved history browsing

The `-WorkspaceLifecycle` native harness now also imports 501 fictional records into its encrypted UI profile before PIN rotation. Verify keyboard opening of Saved history, a 25-row DOM limit, within-batch navigation, the final one-record batch, direct batch selection and retained source receipts. Hold a real decryption result, lock, then release it; rows must remain absent. Another encrypted owner must see only its own empty state. Separate manually encrypted consumer fixtures exercise concealed account details, escaped markup, cleared reveal consent and a zero-record invalid-JSON diagnostic. Inspect desktop light and 600-pixel dark renders. No real vault or private fixture is permitted. See [verification and limitations](VERIFICATION_0.36.1.md).

## v0.35.0 — Workspace lock and pending operations

Run the hidden debug acceptance helper with `-WorkspaceLifecycle` in addition to the executable/Node paths below. Add `-ScreenshotDirectory <owned-output-directory>` for fictional desktop and narrow dark screenshots. This runs the nine native history checks first, then drives the actual packaged Offline UI with fictional encrypted profiles. Gate real Web Crypto derivation to cancel an unlock, start another attempt and release the old result; the old attempt must neither reveal records nor clear the newer busy state. Lock during credential derivation must preserve the saved revision. A successful PIN change must lock, reopen with its new PIN, and require another unlock after switching family members. Unit tests also force an in-flight snapshot replacement to abort, preserving its original history and another owner. Native dialogs, OS/memory isolation and full-history controls remain outside this acceptance. See [verification](VERIFICATION_0.35.0.md).

## v0.34.0 — Native source lifecycle

Run `scripts/verify-native-history.ps1` against the current debug executable built with `npx tauri build --debug --no-bundle --config scripts/native-history-qa.tauri.json`. It creates a hidden Offline window, isolated temporary WebView2 profile and fictional ZIP; it never selects an existing vault. Nine actual IPC checks verify wrong-SHA refusal, one source verification across encrypted 500+1 record commits, read-lock retention/release, cross-workspace cancellation refusal, cancellation racing verification, four-slot cleanup and unchanged ZIP bytes. Native unit tests deterministically verify hash cancellation and busy-slot retention. See [commands, results and remaining gates](VERIFICATION_0.34.0.md). UI lifecycle ownership, interactive recovery/crash handling and large-archive performance remain pending; cancellation cannot preempt one OS call or bounded JSON/HTML parse.

## v0.33.0 — Encrypted batch coordination

Use fictional data only. Verify each committed batch resumes from its authenticated cursor, including within-file continuation, diagnostics and zero-record batches. Reject stale/foreign source, owner, generation, parser, positions and identities; late responses after cancellation must not write. Simulate quota failure and retry without duplicating records. Confirm competing sessions permit only one commit at a checkpoint. Recover receipt-bearing pages through version 4 and preserve diagnostics/resume state; refuse downgrade to version 3. Upgrade a version-2 vault without changing ciphertext and confirm older writers receive VersionError. Tests and isolated Edge storage acceptance pass; actual native IPC, UI lifecycle wiring, crash/power-loss recovery and full-history browsing remain pending.

## v0.32.0 — Native batch-reader integration gates

Use fictional ZIPs only. Exercise the native command over IPC, verify owner/generation/source/revision fields and every continuation, and compare concatenated batches with expected post/message/account data. Preserve diagnostics for invalid or oversized files instead of presenting cursor exhaustion as complete compatibility. Reject wrong SHA, stale/cross-workspace cursors and unsafe later directory entries. Verify no source modifications and lock release after success/failure. Direct Windows helper tests pass; actual IPC/session cancellation and an encrypted import/recovery/browsing workflow remain pending. The import coordinator must authenticate the saved checkpoint, bind responses to the still-unlocked workspace and deduplicate retries before committing pages.

## v0.31.1 — Complete history recovery

Use fictional data only. Export a workspace with multiple encrypted history pages and a paused checkpoint. Verify version 3 is shown as preview and history, restore into an empty workspace, compare every page/checkpoint and resume without duplicating earlier pages. Repeat with a completed run and after a credential change. Reject the wrong secret/owner, modified metadata/ciphertext, downgrade, missing/reordered/duplicate pages and occupied/orphaned destinations. Force a later page-write failure and verify the snapshot, head and earlier pages all roll back. Other family workspaces must remain intact. Oversized export must refuse the whole backup without omitting pages. Verify legacy preview recovery still works. Real Edge storage and a component with mocked native reads pass; actual native dialogs, complete interactive WebView2 recovery and large-bundle memory acceptance remain pending.

## v0.30.1 — Preview backup completeness

With fictional data, export and restore a preview-only encrypted workspace. Verify that a concurrent saved-revision change refuses a stale export, and additional history (including a paused run) refuses preview-only export without changing records or creating a backup file. Another workspace's history must not block this workspace. Closing/switching the workspace while the save dialog or storage check is pending must prevent later native write dispatch; a write already dispatched may finish. Confirm the existing error alert is readable and announced, cancellation is quiet, and no success message appears after leaving the workspace. Actual native-dialog/visual acceptance remains pending; unit and isolated Edge storage acceptance do not establish it.

## v0.29.0 — HTML card text fidelity

Use fictional HTML and JSON ZIPs containing equivalent text. Confirm post and message bodies preserve words split by inline formatting, Unicode, `<br>` lines, paragraphs and multiple sibling body blocks. Nested body matches must appear once; account-data details must retain all body blocks too. Script/style/template/frame/object contents must not become card text or execute. Long multi-block bodies must share one 8,000-character limit and show a truncation marker. Re-importing through the existing replacement flow must update an older preview; cancelling replacement must keep it intact. Automated native parser coverage does not replace this interactive Windows acceptance, which is still pending.

## v0.26.0 — Rename a saved person

Rename a fictional person with multiple examples, including an older-model reference, and verify every example receives the new display name while identifiers, vectors, provenance and other people remain unchanged. Exercise case-only corrections. Reject another person's name after NFC normalization, trimming and lowercasing; never silently combine people. Cancel must leave stored labels unchanged and restore focus. Simulate a rejected encrypted write and retain both the draft and stored references. Verify renamed labels reopen through an encrypted backup without plaintext leakage and unchanged evidence. Reject invalid names, stale person keys and mixed-source lists. Keep individual-example correction available, without additional ZIP reads or inference.

## v0.25.0 — Correct one example's name

With fictional labels, change one of two saved examples to a new name: retain all vector/source/crop/model/identifier data and the untouched example. Move it to an existing name with different casing and preserve the destination spelling; the empty old name must disappear. Cancel must make no saved change and return focus. Simulate a rejected encrypted write: preserve the draft and all encrypted references. Save must survive encrypted backup/reopen and focus the destination review summary. Reject blank/control-character/overlong names, stale or wrong-person targets, cross-source lists and conflicting duplicate evidence. No ZIP read, new inference or plaintext store should be required. Scope remains one example, not whole-person renaming or full-library indexing.

## v0.24.0 — Individual example removal

With fictional names and public/synthetic photos, save two examples for one person and another person's reference. Review the source paths; only already scanned matching photo/crop previews may appear. Expanding review must not fetch an archive image or execute inference. Remove one example and verify other examples and people remain, the count updates, the encrypted backup reopens with the removal retained, and keyboard focus returns to the review summary. Simulate a rejected storage write: both the visible and encrypted reference lists must remain unchanged. Remove the final example and verify the saved person disappears and focus returns to the main panel summary. Stale or wrong-person identifiers must reject. Confirm review thumbnails disappear after remount/lock/profile change and older-model references are labelled as excluded from matching. The separate Forget-all action remains available.

## v0.23.2 — Multiple examples per person

Use only fictional labels and public/synthetic photos. Add examples from two different photos using the same name with different casing; preserve the first spelling and both vectors inside the encrypted backup. Show one saved person with two examples and retain both after reopening. Repeating the same photo/crop/model must not grow the list, and assigning that example to a different name must reject without modifying saved data. Different crops remain distinct. Compare match ambiguity between people, not between examples of one person; preserve model-revision isolation and the original similarity thresholds. Forget must remove all examples for that person while preserving other people. Verify older single-example previews still load, the existing 2 MiB reference budget still applies, and no plaintext example/crop cache appears. Current-page scanning remains the scope; full-library indexing and identification accuracy are not established.

## v0.22.2 — Opt-in local face candidates

Follow [local-face verification](LOCAL_FACES.md). Require an unlocked encrypted workspace and explicit scan consent; reject older previews without source fingerprints. Test exact source binding against same-directory/different-content ZIPs, Windows write/delete locks, corrupt model/cache rejection, bounded JPEG/PNG reads, cancellation and late results on page/profile changes. Verify name references remain encrypted, reopen correctly, survive PIN changes and round-trip in preview backups, and can be forgotten. Inspect light/dark controls at native desktop/narrow widths. Native ordinary file-picker and fresh download UI acceptance, larger archives and accuracy calibration remain pending; a public-portrait inference smoke test does not establish identification accuracy.

## v0.21.1 — Encrypted page storage

Follow [incremental history verification](INCREMENTAL_HISTORY.md). Test legacy snapshot/backup decryption and new generation-aware backups, atomic checkpoint resume, source/cursor mismatch, competing writers, cancellation, quota rollback, page relabelling, owner deletion, and PIN rotation preserving encrypted page bytes. Full-history import and full-history backup/restore are not enabled. Opening local storage upgrades its schema; older executables cannot reopen that database.

Start with the [reproducible fictional Facebook ZIP generator](SYNTHETIC_FIXTURES.md). Use synthetic archives for development and public CI. Never commit real Facebook exports, photos, private chats, passwords, PINs or .offlinevault backups.

## v0.19.0 — Import budget fairness

- JSON regression: place 1,000 fictional Messenger pages before a post and an account-data file. Both later categories must import while no more than 1,000 files are read.
- HTML regression: place twelve 4 MiB fictional message pages before a post and an account-data file. Both later categories receive a turn; the shared 48 MiB budget remains enforced.
- Unsafe paths after exhausted budgets must still reject the entire archive before reading content.
- Local compatibility checks may use explicitly authorized exports read-only, with aggregate counts only. Never use those exports as committed or CI fixtures. A restored feed does not establish full-history or multipart support.

## v0.20.0 — Coverage and limit accounting

- Empty JSON/HTML message pages must not consume conversation slots before a later readable thread.
- At the conversation cap, a new thread is skipped while another part of an existing thread still merges. The total message cap remains enforced.
- First pages from other threads are read before later numbered parts of a long thread; part 2 precedes part 10 in both formats.
- After reaching a record cap, remaining category files are skipped without parsing their bodies. Other categories can still use the remaining shared budget.
- Skip warnings distinguish category limits, 4 MiB file size, 1,000-file budget, 48 MiB text budget, and invalid JSON/encoding. Counts describe files, not a known number of omitted records.
- Local sample checks report aggregate counts only. Re-import is required to refresh an existing saved preview; this milestone does not migrate or continue old imports automatically.

## Automated and interactive gates

- [x] v0.8.0 TypeScript, frontend unit tests and production frontend bundle
- [x] v0.7.2 Rust tests and Windows executable build (verified baseline)
- [ ] v0.8.0 Rust tests and Windows executable build
- [ ] Interactive Windows UI, keyboard and screen-reader acceptance

## HTML/JSON import and profile isolation

1. Import a synthetic JSON Facebook ZIP into family member Alex. Verify posts, Messenger parts, photos, file inventory, warning notices and read-only source ZIP.
2. Import a synthetic HTML ZIP into a separate family profile Taylor. Verify HTML posts, sender names, local date formatting, and unsupported-record notices.
3. Switch owners and verify no other profile's search results, preview, search query or ZIP path appears.

**Why:** the two formats have distinct parsers, but the same profile-safe interface.

## Messenger filters and older history

1. Open a thread with at least 650 synthetic messages. The 250 newest should show first; use Show older messages and verify scrolling position remains stable.
2. Filter sender, year, attachment-only and keyword independently, then in combination. Check the matching count and empty states.
3. Pick a date range including messages at local 00:00 and 23:59, and confirm the next day's messages are excluded.
4. Reverse start and end dates: verify the error message and zero matches. Use Clear filters to reset.
5. Switch threads: all prior thread-specific filters should reset. Search another thread for text with matching participants and verify no leakage.

**Why:** common search tasks must not hide valid history, cross family boundaries or confuse date ranges.

## Photo and media safety

1. Connect the same ZIP used for import. Verify small JPEG, PNG, GIF and WebP files show on demand.
2. Choose a different ZIP inventory: the app must reject it. Lock/switch profiles: the source ZIP association must be cleared.
3. Verify SVG, HTML masquerading as PNG, images over 4 MiB, remote URLs, mislabeled HEIC and video do not get represented as supported image previews.
4. Unsupported post and Messenger attachments should still be counted and acknowledged, not silently invented.

**Why:** previews must use bounded native reads and inert, local-only media.

## Encryption, backup and deletion

1. Save an encrypted preview, lock, switch to another profile and unlock. Confirm only the correct owner sees content.
2. Export an encrypted portable backup and recover into an empty family library with the original PIN or passphrase.
3. Attempt recovery with an incorrect secret and into a profile with an existing encrypted preview. Both must fail without overwriting.
4. Rename a profile; its encrypted snapshot must remain accessible using the original owner identity.
5. Delete a profile with typed confirmation, then verify other profiles, original ZIPs and independent backups remain intact.
6. Test unavailable disks, insufficient storage, malformed ZIPs and cancelled file selections without corrupting current data.

**Why:** family loss or recovery must never silently overwrite another family member's data.

## Release blockers

This is a planned checklist, **not evidence the interactive tests have passed**. Real-world redacted Facebook format acceptance, image codec security, large archive performance, backup/storage failure, accessibility and independent security review remain incomplete. The desktop preview is not a general-availability installer.


## Your Data privacy and provenance acceptance (v0.9.0)

1. Open a synthetic export containing a login event, search query, location, advertising record and reaction. Verify categories and counts derive only from records in the ZIP.
2. Confirm search/location/security/off-platform/account values and source paths start hidden. Reveal them intentionally; switch category or change the global search and verify masking returns.
3. In Search library, find an imported sensitive data record. Its title, excerpt and source should be hidden by default, and revealed only after pressing Show private values.
4. Select a record year, including an undated record, and verify only matching entries appear. Expand source provenance for a non-concealed item and confirm the original ZIP path is shown, without opening web URLs.
5. Load over 60 synthetic data records; the list should initially show 50 and support Show more. Confirm private values never appear in logs, error notices or public tests.

**Why:** Data may include security and location details. An understandable account-data explorer must not silently expose those fields during ordinary search or screen sharing.


## v0.10.0 — Import safety smoke tests

1. With an encrypted saved profile open, select a synthetic ZIP containing only index.html and empty JSON. Confirm an informative error and verify the original encrypted snapshot revision is unchanged.
2. Select a synthetic photo-only ZIP. Confirm it is labeled **media/file inventory only**, never as decoded posts/messages.
3. Select a second valid JSON or HTML ZIP while an existing saved preview is unlocked. Confirm the review screen accurately shows both archive filenames and approximate counts, with **Keep current preview** as the safest action.
4. Confirm **Replace encrypted preview** is disabled until exactly REPLACE is typed. Cancel, lock or switch profiles; the pending ZIP must not leak into another family workspace.
5. Confirm replacement works only when explicitly requested, updates a single owner, and leaves original ZIPs unchanged. Simulate storage failure and a stale snapshot revision; previously saved contents must remain intact.
6. Check timestamps from Unix seconds, named millisecond fields, 13-digit millisecond numeric strings and explicit HTML dates. Ambiguous local strings must remain undated.

**Why:** importing another Facebook download must never silently destroy the only saved copy of prior memories.


## v0.11.0 — Photo gallery paging and full-size viewer

1. Import a synthetic ZIP with 53 supported small images. Confirm Photos & videos starts at page 1 with 24 items, page 2 has 24, page 3 has 5. Jump backward and verify the count remains correct. Confirm prior pages do not leave image components mounted.
2. Open an image with mouse and keyboard. Use Left/Right arrow keys, Previous/Next controls, and Escape. Confirm the first/last image controls are disabled at boundaries, the dialog has accessible labels, focus stays inside while open and returns sensibly when closed.
3. Search for a filename while on a later gallery page. Confirm navigation resets to the matching first page and the viewer never shows a photo outside the filtered results.
4. Inspect a corrupted-but-magic-matched JPEG and an unsupported file. The viewer must display Preview unavailable, without attempting a remote fetch or executing active markup.
5. Navigate a large synthetic photo library while observing RAM and CPU. The 24-item page limit bounds mounted components but does not guarantee overall memory usage, decoder correctness or ZIP scan speed; report regressions before release.

**Why:** A family photo archive needs efficient browsing, accessible controls and truthful failures rather than unlimited decoded media in one WebView.


## v0.12.0 — Complete archive photo paging and import races

1. Generate the fictional ZIP inventory with at least 10,125 photos using [Synthetic test archives](SYNTHETIC_FIXTURES.md). Import it into a fresh family profile, connect the original ZIP and confirm **Photos & videos** reports all eligible image paths, not merely the first 5,000.
2. Browse to an image beyond index 5,000. Verify it renders through the native ZIP index, then open the viewer, cross a page boundary with arrow keys and close. Confirm the returned page number matches the selected photo and focus is restored appropriately.
3. Search for a unique filename near the end of the ZIP and confirm the server-side query returns it. Change searches during a slow page request and switch profiles; no stale photos should display in another family profile.
4. Test an unavailable/moved ZIP, an overlong query, a mismatched native index, unsafe member names, unsupported types and a photo larger than 4 MiB. The app must show a bounded error state without extraction or changing the original ZIP.
5. Rapidly trigger the import picker twice while parsing a ZIP and verify the in-flight import guard prevents overlapping dialogs and the existing preview remains intact until replacement confirmation.
6. Record CPU/RAM and page-query latency for 10k/100k-entry ZIPs. A successful synthetic path test does not establish production-scale performance; keep that release blocker open until measured.

**Why:** families can have exports far larger than 5,000 files, but indexing must not sacrifice privacy, UI responsiveness or recoverability.


## Native fictional-export integration gate (development)

The Windows milestone job now generates fictional HTML/JSON ZIPs locally and runs the production Rust reader against them. Confirm all native fixture tests report green when the `OFFLINE_ACCEPTANCE_FIXTURES` variable is set: JSON posts/messages/data, HTML posts/messages/media, empty/malformed import cases and mixed seconds/milliseconds dates. This closes a gap between testing the fixture generator and testing the actual import adapter. It does not replace a human Windows UI walkthrough or real-format redacted export acceptance.


## v0.13.0 — Unsigned Windows test executable artifact

1. Trigger one full native Windows build with `[windows]` in a draft PR title. Confirm the executable and SHA-256 checksum are generated only after TypeScript/frontend and Rust build gates pass.
2. Download the temporary artifact following [Windows preview instructions](TEST_WINDOWS_PREVIEW.md) and verify the SHA-256 fingerprint before opening it.
3. Use a disposable Windows account or VM and import **fictional** JSON/HTML fixture ZIPs. Perform manual feed, Messenger, privacy, photo navigation, backup/recovery and profile isolation checks. Capture only synthetic screenshots.
4. Confirm a targeted `[rust]` PR run does **not** upload the executable; that mode must run the native fixture tests without packaging the application.
5. Keep v1.0 installer and code-signing tasks open until real-export format, accessibility, performance and independent security acceptance.


## v0.14.0 — Family profile catalog recovery and blocked-storage checks

1. Create a fictional family profile and save an encrypted preview. Restart and confirm the original owner ID, profile label and PIN/passphrase still unlock it.
2. Simulate blocked or quota-limited localStorage **before** creating/renaming a profile. Confirm the operation fails and the UI does not claim the profile was created or updated.
3. With an encrypted fictional backup prepared, block profile metadata writes and attempt recovery. Confirm the backup is rejected **before** an encrypted snapshot is committed; restore normal storage and retry successfully.
4. Simulate an IndexedDB transaction failure after catalog staging. Confirm the previous catalog is restored and the original `.offlinevault` file remains usable.
5. Delete a fictional profile after typing confirmation. Confirm only that owner's encrypted saved preview and catalog entry disappear, and another family member still unlocks normally.
6. Simulate a crash between localStorage and IndexedDB transactions. Document the residual non-atomic state and verify recovery using an independent encrypted backup. **This manual crash/power-loss acceptance is not covered by unit tests.**

**Why:** account labels and encrypted ciphertext live in different browser stores. Failure must not silently strand family memories or imply that a partially completed deletion succeeded.


## Native 5,125-photo ZIP regression

- [x] Synthetic code-level test: full ZIP photo listing and single-file read across the legacy 5,000-entry boundary, with verified directory-index identity (Windows CI acceptance required).
- [ ] Manual Windows acceptance: connect `large-5125-photos.zip`, search for `synthetic_005100`, open the result in the full-size viewer, and inspect the last page.
- [ ] Realistic media performance: profile memory, CPU, ZIP directory scans, and full-resolution image decode; 1×1 PNGs are not representative.


## v0.15.0 — Encrypted local semantic search acceptance

1. With fictional JSON/HTML archives, unlock two separate family profiles. Build a text index for Alex and verify a search near the **end** of a late Messenger message appears, beyond the previous first-30-record limit.
2. Search the same query in Taylor's profile and confirm no Alex excerpt, source path, status, or vectors appear. Lock Alex and verify indexing/search state is unmounted.
3. Save Alex's encrypted profile, build the index and restart Offline. Unlock with the correct PIN/passphrase, confirm cached search works. A wrong key or other owner ID must fail authentication.
4. Replace Alex's archive with an explicitly confirmed import. Confirm its old index is discarded and a new model/content fingerprint is required. Change the installed model digest and confirm index rebuilding is requested.
5. Interrupt an index build mid-batch. Confirm the progress count is retained only for the current unlocked session and does not appear for other owners. Test unusually large archives, storage quota exhaustion, and invalid recovered vector metadata.
6. Attempt AI image search with another family's ZIP. The source mismatch must refuse inference before private image bytes are sent to the local model. Confirm the original ZIP stays read-only.
7. Keep keyword search fully functional without Ollama or models. Confirm no real family data appears in GitHub, CI logs, crashes or shared screenshots.

**Scope:** these are release-blocking **manual Windows tests**. Passing synthetic unit tests or a native compile is not proof of real inference quality, complete privacy, or production-scale indexing.


## v0.15.1 — EmbeddingGemma 2 notice and binary acceptance (fictional data)

- [ ] Install or run the unsigned preview in a disposable Windows user profile. Confirm the sidebar's **Open-source model licenses** opens the **entire Apache License 2.0** and the Google DeepMind model attribution with Wi-Fi and Ethernet disconnected.
- [ ] Verify `SHA256SUMS.txt` matches the executable and the artifact includes `third_party/licenses/Apache-2.0.txt`, `THIRD_PARTY_NOTICES.md`, and `models/embeddinggemma-2.manifest.json`. The manifest must still say `not-built` and `includesModelWeights: false` for this preview.
- [ ] With no Ollama installed, verify regular keyword search, photos, Messenger and local encrypted profiles work. Optional semantic search should report that a model is unavailable, never attempt a remote data lookup or silently install model files.
- [ ] Optionally, on a test machine with local Ollama plus **`embeddinggemma-2:440m`**, test text and image embedding similarity with only synthetic content. Document retrieval quality, latency, fallback behavior and memory use. Do not treat compile success as successful real inference.
- [ ] Before calling any later build `Offline Complete`, run a disconnected **fresh installation with no Ollama** and independently verified bundled model/runtime binaries, plus model weight/hash/NOTICE/SBOM compliance checks. Release must fail closed if model assets are missing or altered.


## v0.16.0 — Read-only AI pack acceptance

1. With synthetic .offlineai data only, verify matching file hashes report integrity but **never trust or activate** the model pack.
2. Corrupt a hash, add an undeclared file, duplicate a name, include parent traversal/symlink or exceed declared size. Confirm rejection without extraction.
3. Select an unapproved pack from a USB drive with networking disabled. Confirm it cannot read any family data or modify saved archive keys.
4. Verify ordinary keyword search still works without Ollama; pack inspection does not enable inference.
5. Before publishing Offline Complete, test independently authenticated assets and real on-device inference with no Internet/Ollama installed.


## v0.17.0 — In-app WebAssembly model staging checks

- [ ] Normal development build contains no `dist/ai/embedded-bundle.json`, LiteRT weights or staged WASM. Verify users cannot accidentally enable unvetted AI by leaving old local files around.
- [ ] Attempt `OFFLINE_COMPLETE_AI=1` with unapproved model pin, wrong model name, wrong SHA and symlink path; the build must fail before distribution, without printing secrets or copying unverified weights.
- [ ] After independently approving a revision/sha, test a clean Windows 11 machine and real in-app MediaPipe text inference with the network disabled and Ollama absent. Check CPU fallback, memory, model-load errors, and encrypted family-owner isolation.
- [ ] Validate SHA/model/source pin against independently reviewed provenance, include full runtime dependency notices, and confirm a signed installer bundles model/WASM from exactly that approved release.
- [ ] Embedded photo search needs 4 MiB/25MP native checks before enabling it; the existing local Ollama image fallback is separate.


## v0.18.0 — Bounded photo AI and family isolation

1. With an independently approved model bundle on a **disconnected Windows VM**, index fictional text and search fictional JPEG/PNG photos with a phrase. Verify local-only inference, ranking, no Ollama requirement and no external network requests. A green CI compile alone does not establish success.
2. Import two different fictional family ZIPs. Image search on Family A must refuse Family B's ZIP **before any image read**; switching profiles while searching must stop additional image calls and expose no A results in B.
3. Test a ZIP containing JPEG, PNG, GIF, WebP, invalid headers, a 25MP+ PNG, a 4MiB+ JPEG and a mismatch between directory index and member name. Only safe JPEG/PNG should reach the in-app model; the others must fail closed or be explicitly skipped.
4. Search an archive containing 5,125 synthetic photos: the current embedded path is **bounded to 24 images from the first 250 candidate entries**, not the whole library. Verify progress counts, cancellation, repeated-query behavior, CPU/GPU fallback and memory use.
5. Verify the Ollama fallback still handles eight images when no approved packaged model exists, and plain keyword search works with no AI installed.

## Camera video and album compatibility

The isolated Windows workspace test opens a numbered album with an albums_v2 data array. A broken 3GP file has valid outer boxes and no playable track. Require a visible alert and a detached video source, then close it and play the WebM in the same album. Check that the missing count stays at one and the archive hash is unchanged.

For a local compatibility check use a synthetic, silent 480-pixel-wide H.264 MP4 with a standard leading ftyp box. Copy it five times and change only the four major-brand bytes at offset 8 to 3gp6 (.3gp), 3gp5 (.3gpp), qt followed by two spaces (.MOV), M4VH (.M4V) and XAVC (.MP4). Include all five in a numbered mixed album. Open each in the Windows player, require the correct video width and advancing playback time, and close before opening the next. This isolates container recognition. Actual device files, audio tracks, orientation metadata and non-H.264 codecs need separate tests.

## Windows HEIC still previews

On a machine with HEIF and HEVC encoding and decoding available, run `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib synthetic_roundtrip -- --ignored`. The test generates a 6048 × 8064 portrait, adds a free box to exceed 4 MiB and verifies the archived image produces a 384 × 512 thumbnail and a 3072 × 4096 viewer JPEG. The default suite covers format and size rejection without a codec.

In a synthetic album include both .HEIC and .heif stills. Open the portrait, return to the album and verify the source hash is unchanged. With a truncated HEIC, require a failure and check that a subsequent PNG still loads. Reject HEIC requests to the JPEG/PNG AI reader even when preview decoding succeeds.

## Camera roll checks

Pair a generated IMG_1001.HEIC and IMG_1001.MOV in one folder. Keep another still unpaired. From the album, check the badge, open the still and play the matching video. Escape must return focus to the matching video button without closing the photo. Check that a differently named clip, a different folder and ambiguous MOV extensions do not match. Confirm both originals stay accessible and the ZIP hash stays unchanged.

Compare the first thumbnail request to repeated reads with the same verified token, member and index. A different index must still fail. After closing the source, the previous request must fail even if the thumbnail was cached. Check the cache byte budget and least-recently-used eviction with the Rust suite.

## Renamed Live Photos and first thumbnail reads

Use a generated HEIC with a 6048 × 8064 grid, Apple MakerNote tag 17 and a 384 × 512 EXIF JPEG. Give a synthetic H.264 MOV in another folder the same UUID in its QuickTime content identifier and an unrelated filename. Require **Live Photo**, successful playback and focus return to **Play Live Photo** after Escape. Check the verified archive hash before and after. Keep the same-name test without identifiers as a separate **Possible Live Photo** case.

Compare against the same primary pixels without an embedded preview. Alternate the read order on fresh connections. Measure through the native thumbnail response and verify that the full viewer still displays a 3072 × 4096 preview. Check duplicate MOV identifiers, invalid item offsets, truncated metadata and mismatched aspect ratios in the Rust suite.

## Large gallery and display checks

The hosted Windows workspace suite generates 20,016 tiny PNG entries, alternating between Lake and Lakes. Check the first and last pages, one exact folder with 10,008 members, a single search match and 20 distant page offsets. Read 12 images from each end through WebView2, reject a mismatched index and confirm that a closed source cannot serve another photo. Verify the ZIP hash. Timings are observations, with no machine-specific pass threshold.

On a Windows PC with HEIF and HEVC support, generate an asymmetric gradient with one color channel increasing horizontally and another vertically. Exercise EXIF values 1–8, then a sample with both a 90-degree container rotation and EXIF 6. Check corner colors in cards and full previews. Only the quarter-turn cases exchange width and height. The combined case should turn once.

Open synthetic 10-bit PQ and HLG grayscale ramps and a gain-map HEIC. Require a visible SDR preview label in the viewer, decoded dimensions and ordered grayscale levels. This checks compatibility with a standard-range viewer. It does not measure HDR luminance.
