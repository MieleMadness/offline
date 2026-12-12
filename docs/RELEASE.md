# Offline 0.3.1 Windows release checklist

**Status — development preview.** Keep public distribution on hold until the gates below have evidence for the same revision. A local executable alone does not establish installer readiness.

## Reproduce the technical checks

Use Windows with WebView2, Node 22+, npm, stable Rust MSVC and Visual Studio C++ Build Tools. From a clean checkout run

```powershell
./scripts/verify-local.ps1 -InstallDependencies -BuildDesktop
./scripts/new-acceptance-fixtures.ps1 -Verify
npm run test:accessibility
Get-FileHash ./src-tauri/target/release/offline.exe -Algorithm SHA256
```

The fixture script writes fresh ZIPs under an ignored directory in `out/fixtures`. It checks the serialized native response and compares the source bytes before and after import. The desktop build command produces an executable without an installer.

The Edge test loads the local production bundle with synthetic data and blocks external requests. It checks both themes at 900×620, 1280×800 and 1440×900. The 150% cases simulate browser zoom by adjusting CSS viewport and pixel density. Verify OS text scaling, keyboard-only operation and screen reader announcements separately in the native app.

After a successful build, run `./scripts/package-preview.ps1` to produce a local x64 preview in `out/`. The script verifies version and architecture, packages the WebView2 loader when present, compares the archived files with the originals, and writes a SHA-256 sidecar. Extract the entire ZIP before launching `offline.exe`. The WebView2 runtime must be installed. This unsigned preview is for local evaluation.

For MinGW builds, check the linker output for resource warnings. The app supplies a single Windows manifest with Common Controls v6, normal user execution and long-path support. On x64 GCC drivers that inject a default manifest, the build uses an application-specific linker specification. It leaves the compiler installation unchanged.

## Desktop acceptance

Create three profiles named as below. Import the matching ZIP for each, then switch between them. All three threads have the title **Book club**. Verify that searching each section finds only the active profile’s keyword.

| Profile | ZIP | Expected result |
| --- | --- | --- |
| Alex | JSON | Apricot post, search activity and 501 messages. Search for “Apricot edition 0” and clear the query to return to the newest page. |
| Bailey | HTML | Blueberry post dated January 1, 2023 UTC, an archived message and search activity. |
| Casey | Mixed | Cherry post, message and search activity. One invalid file skipped and a warning about possible duplicates. |

- [ ] Check the native picker, cancel and retry, replacement import, rename, removal confirmation and restart. Only profile preferences should survive restart.
- [ ] Check 900×620, 1280×800 and 1440×900 at normal and enlarged text sizes in both themes. Verify focus order, Ctrl+K, Escape, paging and screen reader labels.
- [ ] Compare counts and dates with representative redacted exports. Record unsupported layouts and verify [documented limits](IMPORT_FORMATS.md). Keep personal exports out of CI.
- [ ] Complete the privacy review, offline behavior checks, large-archive measurements and recovery tests. Confirm that failed imports preserve the prior preview.

## Distribution gates

- [ ] Run the Windows verification workflow on the exact candidate revision. Keep its run URL, MSVC toolchain version, executable version and SHA-256 with the release notes.
- [ ] Decide the application license, publisher identity, copyright notices and signing policy. Review third-party attributions.
- [ ] Enable and verify installer packaging only after desktop acceptance. Test installation on a clean machine, WebView2 availability, upgrade, uninstall and handling of local profile preferences.
- [ ] Verify publisher and signature status, record the final installer checksum, and reconcile the release tag, changelog and support matrix. Publish only after approval.
