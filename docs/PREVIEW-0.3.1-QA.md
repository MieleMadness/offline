# Windows preview verification

## December 12, 2026 — accessibility update

The current local Windows GNU build passed 19 frontend tests, 17 standard Rust tests and the separate three-ZIP import test. TypeScript, the production bundle and the optimized desktop build passed. The packaging script compared all archived files against their sources.

- Executable SHA-256 `3EEB61C2341FB5986BA3277785F5C3AEF6BC2EA74CD237B42CB33311919CF88B`
- ZIP SHA-256 `520307913BC983A89DF9EAD3596E553EAF44CCCADB579D463C83E841EACEBC40`

The Edge suite passed at 900×620, 1280×800 and 1440×900 in both themes at normal and simulated 150% zoom. It exercised first-run setup, focus after navigation, the compact dialog, message paging, search and empty results with synthetic IPC. Axe reported no violations in the tested states. Native screen reader, OS text scaling and installer acceptance remain open.

## December 11, 2026 — earlier preview

The unsigned x64 preview was built locally with the Windows GNU toolchain. Its executable SHA-256 is `3A46734AB1E09FD9601D1738D986F6913137FAF00C0DA45D834860E3D3BC4E77`. The ZIP SHA-256 is `393BB3848507203AC3FD0D2F291AF6160CF059858117A57A3CE02AC332A5F85E`.

| Check | Observed result |
| --- | --- |
| TypeScript, Vitest, Vite | Production bundle built. All 18 frontend tests passed. |
| Rust | 17 tests passed. The separate generated ZIP test also passed, including source byte comparisons. |
| Large synthetic thread | 100,000 input messages produced 12,000 preview messages and a limit warning. This exercises one schema and is not a memory benchmark. |
| Edge with synthetic IPC | Timeline, Messages, Your data and Archive files passed container overflow checks at 900×620, 1280×800 and 1440×900. The 1280 run used dark mode. |
| Windows release build | Optimized build completed without duplicate manifest warnings. The packaged executable contains one Windows manifest resource. |
| Extracted ZIP | Verified every packaged file against its build input. The app reopened with the previous test profile selected and no loaded preview. A fresh mixed ZIP import showed three records, one invalid file and a duplicate warning. |

Before the final diagnostic wording change, the native test session also exercised the three-profile sequence, search for the earliest of 501 messages, Escape to reset, HTML timestamps, activity records, cancellation, and switching back to the first profile. All data was synthetic. Repeat the full sequence on the exact distribution candidate.

The [release checklist](RELEASE.md) remains open for MSVC CI, accessibility, representative exports, privacy and recovery checks, licensing, signing and installer acceptance.
