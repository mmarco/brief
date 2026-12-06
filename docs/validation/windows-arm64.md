# Windows ARM64 validation

2026-10-22 delivery boundary: [Windows development foundation](windows-foundation-delivery.md). Earlier dated checkpoints below are historical; full parity stays active in add-windows-parity. Gmail acquisition has recovered, and WhatsApp acquisition was observed. Fresh integrated gates/package results are recorded in the delivery receipt when complete.

2026-10-22 follow-up: [Gmail helper lookup and actionable error repair](windows-gmail-helper-path.md). The dev helper path is corrected; subsequent live Gmail acquisition recovered after rate limiting. This does not change the earlier parity/acceptance limits.

Current native candidate: 0a950bbab2360d0cd57fab17d093be0654ed7dde. [Development handoff and current evidence](windows-native-candidate.md) records the unsigned 1.86.1 build, installed lifecycle checks, current worktree setup and the remaining acceptance gaps.

Current checkpoint (2026-10-21 UTC): both approved private Windows ARM64 helper prereleases are published and hash-pinned. All 18 assets passed upload and fresh authenticated download verification; each helper installed from an empty owned cache and reused its verified files on a warm install. The Mac lock fields are unchanged. Final Windows/Mac gates and real source/model acceptance remain incomplete. Earlier dated checkpoints below retain their original evidence boundaries.

## Machine and index foundation — 2026-10-19

Tasks 1–7 of `add-windows-parity` are the implemented slice. This prepares tooling and index-only worktrees. Application dependencies, Windows runtime and full parity remain open in tasks 8–38.

| Tool | Verified version | Architecture |
| --- | --- | --- |
| Node / npm | 24.22.0 / 11.19.1 | ARM64 / JavaScript |
| Git for Windows | 2.56.0.windows.2 | ARM64 portable |
| Python | 3.12.10 | isolated x64 tooling fallback |
| uv | 0.13.1 | ARM64 |
| GitHub CLI | 2.102.0 | ARM64; authenticated for the two approved private helper releases |
| Visual Studio Build Tools | 17.14.42 (17.14.37806.7) | native ARM64 compiler |
| OpenSpec | 1.14.3 | standalone tooling prefix |
| repowise / jCodeMunch | 0.57.0 / 1.108.380 | isolated Python tools |
| tomlkit | 0.15.2 | isolated configuration environment |

Artifacts and SHA-256 values are pinned in `resources/windows-dev-tools.lock.json`. Portable tools and Python environments live under `%USERPROFILE%/.local/share/brief-dev`; index executables live in that root’s `bin/`. Build Tools retains its installer-owned physical location, saved in `compiler-location.json`. Saved user PATH retains unrelated entries. Reopen terminals/Codex to inherit it.

The ARM64 Python per-user MSI failed with 0x80070003 while locating its cached core MSI. The approved tooling fallback uses a checksum-verified python-build-standalone x64 artifact, isolated from the ARM64 Node/compiler/application target. Portable Git avoids the stalled per-user installer. These are recorded exceptions, not an x64 app acceptance.

## Reproduce

From PowerShell in this checkout:

```powershell
./scripts/setup-windows.ps1 -PlanOnly
./scripts/setup-windows.ps1 -Resume -IncludeIndexTools -IncludeCompiler
./scripts/windows/compiler-smoke.ps1
./scripts/setup-worktree.ps1 -Mode IndexesOnly
./scripts/doctor-windows.ps1 -Json
```

An administrator must approve Microsoft's installer when Windows requests it. A restart-required result remains blocked. Compiler readiness checks the locked Build Tools product version, C++ workload, ARM64 tools, ATL and Windows 11 SDK 10.0.26100.0 as distinct facts. The real smoke compiled, linked and ran an owned hello executable; the PE machine was **0xaa64** and output was `brief-arm64-compiler-ok`. Windows SDK linking succeeded.

For another managed worktree, run this checkout's `setup-worktree.ps1 -Root <absolute-root> -Mode IndexesOnly`. Each worktree owns its .repowise directory and Git-dir lock/log/readiness record. Hooks invoke a stable per-user refresh runtime rather than the lifetime of this implementation checkout.

`Full` deliberately exits **2** before index/profile/dependency actions. No npm install, app launch, credential copy, profile copy or helper-session copy occurs. The current required Darwin dependencies still need the platform installation work.

