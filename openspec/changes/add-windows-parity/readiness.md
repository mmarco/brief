# Current Windows ARM64 readiness

2026-10-22: the user approved archiving the delivered development/build foundation separately while retaining this active parity follow-up. All 54 unfinished original substeps remain open. See [delivery evidence](../../../docs/validation/windows-foundation-delivery.md).

The source ledger has fresh jCodeMunch bindings for current main integration and setup/Gmail fixture repairs. It intentionally keeps fullReadiness false. Historical commit receipts and acceptance boundaries below remain historical; fresh aggregate results belong to the delivery record.

Doctor: `pwsh -NoProfile -File scripts/windows/worktree-action.ps1 -Action Doctor`. Revalidate activated inputs with `node scripts/windows/plan-readiness.cjs`. Input readiness does not imply implementation or acceptance completion.

| Task | Current boundary |
| --- | --- |
| 9 | Native checkpoint accepted |
| 10 | Native checkpoint accepted |
| 11 | Native checkpoint accepted |
| 12 | Native checkpoint accepted |
| 13 | Blocked inputs |
| 14 | Native checkpoint accepted |
| 15 | Native checkpoint accepted |
| 16 | Native checkpoint accepted |
| 17 | Inputs verified |
| 18 | Blocked inputs |
| 19 | Native checkpoint accepted |
| 20 | Native checkpoint accepted |
| 21 | Native checkpoint accepted |
| 22 | Native checkpoint accepted |
| 23 | Native checkpoint accepted |
| 24 | Inputs verified |
| 25 | Blocked inputs |
| 26 | Blocked inputs |
| 27 | Blocked inputs |
| 28 | Blocked inputs |
| 29 | Blocked inputs |
| 30 | Blocked inputs |
| 31 | Native checkpoint accepted |
| 32 | Blocked inputs |
| 33 | Blocked inputs |
| 34 | Blocked inputs |
| 35 | Blocked inputs |
| 36 | Blocked inputs |
| 37 | Blocked inputs |
| 38 | Blocked inputs |

<details>
<summary>Historical source snapshots and checkpoints</summary>


Current checkpoint (2026-10-21 UTC): both approved private Windows ARM64 helper prereleases are published and hash-pinned. All 18 assets passed upload and fresh authenticated download verification; each helper installed from an empty owned cache and reused its verified files on a warm install. The Mac lock fields are unchanged. Final Windows/Mac gates and real source/model acceptance remain incomplete. Earlier dated checkpoints below retain their original evidence boundaries.

Base 2c9bdd12f0ea95a18bdff7942aa5ee99ea91138a plus inspected21 artifact/source, 172 bound owners. Windows checkpoints1–12,14–16,19–21 complete;13/24 partial. Task21 has130 passing assertions with the actual locked ARM64 gog executable/schema/policy. Full product/helper/media/model/package/live/archive readiness remains false and Mac native remains deferred. See [gog evidence](../../../docs/validation/windows-gog.md).

Tasks22/23 now have reproducible native builds, published private Windows prereleases and verified authenticated installation. Their source/store/app contracts remain verified. See [wacli evidence](../../../docs/validation/windows-wacli.md). Full readiness and final37 remain open.

## Verified inputs and unresolved outputs

- Node 24.22.0 ARM64/npm 11.19.1 and portable Git/compiler/index/skill tooling
  retain the task 1-7 proof. The isolated x64 Python fallback is tooling only.
- Downloaded npm source archives match both registry and lockfile SHA-512
  integrity. better-sqlite3 13.0.3 contains `prebuilds/win32-arm64.node`, requires
  Node >=22 and preserves its Node-API contract. sharp 0.35.5, resvg 2.6.2,
  Rollup 4.60.3, esbuild 0.28.2, Tailwind oxide 4.3.3 and lightningcss 1.32.0
  advertise pinned Windows ARM64 packages. Task 11 exercised the actual ARM64 Node and Electron modules: WAL/FTS/vector query, image/SVG and build operations, with exact-version and PE checks.
