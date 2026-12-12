# Windows rehearsal for the combined preview

This is an unsigned engineering build. The application version stays at 0.36.1 until the combined baseline passes. WebView2 must already be installed. This workflow does not sign, upload binaries, submit to the Store or create a release.

## How to verify

Use a clean checkout and the Windows workflow on a pull request with [windows] in its title. The fast job checks the frontend, fixtures and production bundle. Windows runs locked native tests and the separate AI contract suite. It builds the release executable, records its SHA-256, checks every source ZIP entry against the Git file list and verifies portable file hashes. The installed release executable must match the original binary.

The disposable hosted runner installs the pinned 0.3.1 baseline, launches WebView2, upgrades to this preview, verifies bundled resources and preserves a synthetic preference through default uninstall. A separate unpack verifies the unsigned MSIX payload. A hidden debug WebView2 window exercises synthetic workspace data and cancellation. Debug UI tests and the installer launch prove different things. The upgrade marker does not establish migration of a real encrypted workspace.

## Distribution remains blocked

- The license resource is a rehearsal file. Review the proposed terms in PR #43 with the owner before replacing it. No application license is adopted here.
- The notice inventory includes normal Rust dependencies and production npm packages. The local AI contract is included in the source ZIP. Review third-party notices against the final runtime and any separately supplied models.
- guid-typescript 1.0.9 declares ISC and lists nicolas in its npm metadata. The package has no license file. The standard ISC text is labeled as a reference. Confirm attribution before distributing.
- Complete keyboard and screen-reader review, real-model checks, large-archive measurements and a protected-data upgrade rehearsal. Record the exact source revision, installer and executable hashes before signing.