## Evidence

- Built-in Node tooling tests: **41 passed**; configuration tests: **4 passed**. Run with `node --test tests/tooling/*.test.cjs` and the pinned config environment's Python `-m unittest discover -s tests/tooling -p test_mcp_config.py`. The shell integration test uses installed Git Bash/PowerShell.
- Observed RED before new APIs and regression fixes, including restart state, Python fallback reporting, truncated index configuration, queued refresh and apostrophe quoting.
- Actual hash-mismatch and invalid-candidate installer checks retained the previous directory at its original path.
- A second machine bootstrap found every pinned tool already installed and launched no installer.
- Both real MCP stdio connections initialized and answered queries. Existing Codex config/comments/unrelated servers were preserved with backup and atomic replacement. Interrupted replacement retained original bytes.
- Two owned fixture worktrees at distinct commits returned `onlyFirstCommit` and `onlySecondCommit` through distinct jCodeMunch identities; repowise metadata matched each commit. Fixture paths included spaces, Unicode, ampersand and apostrophe. Reinstalled hooks retained existing content once.
- The complete Brief jCodeMunch index contains over 2,300 files, with a configured 10,000-file budget; the initial 2,000-file default was detected and corrected.
- All 15 required skills resolve from the main checkout and managed worktree. A macOS command example in systematic-debugging is reported explicitly. Downloaded bundles and agent instructions were not rewritten.
- OpenSpec `context --json` resolves this existing repository.
- Doctor separately verifies tools, compiler, live stdio handshakes, skills and fresh worktree index state. Dependencies/runtime/parity remain false and `appReady` remains false.

MCP configuration is per user. Both jCodeMunch and repowise are available in this running Codex chat, and both main and managed worktree indexes have been queried through real stdio connections.

Superpowers' shell task-start expects “Task N” headings while this OpenSpec record uses numbered headings. This slice maintained the same ledger/brief/BASE contract in PowerShell; Git Bash is now available for compatible supporting scripts.

## Gate boundary

No product `src/` code or Ask tool surface changed: **MCP surface: unchanged (developer index servers only)**. No real Brief profile was opened. Product `npm run check`, `npm test` and `npm run test:e2e` are **not run** because the required Windows dependency adaptation is outside this slice. They remain mandatory before merge; tooling tests do not replace them.

## Slice review and decisions

A fresh gpt-6-sol/high reviewer found five important issues. Regression tests first reproduced each; the fix pass now repairs bundled npm, rolls directory promotion back (with an interrupted-promotion recovery journal), checks SDK/product-version facts, compiles through Unicode/metacharacter paths with native argument arrays, and identifies stale locks by process birth rather than PID alone. Doctor also compares the live repowise indexed commit against HEAD, so a newer local marker cannot hide an older index. Shared runtime publication was regraded from minor to important because a partial copy could disrupt all worktree hooks; it is now atomic and failure-tested. All 41 Node tests and four Python tests pass after the fixes. No review minors remain deferred.

Decisions recorded during execution:

- Use reviewed access to the native managed worktree because the original sandbox roots predated it. If wrong, access must be reconfigured; no extra checkout is created.
- Maintain the plan ledger/briefs in PowerShell: Bash was initially absent, and the supplied shell helper rejects this OpenSpec plan's numbered headings. If wrong, task bookkeeping needs reconciliation; downloaded skills remain unchanged.
- Use a verified portable ARM64 Git release after its per-user installer stalled. If wrong, replace the isolated tool directory.
- Use the explicitly recorded x64 Python tooling fallback after the ARM64 MSI failure. If wrong, rebuild the isolated index-tool environment; the app remains ARM64.
- Raise jCodeMunch's file budget to 10,000 after observing a truncated index. If wrong, the cost is local index time/storage.
- Validate actual MCP protocol connections through native stdio clients while Codex loads them; both servers subsequently became available live. If wrong, the frontend connection needs repair; the tested CLI/protocol remains available.
- Interim per-task commits temporarily bypassed shared hooks until the refresh owner was committed, followed by explicit refresh. If wrong, indexes need refresh; source commits remain intact.

The managed worktree and its execution ledger are retained for the next approved slice. Integration is not attempted: product gates and tasks 8–38 remain outstanding.

## Unpackaged Windows process proof

