# Platform-aware installation — task 10

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the 2 local Apple bindings, `node-mac-permissions`, `scripts/native-bindings.cjs` and `tests/nativeBindings.test.ts`.** The Mac binding lines below record the state of 2026-10-19. `scripts/rebuild-native.cjs` now runs `electron-builder install-app-deps` and, on Windows arm64, builds Brief's own Windows native pieces.

Status on 2026-10-19: implementation and Windows install evidence are available;
the user explicitly deferred genuine Mac clean-install validation on 2026-10-19
and authorized committing task 10 and proceeding with task 9. Mac validation
remains unverified and required before merge.

## Implemented behavior

The two local Apple bindings and node-mac-permissions are optional dependencies
with Darwin OS metadata in one regenerated lockfile. Existing dependency versions
did not change. npm 11 additionally reconciled the optional Tailwind WASI
dependency closure.

The existing postinstall/native rebuild owners invoke installed JavaScript CLIs
through Node with literal arguments and shell disabled, selecting explicit
platform and architecture. Required rebuild failures now fail installation.
Explicit existing download/rebuild skip flags remain available, but neither was
used for the clean Windows install. Electron download failures retain their
existing retry advice.

Mac still requires both local packages to resolve to their verified artifacts,
source hashes to match Electron/version/architecture and every declared export
to exist. A stale build is forced through the existing electron-rebuild owner
before stamping. node-mac-permissions remains required on Mac. Missing optional
package links cannot be hidden by older source-tree binaries.

The lock-drift checker follows an optional local link's target metadata. Required
package version/disk drift still exits nonzero and advises npm ci.

## Native Windows evidence

Managed worktree: windows-tooling/brief-assistant, base
6d33719257bbd5f87dcd1b2f1ecf4fb762597034 with the recorded uncommitted task 10 diff.
Standalone Node 24.22.0 ARM64, npm 11.19.1, Electron 44.3.0 and electron-builder
26.15.3 were used.

- Built-in install tests ran before app dependencies: targeted manifest/selector
  failures, independent of Vitest. Subsequent probes cover required-native errors,
  absent Mac packages/artifacts/exports, changed sources, literal spaced Unicode
  paths and required lock drift.
- Clean npm ci --no-audit --no-fund succeeded with lifecycle scripts enabled:
  1,018 packages installed; Electron downloaded and ARM64 native rebuild completed.
  All three Darwin dependencies were absent; no Objective-C framework build ran.
- The first install failed because this already-open Codex process retained its
  old PATH and node-gyp could not discover Python. The clean retry selected the
  already installed Python 3.12.10 x64 tooling executable. A subsequent discovery
  probe using the saved user/machine PATH found that same Python without an
  override. Node, Electron and native application builds remain ARM64.
- The actual lock-drift CLI passed on the clean installation.
- Targeted Vitest: 15 passed, 1 Mac-only checkout-binary check skipped.
- Python tooling configuration tests: 4 passed.
- Fresh review found one Important missing-package-link failure. Its regression
  failed with a false success before the fix, then passed after resolution checks.
  No review minors were deferred.

Full npm run check passed both TypeScript projects, then failed Prettier on 2,228
files. Checked unchanged samples (src/main/index.ts and vitest.config.ts) have CRLF
checkout bytes and pass when normalized to LF. No mass source normalization was
performed. Changed files are formatted separately.

All 63 built-in tooling tests passed, including the 11 task 10 install tests.
The full npm test run exited 1: 8,201 passed, 373 failed, 8 pending/skipped
(8,582 total), across 104 failed files. [Every failed test is named here](windows-install-failures.md).
Failures include path/permission assumptions, shell fixtures, missing helpers and
worker timeouts; this run does not establish every root cause or a green gate.
Windows E2E is not claimed: the existing pretest:e2e launches/builds through the
unadapted Mac bundle path and later tasks own that dispatcher.

## Remaining acceptance

On an owned clean Mac worktree containing this diff, run:

```sh
npm ci
node --test tests/tooling/windows-install.test.cjs
npx vitest run tests/nativeBindings.test.ts tests/checkInstall.test.ts
```

Record the exact Mac architecture, Node/npm/Electron versions, exit codes and
required local/permissions bindings. These commands do not build or re-sign the
shared Brief-Dev.app. A genuine Mac run remains required before merge. The user explicitly deferred
that validation and authorized committing task 10 and proceeding with task 9.
Injected Mac build probes on Windows do not replace genuine Mac evidence.

Full setup, appReady/runtime/parity and tasks 9/11 onward remain incomplete.
No Brief app launch, normal-profile access, credential copy, provider operation
or shared Mac bundle modification was performed. MCP surface: no change
(installation/tooling only).