- sqlite-vec 0.1.9 advertises Windows x64 only. Task 11 builds the exact locked amalgamation with pinned native ARM64 MSVC and SQLite headers; repeated DLL hashes match. The Windows loader and ASAR unpack rules are integrated; upstream Mac resolution is preserved. Genuine Mac native validation remains open.
- The two local Apple bindings explicitly declare Darwin and run node-gyp.
  node-mac-permissions 2.5.0 was mandatory at the task 8 snapshot.
  Task 10 makes all three optional to npm while retaining required Mac stamps and
  exports. Electron remains 44.3.0.
- gog v0.40.0 resolves to `a3065f53c38f31ae1c7e0edfcb5923652ee08d03`.
  Its inspected Go module specifies Go 1.26.0/toolchain 1.27.1; its release
  recipe includes CGO-disabled Windows ARM64. The existing Windows zip
  SHA-256 is `13a30555b1b9ce9460035e0ceac1bbca4484f3d538d7c65673f3a7fdf96dc66a`;
  downloaded bytes match checksums.txt and its executable has PE machine 0xaa64.
  It was neither installed nor executed here. Task 21 must prove actual command
  schema/read/write framing without provider effects before lock integration.
- The connected GitHub app can read both private Brief forks. wacli's
  brief-v0.19.0.5 tag resolves to `3aeaf6ae1a55f8b58b340b6eb2f785b1333ac649`;
  slacrawl brief-v0.2.6 resolves to `c375da3b112c363926398d50ce485e506c829632`.
  Exact Go modules, build configs, Brief command owners and tests were inspected
  at those commits; Git blob IDs/canonical URLs are recorded in JSON.
  The local gh CLI is still signed out, but that does not block source inspection.
- Both forks require Go 1.27.1, which is not installed here. wacli uses
  mattn/go-sqlite3 1.14.52, CGO_ENABLED=1 and sqlite_fts5; its split config has
  Windows amd64/MinGW only, not ARM64. It also pins pnpm 12.5.1/Node >=24.
  slacrawl uses modernc.org/sqlite 1.59.0 with CGO_ENABLED=0; its Brief release
  script/workflow is Darwin-only (lipo/codesign), and its generic config lists
  Linux/Darwin only. Bind/verify Windows recipes and tool inputs before producer
  activation. Current private releases contain only the locked Darwin archive;
  their published hashes match the app locks. No helper was built/run/published.
- The media owner contains the full Mac recipe, using Darwin clang/xcrun,
  VideoToolbox and Mach-O normalization. None proves a Windows build. Task 31
  needs verified Windows compiler/dependency flags, codecs, notices and hashes.
  It produces resources independently; task 17 later consumes their manifest.

Input artifacts have observed hashes. Future integrated helpers/Windows runtime/
media/package outputs have `role: output`, null hashes and unverified status.
A producer may start from verified source/inputs; consumers require verified
outputs. The top-level missing-evidence inventory retains held consumers; `fullReadiness` is explicitly false.

## Launcher and Codex environment bindings

The inspected electron-vite 5.0.0 `getElectronPath/startElectron` directly spawns
`ELECTRON_EXEC_PATH` with the entry and parsed `ELECTRON_CLI_ARGS`.
Windows must use an actual `electron.exe` there, with a Node dispatcher outside
that slot. HMR uses `ELECTRON_RENDERER_URL`; the owned profile is an explicit
`--user-data-dir` argument. Keep the Mac LaunchServices wrapper.

Installed Codex 26.1013.4894.0's parser and UI schema agree on
`.codex/environments/environment.toml`: version/name, required `setup.script`,
optional `setup.win32.script`/`darwin.script`/`linux.script`, optional cleanup
and action entries with name/icon/command/platform. The parser module hash is
recorded in JSON. No project environment exists yet. Task 18 must save the actual
generated file, test its round trip, tracking allowlist and fresh-worktree setup;
no environment file or private state is fabricated in this checkpoint.