The initial AppData installation was redirected by Windows into Codex’s MSIX package cache. Portable tools were reinstalled under the stable user-owned prefix above, and Python environments were recreated with physical, nonvirtualized home paths. Only owned obsolete PATH entries were removed. No existing app profile or credentials moved.

The diagnostic `scripts/windows/native-shell-probe.ps1` was launched through the Windows shell broker in a hidden ordinary PowerShell process. `GetCurrentPackageFullName` returned **15700** (no package identity). Saved-PATH Node/Git/index tools, real MCP/index/skill doctor stages and ARM64 compile/link/run all passed from that process, with appReady still false. The bounded result is in the machine prefix’s `native-shell-evidence.json`.

- Decision: use a user-owned prefix outside AppData virtualization. If wrong, repair the isolated tool environments; code/profile state stays separate.
- Decision: retry transient Windows directory sharing failures for at most 6.3 seconds while retaining rollback/recovery ownership. If wrong, setup returns a visible incomplete result; it never replaces a last verified directory with an unchecked candidate.

## Task 8 indexed activation checkpoint

Source snapshot: `60122b2bf65ee56f086c75b54e56e9248f50ee86`, same managed
worktree. The [activation record](../../openspec/changes/add-windows-parity/readiness.md)
and its JSON bind 104 existing owners and all 30 remaining task slices to exact
symbols, existing tests, risk checks and input/output provenance. Task 10 is the
next activated built-in-runner step. Its completion is not claimed.

The downloaded gog ARM64 zip matches its release checksum and PE target; no helper
was installed or executed. Windows wacli/slacrawl toolchain/recipe evidence, sqlite-vec ARM64
build/loader evidence, the Windows media recipe, actual model/source acceptance
and Mac gates remain open. The installed Codex environment parser was inspected;
generated-file save/run acceptance remains task 18.

Task 8 adds developer tooling/planning only. Application dependencies and Full
setup remain unavailable; appReady/runtime/parity are false. No app/profile or
provider operation ran. Product `npm run check`, `npm test` and
`npm run test:e2e` are not run and remain mandatory before merge.
MCP surface: unchanged; no application MCP handlers, descriptions or Ask prompts
were edited. The task 38 surface review remains required for the eventual port.

## Task 8 verification and review result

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
an uninspected source change. Task 9-38 completion boxes remain unchecked.

The final repowise change-risk pass requested review for validation-branch
complexity, a 71-line method and deliberate filesystem checks inside the owner
loop. These are static maintainability/performance signals, not a reproduced
functional failure. The source was reviewed and the 11 activation tests include
the actual 104-owner record plus malformed/missing/stale evidence. Keep the
fail-closed checks together at this checkpoint; extraction can be considered
when the schema grows. The inferred broad test list does not make unrun product
gates green: all tooling tests ran, and application/Mac gates remain blocked.

## Connected private-fork source correction

Anonymous GitHub 404s and a signed-out local gh CLI did not establish repository
inaccessibility. The existing connected GitHub app successfully read the exact
wacli/slacrawl source and private release metadata. The final activation record
replaces the earlier access blockers with actual Windows toolchain/recipe
requirements: Go 1.27.1 for both, an ARM64 CGO compiler/FTS5 recipe for wacli,
and a Windows ARM64 build/release recipe for slacrawl. Both current Brief releases
are Darwin-only. This correction changes evidence/planning only, and no producer
task or missing Windows output is marked complete.

## Tasks9–12 and16 implementation checkpoints

Source capabilities, platform-aware install, native ARM64 SQLite/vector/image/build bindings, native development launch and Windows owned process lifetimes have focused acceptance. Task10 Mac install and task11 Mac native validation are explicitly deferred, not passed. Task16 full unit result:8,331 passed,314 failed,8 pending; every failure is in windows-owned-processes-failures.md. The new full-run WhatsApp accepted-file crash failure passed unchanged in isolated rerun; this does not make the full gate green. Native npm dev renderer/bridge and quit passed with an owned profile. Task16 tooling71/71 and strict OpenSpec passed. Full parity, packaged/live-source/model acceptance and all final product/Mac gates remain open.


## Partial tasks13/24 native fixture and E2E launch

