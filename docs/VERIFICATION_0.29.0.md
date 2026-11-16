# v0.29.0 local verification — 2026-11-15

This change belongs to Offline (`MieleMadness/offline`). It repairs structural text extraction for recognized Facebook HTML cards. No Open Photo source or application was used for development acceptance.

## Passed locally on Windows

- Verified the v0.28.0 baseline before editing: 110 frontend tests; Rust reported 53 passed, 2 ignored, with the optional generated-fixture cases inactive as described below.
- `scripts/verify-local.ps1 -BuildDesktop`: TypeScript validation, 110 frontend tests, production frontend bundle, Windows Rust suite and release executable build passed.
- After the final excluded-ancestor regression was added, repeated the native suite and `npx tauri build --no-bundle`: both passed. Rust reported 57 passed, 2 ignored. Seven of those reported passes are optional generated-fixture cases which return early without `OFFLINE_ACCEPTANCE_FIXTURES`; they were inactive here. The four new synthetic regressions ran, including the ZIP-level HTML/JSON comparison across posts, messages and account data.
- Native regressions cover sibling/nested bodies, inline formatting, Unicode/entities, paragraph/line breaks, excluded content and selected descendants inside excluded markup, 2,000-level nesting, an exact-length body, and clipping across multiple body blocks.
- Executable resource metadata identifies product `Offline`, product/file version `0.29.0`. Package, Cargo, Tauri, displayed app version and CI/artifact labels agree. CI remains on demand for Windows builds; no workflow was triggered.
- `git diff --check` passed. No private archive fixtures were opened, modified or committed.

Unsigned Lite/development executable SHA-256:

```text
e34cd889ef2070485e1c66204e56365d595adfac16d030265c339fe4dca960c9
```

The build stages the local CPU face runtime; it does not bundle an embedded text/image model pack. Existing opt-in face-model download and development AI backend behavior remain unchanged.

## Not verified in this pass

- Python fixture/compliance checks and the seven environment-gated generated-ZIP native acceptance cases: this machine's `python.exe` resolves to an unavailable Windows Store launcher. These are not counted as exercised native acceptance above.
- Interactive Windows HTML import/re-import, replacement cancellation and visual inspection. The existing feed, message and account-detail styles already preserve newlines, but this is code inspection rather than interactive acceptance.
- Installer generation/signing, new GitHub CI results, fresh model setup, real model inference/accuracy and air-gapped model-pack operation.

Existing saved previews do not gain previously omitted text automatically. Re-import and explicitly replace the preview to apply the parser fix. Import safety budgets remain; full-history importer/storage/backup integration and encrypted full-library face indexing are still unfinished. See [acceptance](ACCEPTANCE.md), [import formats](IMPORT_FORMATS.md) and [roadmap](ROADMAP.md).