## Activation matrix

| Task | State | Required predecessors / external hold |
| --- | --- | --- |
| 9 | activated | Inputs verified; execution/deferred checks tracked separately |
| 10 | activated | Inputs verified; execution/deferred checks tracked separately |
| 11 | activated | Inputs verified; execution/deferred checks tracked separately |
| 12 | activated | Inputs verified; execution/deferred checks tracked separately |
| 13 | activated | Inputs verified; execution/deferred checks tracked separately |
| 14 | activated | Inputs verified; execution/deferred checks tracked separately |
| 15 | activated | Inputs verified; execution/deferred checks tracked separately |
| 16 | activated | Inputs verified; execution/deferred checks tracked separately |
| 17 | blocked | Required artifact is unverified: slacrawl-arm64; Required artifact is unverified: media-arm64; Prerequisite task is incomplete: 22; Prerequisite task is incomplete: 23; Prerequisite task is incomplete: 31; Complete and verify prerequisite tasks: 22, 23, 31 |
| 18 | blocked | Required artifact is unverified: windows-runtime; Required artifact is unverified: slacrawl-arm64; Required artifact is unverified: media-arm64; Prerequisite task is incomplete: 13; Prerequisite task is incomplete: 17; Complete and verify prerequisite tasks: 13, 17 |
| 19 | activated | Inputs verified; execution/deferred checks tracked separately |
| 20 | activated | Inputs verified; execution/deferred checks tracked separately |
| 21 | activated | Inputs verified; execution/deferred checks tracked separately |
| 22 | activated | Inputs verified; execution/deferred checks tracked separately |
| 23 | activated | Inputs verified; execution/deferred checks tracked separately |
| 24 | activated | Inputs verified; execution/deferred checks tracked separately |
| 25 | blocked | Prerequisite task is incomplete: 13; Complete and verify prerequisite tasks: 13 |
| 26 | blocked | Prerequisite task is incomplete: 25; Complete and verify prerequisite tasks: 25 |
| 27 | blocked | Prerequisite task is incomplete: 13; Complete and verify prerequisite tasks: 13 |
| 28 | blocked | Required artifact is unverified: slacrawl-arm64; Prerequisite task is incomplete: 13; Prerequisite task is incomplete: 17; Complete and verify prerequisite tasks: 13, 17 |
| 29 | blocked | Prerequisite task is incomplete: 13; Complete and verify prerequisite tasks: 13; Actual user-run ARM64 Bonsai model/server and embedding runtime compatibility are unverified. Brief must not install/start them implicitly. |
| 30 | blocked | Prerequisite task is incomplete: 13; Complete and verify prerequisite tasks: 13 |
| 31 | blocked | Existing media recipe requires Darwin clang 2100.0.123.102, SDK 26.4.1, xcrun and Mach-O normalization. Windows FFmpeg/libvpx/opus/pkgconf compiler recipe and required codec evidence are unverified; do not relabel Mac outputs. |
| 32 | blocked | Required artifact is unverified: media-arm64; Prerequisite task is incomplete: 13; Prerequisite task is incomplete: 31; Complete and verify prerequisite tasks: 13, 31 |
| 33 | blocked | Prerequisite task is incomplete: 13; Prerequisite task is incomplete: 25; Prerequisite task is incomplete: 26; Prerequisite task is incomplete: 27; Prerequisite task is incomplete: 28; Prerequisite task is incomplete: 29; Prerequisite task is incomplete: 30; Prerequisite task is incomplete: 32; Complete and verify prerequisite tasks: 13, 25, 26, 27, 28, 29, 30, 32 |
| 34 | blocked | Required artifact is unverified: slacrawl-arm64; Required artifact is unverified: media-arm64; Prerequisite task is incomplete: 17; Prerequisite task is incomplete: 32; Prerequisite task is incomplete: 33; Complete and verify prerequisite tasks: 17, 32, 33 |
| 35 | blocked | Required artifact is unverified: windows-package; Prerequisite task is incomplete: 34; Complete and verify prerequisite tasks: 34; Real eight-source, three-backend and installed-app acceptance requires separately authorized account/model participation; absent acceptance cannot pass. |
| 36 | blocked | Prerequisite task is incomplete: 33; Prerequisite task is incomplete: 35; Complete and verify prerequisite tasks: 33, 35 |
| 37 | blocked | Prerequisite task is incomplete: 18; Prerequisite task is incomplete: 34; Prerequisite task is incomplete: 35; Prerequisite task is incomplete: 36; Complete and verify prerequisite tasks: 18, 34, 35, 36; Fresh ARM64 Windows and Mac three-gate results are outstanding. This Windows machine cannot stand in for the Mac regression run. |
| 38 | blocked | Prerequisite task is incomplete: 37; Complete and verify prerequisite tasks: 37 |