The same worktree now has native Node provider fixture transport and owned Windows E2E preparation/launch.74 focused tests across final selective runs and3 actual Windows profile E2E cases pass. The full unit run before the final foreign-profile guard reports8,397 passed, 259 failed,8 pending; every failure is in windows-fixture-launch-failures.md. The final guard passed7 launch tests and4 classification tests, then3 native E2E cases. Precise Windows file identity, complete source-test/UI coverage and final Mac/product gates remain open, so neither task is complete. Current source/config/ranges are indexed; local fixture indexing is explicitly enabled without AI summaries or provider egress. See windows-fixture-launch.md.


## Task14 Windows credentials, logs and lifecycle

184 focused tests and6 actual Windows profile/runtime E2E cases passed. Async safeStorage encrypted data survives restart, corrupt data is rejected, no plaintext is logged, credential files have native private DACL grants, same-profile single-instance behavior holds and last-window close settles owned processes. Bootstrap logs use Windows profile logs and redact forwarded environment values; Mac TCC/log selection remains. Full unit8,408 passed/254 failed/8 pending; inventory windows-runtime-failures.md. A PID readiness fixture race found in that run was repaired atomically;9 process tests passed afterward. Genuine Mac native14 validation is deferred under the current instruction, not passed; final full Mac37 gates remain open. See windows-runtime.md.



## Tasks17/31 Windows resource checkpoint

Native ARM64 FFmpeg/ffprobe reproduce exactly across two source builds;16 owned AV formats,409 PDF.js files and notices pass. The423-file bundle and gog/wacli/slacrawl install through verified Windows promotion with real interruption/concurrent-process checks and strict readiness. Focused59pass/1existing Mac-only skip; both TypeScript targets and changed-file ESLint pass. Hosted22/23 releases, two actual worktree acceptance and deferred Mac31/final37 validation remain open. See [media/resource evidence](windows-media.md).


## Task18 current-worktree Full setup

Full native npm ci, build, Node/Electron probes, resources, worktree indexes and skills pass. Doctor reports all development stages ready and parityComplete false. Two owned dev-action launches booted this checkout; cancellation left0of17 observed app processes each. Fresh managed-worktree automatic setup/warm/isolation acceptance remains open. Task31 Windows implementation is accepted with Mac native validation deferred to37 under the standing user instruction. See [worktree evidence](windows-worktrees.md).

Task18/26/27 checkpoint: explicit index setup now awaits a busy hook through a bounded lock wait; background hooks retain queued semantics. Both actual native index waits and PowerShell entry pass; complete committed Full rerun remains pending. Mail254focused pass/2file-symlink privilege skips; binary fixture23pass,2redagainst unmodified54ec9990. Gmail native worker E2E and Outlook in-process fixture E2E pass. Outlook restart intentionally loses its process-local remote draft, requiring explicit separate recovery; Check again is read-only and one provider send remains one. Source-file keys use POSIX separators; Windows ACL/ADS/junction/tamper/lease checks run. QA TS6307 include corrected; source owners reconciled. Live Gmail/Outlook, full/final Mac and hosted releases remain pending. No PR/push/release/merge/archive.

Task 28 native checkpoint:118 focused tests,4 actual helper executions and16 messaging E2Es pass. Windows helper .exe paths fixed; Mac naming/dev guards preserved. Real provider participation, hosted artifacts and final/Mac gates remain open. Committed9fe8 Full setup and Doctor now pass in both independent worktrees with distinct index roots and physical native/resource files. Codex managed automatic setup remains unobserved. See docs/validation/windows-messaging.md and windows-worktrees-runtime.json.

Tasks29/30 native checkpoint:245 focused tests pass,2 explicit file-symlink privilege skips; actual vector DLL semantic retrieval/reopen and2 native Search/Obsidian E2Es pass. Windows Obsidian account validation, NTFS placeholder facts and native canonical picker case/short aliases fixed. Loopback refusal and user-started model policy preserved; local-runtime copy says this computer. Default Bonsai/Ollama probes are refused; actual models/cloud Ask and real cloud placeholders remain open. Mac/final gates and hosted resources remain pending. See windows-search-ask.md and windows-obsidian.md. No PR/push/release/merge/archive.


