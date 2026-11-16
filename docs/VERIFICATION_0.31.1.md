# v0.31.1 local verification — 2026-11-16

This work belongs to Offline (`MieleMadness/offline`). It connects bounded complete-history recovery to the existing Backup/Restore actions. It does not enable full-history importing or browsing.

## Passed locally

- Fresh baseline: 120 frontend tests passed before editing. The preceding v0.30.1 Windows build and storage checks were already verified.
- `scripts/verify-local.ps1 -BuildDesktop -OfflineRust`: TypeScript, 135 frontend tests, production bundle, Windows Rust tests and unsigned Windows release executable passed.
- Fifteen new history-recovery tests cover paused/completed multi-page round-trip, resumed append, old preview format compatibility, wrong credentials, owner/header relabelling, downgrade, ciphertext corruption, missing/duplicate/reordered pages, quota rollback, orphaned destinations, competing restores, checkpoint changes during capture, cancellation, credential rotation, source mismatch and recovery budgets.
- Rust reported 57 passed and 2 ignored model-inference tests. Seven environment-gated generated-ZIP cases return early without `OFFLINE_ACCEPTANCE_FIXTURES`; those seven were inactive. Synthetic in-memory parser and native backup-file tests ran.
- `node scripts/check-preview-backup-browser.mjs`: 15 checks passed in isolated Windows Edge 157 with real IndexedDB/Web Crypto. The added checks verify complete version-3 recovery, downgrade refusal, rollback after a later page failure, checkpoint recovery/resume and refusal to replace existing data. An initial expected-error check required the harness to recognize Edge's empty-message `OperationError`; the application had correctly rejected the downgrade.
- Rendered the actual restore component at 1320×820 using the existing stylesheet and a fictional version-3 file. Native dialog/file reads were mocked. Inspected the captured screen: history identification, passphrase label, focused field and disabled submit state fit without clipping. This does not establish native dialog acceptance.
- Executable metadata identifies product `Offline`, product/file version `0.31.1`. Package, Cargo/lockfile, Tauri, displayed version and CI labels agree. `git diff --check` passed.

Unsigned Lite/development executable SHA-256:

```text
bd4d710004ad9be0fedd82cbc666e27ea395e1b241e69031a02f04e8dade341b
```

The planned v0.31.0 type check caught two possibly undefined byte-array indexes in fictional corruption fixtures. Those test mutations were corrected and the patch advanced to v0.31.1. No production type checks were relaxed.

## Exclusions and remaining work

Native save/open dialogs, actual interactive WebView2 recovery, large-bundle memory/pressure acceptance, power-loss recovery across the family-catalog boundary and independent security review remain pending. The version-3 single-file limits are documented in [history backups](HISTORY_BACKUPS.md); larger streaming/multipart recovery remains unfinished.

Python fixture/compliance checks, environment-gated generated-ZIP acceptance, new AI inference/accuracy, installer signing and new GitHub CI results were not verified in this pass. No private archive fixtures were used, no Open Photo application/source was changed or opened, and no push, workflow dispatch or publication occurred. Existing AI models, runtime selection and original archive files are unchanged.

Next development: resumable native HTML/JSON record batches and bounded page-backed views, with verified source identity, cancellation and complete recovery acceptance before full-history release claims.