## Revalidate

Run `node --test tests/tooling/windows-plan-readiness.test.cjs` and
`node scripts/windows/plan-readiness.cjs` for activated slices. Supplying an
explicit blocked slice (for example `... readiness.json 37`) must exit nonzero.
Then run OpenSpec context/status/strict validation. Complete each remaining task only when its own test-first steps and acceptance pass; task 10 is checked under the user-authorized Mac validation deferral. Product check/unit/E2E gates,
real source/model checks and Mac regression gates remain mandatory before merge.

## Historical task 8 verification and review result

The final native run passed **52 built-in Node tooling tests**, including all
**11 activation tests**, and **4 Python configuration tests**. The test runner
sets `$env:PWSH_EXE=(Get-Command pwsh).Source` for its no-Node-PATH child checks.
OpenSpec context/status/strict validation, activated-slice validation, formatting
and whitespace checks pass. Explicit validation of blocked task 22 exits 1.

A fresh gpt-6-sol/high reviewer found two Important fail-open validator gaps.
Observed failing tests now prevent omitted/empty artifact lists and malformed or
unrecorded symbol IDs. The fix also checks recorded source ranges/hashes, current
owner bytes, existing test paths and local input artifact hashes. Future runtime,
helper execution, packaged media/models, real-account and Mac acceptance remain
outside this checkpoint and required later. No review minors were deferred.

The source hashes describe this checkpoint. After authorized implementation
changes, refresh exact bindings from the live indexes and rebaseline their
evidence before activating the next slice; never edit a checksum merely to hide
an uninspected source change. Tasks9–12 are checked, with explicit Mac deferrals recorded for10–11. Tasks13–15 and17–38 remain open.


## Cross-platform source hash representation

Task18 source-owner and text-artifact pins explicitly declare hashEncoding utf8-lf: strict UTF-8, preserving a BOM, with CRLF normalized to LF. This permits identical indexed source in Windows and Mac checkouts without accepting code changes. Native binaries, source archives and helper patch/build recipes keep their exact byte checks.175 owners/264 unique indexed symbols are bound at this checkpoint. Deferred Mac validation remains a task37 gate; it does not block the accepted task31 Windows implementation checkpoint.

Task18/26/27 checkpoint: explicit index setup now awaits a busy hook through a bounded lock wait; background hooks retain queued semantics. Both actual native index waits and PowerShell entry pass; complete committed Full rerun remains pending. Mail254focused pass/2file-symlink privilege skips; binary fixture23pass,2redagainst unmodified54ec9990. Gmail native worker E2E and Outlook in-process fixture E2E pass. Outlook restart intentionally loses its process-local remote draft, requiring explicit separate recovery; Check again is read-only and one provider send remains one. Source-file keys use POSIX separators; Windows ACL/ADS/junction/tamper/lease checks run. QA TS6307 include corrected; source owners reconciled. Live Gmail/Outlook, full/final Mac and hosted releases remain pending. No PR/push/release/merge/archive.