Task32 final native checkpoint: exact Windows converter runtime selection/hash fixed; owned converter jobs and native read-only working-set accounting include descendants without duplicate roots. Real64MiB budget test terminates its owned job.58 native/media/ownership tests,125 renderer tests,2 build tests and the expanded native media E2E pass (4 image formats, HEIF/TIFF pages,6 audio,8 video, sandbox PDF ranges/find/page/Delete). Windows Explorer labels preserve Mac Finder labels. Installed/live/Mac/final gates remain open. See windows-reader-media.md. Three deterministic native exit-status cases preserve0/23/127 after the job-accounting race fix. Original four media resource/conversion tests retained; runtime tamper probe separated. No PR/push/release/merge/archive.

Task33/34 native checkpoint: real reader recovery/navigation E2Es2 pass; retention61, Apple fixture/parser54, probe refusal57 and guard173 tests pass. Earlier full unit gate remains red (8695 passed/147 failed/8 pending), predating these repairs. ARM64 unpacked app and unsigned installer build; packaged/native smoke passes with System32-only PATH. Forced BCJ fixes the pinned NSIS decoder dropping ARM64 PE files.435 installed resource hashes and native headers, same-version reinstall, version registration upgrade1.85.999→1.86.0, owned-profile sentinel preservation and uninstall/registration cleanup pass. The previous-version fixture uses the current app payload. Full app/live/Mac/final gates and hosted publication remain open. See windows-packaging.md and windows-app-parity.md. No publication, PR, merge or archive.


Task33/35 native fixture and acceptance checkpoint: generated Gmail message IDs now resolve through the shared native fixture transport.125 messages/134 real helper processes pass in the main benchmark (7519ms) and actual utility worker (16744ms,111932KiB peak RSS). Windows utility benchmark has a measured30s completion budget; Mac retains10s. All10 real crash/recovery cases and3 cancellation/control-output/128MiB disk-transfer cases pass. Fixture transcript25 and native transport5 cases pass.12 synthetic acceptance-validator cases pass; enabled read-only aggregate deliberately fails the138 not-run development/installed evidence checks. No live sign-in/send/model operation ran. Fresh full unit gate is in progress; no full-parity or archive claim. See windows-parity-acceptance.md.


Task33 further native repairs: the full diagnostic reports8789 passed/75 failed/8 pending before subsequent fixes.98 Gmail compose regressions pass after actual Windows read-handle verification; POSIX behavior stays intact.21 validation/Apple-path cases pass with Windows DACL privacy checks and directory-aware index discovery.98 physical-path cases pass in the earlier focused run; all7 path-discovery cases then pass.15 Gmail crash/process/benchmark cases pass together using owned parent cleanup (utility16304ms/111888KiB, main6977ms;125 messages/134 processes each). Git checkout regression and media-format pins pass after byte-preserving PDF attributes;3 PDF files restored only after Git-blob/pinned-hash and line-ending-only checks. Directory junction cases run on Windows; one separately isolated file-link case reports missing symlink privilege. Full candidate gates, live/model/Mac acceptance and managed automatic/warm setup remain outstanding.


Task33/35/36 checkpoint verification: npm run check exits0 (both TypeScript targets, all Prettier matches, ESLint 0 errors/54 existing warnings). Subsequent Mac-boundary test edits passed their focused run:4 Windows/pure checks pass and17 explicitly macOS-only native/POSIX integration cases are skipped, leaving Mac validation outstanding. Two Windows tests prove a valid owned QA manifest never enables Apple Mail automation. Real Windows directory junction regressions run; the separately isolated file-symlink privilege case is reported as a skip.59 architecture/composition/source/planning/evidence guard tests pass. Exact current index sources/ranges for the two affected readiness owners were re-read and source hashes reconciled; fullReadiness remains false. The risk scan reports0 introduced/worsened findings across27 analyzed files; its unsupported-language/non-code omissions were manually inspected, including the three-line PDF attribute change with a failing-then-passing fresh Git checkout regression. This is a checkpoint, not final Windows/Mac three-gate acceptance.

## Delivered Windows foundation —2026-10-23

The integrated foundation passed all three final native Windows gates (check:0 errors/54 warnings; units:9103 passed/31 skipped; E2E:193 passed/94 skipped), fresh unsigned ARM64 packaging and owned installed lifecycle acceptance. See [delivery evidence](windows-foundation-delivery.md). Historical red checkpoints above are retained as history. Full parity remains incomplete: all54 original unfinished substeps stay in add-windows-parity, including live-source/model, affected Mac and automatic managed-worktree acceptance.
