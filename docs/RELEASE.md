# Offline 0.4.0 Windows release checklist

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

## Packaging checks

Use the opt-in Windows workflow on a PR titled with `[windows]` or a manual dispatch. It records the Rust toolchain and executable checksum, verifies a portable ZIP and creates an unsigned NSIS installer with the current-user configuration. The installer assumes WebView2 is already available and skips downloading a runtime. The normal desktop build keeps bundling disabled. The workflow publishes no artifacts.

Only run `scripts/verify-installer.ps1` in that disposable hosted job. It builds a synthetic upgrade baseline from the pinned 0.3.1 commit, installs it, starts WebView2, upgrades in place to the candidate and checks the installed executable, registry metadata and license. Default removal should keep a synthetic file in the app data directory. This does not verify actual saved preferences, missing-runtime recovery or the interactive installer UI.

The MSIX check uses the x64 Windows SDK. Run `./scripts/package-msix.ps1` after the desktop build, or pass `-SdkBin` pointing to the SDK's versioned bin directory. It builds an unsigned package under `out/`, validates and unpacks it with MakeAppx and compares every staged file by SHA-256. The test identity is a placeholder. For 0.x rehearsals only, the first version field is raised to 1 and the fourth is 0 per [Store package rules](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements). Never submit a rehearsal identity. Use a separate test listing for any pre-1.0 flight to avoid a later version downgrade.

## Signing and free distribution

MieleMadness is the requested display publisher and copyright name. A displayed name is not a verified digital signature. Keep review packages unsigned and local. Do not ask users to trust a self-signed certificate.

The planned no-cost signing route is [Microsoft Store MSIX certification](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options). Microsoft signs the Store package after certification. A standalone EXE installer requires separate signing. [SignPath Foundation](https://signpath.org/terms) requires an OSI-approved license and the proposed no-sale license does not qualify.

1. The owner completes [Partner Center enrollment](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/partner-center-developer-account?pivots=store-installer-msix), verifies eligibility for free registration and reserves the app name.
2. Match the approved display publisher and pass the assigned package name and publisher distinguished name using `-IdentityName` and `-Publisher`. Confirm the Store agreement and custom license permit free distribution together. Document full-trust access for the local desktop ZIP reader. Review the privacy declaration, free pricing and source link before submission.
3. Test a certified Store installation and update, offline startup, file picker, app data retention and uninstall. Verify the actual signer and package identity. No signing credentials belong in a PR.

## Distribution gates

- [ ] Run the Windows verification workflow on the exact candidate revision. Keep its run URL, MSVC toolchain version, executable version and SHA-256 with the release notes.
- [x] Configure MieleMadness as publisher and copyright holder in Windows metadata.
- [ ] Confirm rights to license the original project, review the custom no-sale terms with counsel and remove the draft notice only on adoption. Review runtime and third-party attributions and provide the matching source download.
- [ ] Verify the hosted package checks, interactive installation, WebView2 availability and missing-runtime handling. Check actual preferences across upgrades and removal on clean Windows installations.
- [ ] Verify publisher and signature status, record the final installer checksum, and reconcile the release tag, changelog and support matrix. Publish only after approval.