Task 28 native checkpoint:118 focused tests,4 actual helper executions and16 messaging E2Es pass. Windows helper .exe paths fixed; Mac naming/dev guards preserved. Real provider participation, hosted artifacts and final/Mac gates remain open. Committed9fe8 Full setup and Doctor now pass in both independent worktrees with distinct index roots and physical native/resource files. Codex managed automatic setup remains unobserved. See docs/validation/windows-messaging.md and windows-worktrees-runtime.json.

Tasks29/30 native checkpoint:245 focused tests pass,2 explicit file-symlink privilege skips; actual vector DLL semantic retrieval/reopen and2 native Search/Obsidian E2Es pass. Windows Obsidian account validation, NTFS placeholder facts and native canonical picker case/short aliases fixed. Loopback refusal and user-started model policy preserved; local-runtime copy says this computer. Default Bonsai/Ollama probes are refused; actual models/cloud Ask and real cloud placeholders remain open. Mac/final gates and hosted resources remain pending. See windows-search-ask.md and windows-obsidian.md. No PR/push/release/merge/archive.


Task32 final native checkpoint: exact Windows converter runtime selection/hash fixed; owned converter jobs and native read-only working-set accounting include descendants without duplicate roots. Real64MiB budget test terminates its owned job.58 native/media/ownership tests,125 renderer tests,2 build tests and the expanded native media E2E pass (4 image formats, HEIF/TIFF pages,6 audio,8 video, sandbox PDF ranges/find/page/Delete). Windows Explorer labels preserve Mac Finder labels. Installed/live/Mac/final gates remain open. See windows-reader-media.md. Three deterministic native exit-status cases preserve0/23/127 after the job-accounting race fix. Original four media resource/conversion tests retained; runtime tamper probe separated. No PR/push/release/merge/archive.

Task33/34 native checkpoint: real reader recovery/navigation E2Es2 pass; retention61, Apple fixture/parser54, probe refusal57 and guard173 tests pass. Earlier full unit gate remains red (8695 passed/147 failed/8 pending), predating these repairs. ARM64 unpacked app and unsigned installer build; packaged/native smoke passes with System32-only PATH. Forced BCJ fixes the pinned NSIS decoder dropping ARM64 PE files.435 installed resource hashes and native headers, same-version reinstall, version registration upgrade1.85.999→1.86.0, owned-profile sentinel preservation and uninstall/registration cleanup pass. The previous-version fixture uses the current app payload. Full app/live/Mac/final gates and hosted publication remain open. See windows-packaging.md and windows-app-parity.md. No publication, PR, merge or archive.

</details>

## Windows cold first-reader acceptance

Foundation closure observed a cold lazy foreground reader taking 592–770 ms in the owned large-mail Settings probe. Warm return navigation is checked separately with the unchanged 500 ms budget. Cold first-reader latency remains unaccepted performance evidence for the full-parity follow-up; this foundation does not claim that cold path meets the budget.

## Multiworker UI diagnostics

Native Windows full UI acceptance is scheduled serially. The three-worker full-run failures for asynchronous Threads counts and Inbox virtual scrolling remain unresolved diagnostics; serial success does not establish multiworker resilience. Explicit two-profile concurrency coverage remains in the suite. Keep this limitation with the remaining parity/performance acceptance.

Final integration diagnostics: the Threads sidebar assertion also reproduced under one worker. Its test previously waited for only eight committed messages, which can precede completion of the initial acquisition. The test now awaits the exact account’s completed-import summary before checking Unfollow; original assertions/deadlines and the production refresh path remain unchanged. The final serial gate passed 193 cases with 94 explicit skips; no general multiworker resilience is claimed.

The delivered foundation is archived at openspec/changes/archive/2026-10-23-add-windows-development-foundation. Final Windows gates and unsigned installer acceptance passed; see docs/validation/windows-foundation-delivery.json. All 54 original pending task IDs remain active here and fullReadiness remains false.
