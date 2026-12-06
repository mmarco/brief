# Design

## Context

The approved full Windows ARM64 port was split at the user's 2026-10-22 choice: archive the delivered development/build foundation and retain unfinished full parity here. The foundation design and dated validation describe the implemented tooling/native/runtime/file/helper/media/package seams; this active record does not undo them or certify unperformed acceptance.

## Goals / Non-Goals

**Goals:** close every remaining acceptance clause in tasks.md against current code, exact resources and appropriately authorized source/model/Mac environments.

**Non-Goals:** claiming a Windows fixture proves real provider writes, accepting x64 app results as ARM64, migrating/resetting the real signed-in profile, installing models incidentally, public signing/distribution, or implementing the separate WhatsApp progress proposal.

## Decisions

Retain original task IDs and readiness paths so producer/consumer bindings and historical evidence remain usable. The completed 98 substeps now refer to the foundation; the 54 unfinished checkboxes remain open. Readiness activation is separate from completed acceptance. Refresh indexed symbols/hashes before implementation and never turn unavailable evidence into a pass.

Full parity includes current main behavior, including its WS-03 Gmail/Outlook exact-message stars and consent boundaries. Use owned isolated profiles for main migrations 082–084; do not launch a previous build against a newer schema. Existing source ownership, uncertain-write recovery and provider consent remain unchanged.

Automatic Codex environment configuration requires actual frontend setup of a fresh managed worktree. Existing explicit setup success is useful evidence but does not fulfill that observation. Cold process-host compilation also precedes its native Job owner; abrupt interruption may leave a compiler/staging directory, while unique staging and verified parent promotion protect installed bytes. Keep that narrow follow-up visible.

Mac clean-install/native checks and real source/model endpoints were deferred by the user, so keep them outstanding. Existing live Gmail and WhatsApp acquisition observations are bounded evidence, not full source acceptance. Never send messages or change scopes without the required authorization.

## Risks / Trade-offs

Earlier package or gate receipts can become stale after source/main integration. Bind new receipts to exact inputs and rerun the required gates at closure. Preserve real-profile and Mac bundle safety throughout.

## Migration Plan

No rollback/reset of real profiles is allowed. Follow the current app's stamped forward-only migration guards using isolated test profiles. Close this change only after its remaining requirements, source/model/media acceptance, Mac evidence and final three gates pass.

## Approved full-port design retained for follow-up

The original approved design follows as historical decision context. Its architecture, ownership and uncompleted acceptance remain applicable. Its delivery/status wording is superseded by the 2026-10-22 boundary above: only the foundation is being archived; this full-parity change remains open. Current source/main and profile rules take precedence over historical source snapshots.

# Windows parity and worktree environment

Date: 2026-10-19

Status: design and implementation plan approved by the user on 2026-10-19; native Windows implementation and validation in progress

Target: Windows 11 ARM64 first; existing macOS behavior preserved

## 1. Intent and definition of success

The user wants this machine ready to develop Brief in isolated worktrees, with
the dependencies, skills and local code-intelligence tools the repository
requires, and a concrete route to running Brief on Windows. They explicitly
selected **full parity except Apple-only sources**, rather than a reduced
Windows source set.

There are two separately verifiable outcomes:

1. **Development readiness:** a new worktree can install its locked dependencies,
   resolve skills, use both indexes against its own code, build and run applicable
   checks without manual repairs or touching a real profile.
2. **Windows parity:** a native ARM64 development build and packaged application
   provide all currently implemented non-Apple behavior, including helper-backed
   sources, media, vector retrieval, local/cloud Ask and explicit sending.

Installing tools does not prove that the app runs. Opening the app does not prove
parity. Each outcome has its own acceptance evidence in section 12.

### Source scope

| Source | Required Windows behavior |
| --- | --- |
| Gmail | Multi-account sign-in/scopes, acquisition, MIME and files, lifecycle, formatted compose, provider drafts and explicit Send through the existing gog boundary |
| Google Calendar | Existing bounded acquisition, all-day/timezone rules, Today and lifecycle |
| Google Contacts | Cards, native Groups/memberships, Contact projection and attention facts |
| Google Drive | Metadata acquisition, online Search and on-demand previews; no new persistent file-body store |
| Outlook Mail | MSAL sign-in, account/tenant identity, Graph acquisition, separate compose consent, formatted drafts and explicit Send |
| Slack | Sign-in/session handling, selection/catalogs, acquisition, files, Chat/Threads, explicit supported text/mention sends, recovery, own-session sign-out and helper erasure |
| WhatsApp | Linking, acquisition/files, Chat, supported text/file/quote/mention sends and approved recipient/group flows, recovery, unlink and helper erasure |
| Obsidian | Read-only vaults, stable note identity, exclusions, links, native media-in-place and opening/revealing records |

Excluded acquisition/native actions: Apple Mail, Apple Notes, Apple Calendar,
Apple Contacts and iMessage. Apple-hosted email read through an existing supported
provider is not a new source. No iCloud adapter, Phone Link integration, Mac relay
or replacement Windows address-book connector is introduced.

Parity means the current app's implemented capabilities and documented limits.
It does not add Slack uploads/new conversations, WhatsApp reactions, full Drive
document ingestion, retired Briefs, or other deferred work. Existing unavailable
placeholder exceptions retain their current semantics.

## 2. Evidence and limits of this design

Observed on this machine and checkout:

- Windows reports ARM64; Codex's bundled Node reports `win32/arm64` and Node
  24.19.0. Its bundled Python is 3.12.14. These app-managed runtimes can support
  inspection but are not a durable machine development installation.
- The checkout was clean on `main` at `534e8416` when this work began, with one
  worktree and no installed project `node_modules`.
- npm, a usable normal Python command, uv, OpenSpec, repowise, jCodeMunch, GitHub
  CLI and the C++ build commands were not available on the agent's PATH. This is
  a PATH/tooling observation, not proof that no installer exists elsewhere.
- Superpowers 6.4.2 is available through the installed Codex plugin. The tracked
  `.agents/skills/` already contains the OpenSpec skills and their target marker.
  Both code-index servers are absent from this session's tool inventory and the
  inspected Codex MCP configuration.
- `package.json` requires two local Apple native packages whose manifests declare
  `os: [darwin]`; these cannot remain required dependencies of a Windows install.
- Electron is pinned to 44.3.0. `dev` uses POSIX environment assignment, predev
  builds a macOS bundle, and the documented launcher uses `/usr/bin/open`.
- The gog, imsg, wacli, slacrawl and reader-media locks target Darwin. The media
  lock includes Darwin-specific FFmpeg build flags. Production packaging has Mac
  configuration and no current release command or signing pipeline.
- `.gitignore` ignores `.codex/`. Git hooks currently have no installed index
  refresh integration in this clone.

The current architecture, source contracts and limits were read from CLAUDE.md,
docs/WORKTREES.md, docs/BUILD.md, docs/agent-tooling.md, docs/ARCHITECTURE.md,
docs/CONNECTORS.md, docs/VOCABULARY.md, source documentation, TODOS.md, existing
specs and package/helper metadata. Application code was not read around the
required indexes. Consequently file references below are documented ownership
touchpoints, not claims that every implementation branch has been inspected.

The OpenSpec CLI is not installed. This is a planning record in the existing
OpenSpec root, not a CLI-validated, implementation-ready change. The first,
tooling-only plan can use the observed machine configuration, manifests and
documentation. Execute that plan only after its required approval; then restore
the indexes, resolve this checkout and inspect exact symbols/tests before writing
product-code implementation tasks. Validate the resulting artifacts with OpenSpec.
Do not use this limitation to bypass source-reading or pre-edit risk rules.

## 3. Approaches and chosen architecture

**D1: Native Windows ARM64 is the primary environment.** Use PowerShell and a
Windows Node/npm installation, with Git for Windows supplying Git and its hook
shell. Build, launch and package Electron for Windows. This exercises the actual
filesystem, process, native-module and credential behavior that must ship.

An entirely separate x64 tool environment under Windows emulation is the fallback
for a demonstrated unavailable developer tool or native component. Record why it
is needed and test whole-process architecture consistency. An x64 application
cannot load ARM64 native addons, and the converse is also invalid. Native ARM64
Electron acceptance remains mandatory; an x64-only port is an explicitly blocked
milestone, never a quiet reduction of scope.

WSL can be useful for an individually documented build tool, but it is not the
primary app runtime, worktree root or source of a shared `node_modules`. It does
not provide macOS frameworks or prove Windows integration.

**D2: Keep the current app architecture.** Main retains authorization, credentials,
file verification and bounded mutations. Backfill owns acquisition, deletion and
helper work; retrieval owns indexing/vectors; the two reader processes retain
their lane isolation; the media worker owns conversions. There is no second
Windows app, new service, database owner or replacement IPC architecture.

Split delivery into environment, runtime foundation, source/helper parity and
packaging changes. These share this design contract but receive focused,
test-first implementation plans; avoid one inseparable cross-platform rewrite.

## 4. Machine preparation

**D3: Provide a rerunnable bootstrap and a read-only doctor.** Proposed commands:

- `scripts/setup-windows.ps1`: prepare machine tools and their configuration;
  detect already-correct installations and preserve unrelated settings.
- `scripts/doctor-windows.ps1`: inspect versions, executable locations, process
  architecture, compiler components, skills, MCP configuration and workspace
  prerequisites without installing, changing profiles or signing in.
- A tracked developer-tool manifest records exact versions, architecture,
  acquisition source, verification method and any x64 exception. Resolve those
  values from supported official releases during setup; do not pin moving
  `latest` selectors or invent unverified checksums in this design.

Initial baseline: standalone Node 24 LTS ARM64 with npm, Python 3.12, uv, Git for
Windows, GitHub CLI, a supported Visual Studio C++ Build Tools installation with
Windows SDK and ARM64 compiler/ATL components, plus OpenSpec, repowise and
jCodeMunch. Verify the actual locked packages' engine requirements before pinning
the Node patch. This does not change the pinned Electron version.

Install helper-build tools only when their inspected source/build manifests need
them: for example the appropriate Go, Rust, CMake/Ninja or media toolchain.
Record those tools and versions with the helper recipe. Do not assume every
helper is portable merely because an upstream implementation uses Go or Rust.

Prefer verified per-user tool installs where supported. Compiler installation
may require elevation; report the actual component and installer result. Do not
silently disable policy, antivirus or system-wide execution restrictions. A
failed/blocked install leaves a resumable report, not a successful setup marker.

Do not install Ollama, a model, llama-server or GPU tooling as an incidental part
of machine preparation. The app retains its current explicit embedding setup
and user-owned local Ask server contracts; native Windows compatibility for both
is nevertheless a parity acceptance requirement.

## 5. Skills, indexes and worktree lifecycle

**D4: Configure tools once per user; isolate state per checkout.**

- Retain the installed Superpowers plugin rather than copying its cache into
  the repository. Verify the needed skills and referenced scripts exist, and
  document Windows command adaptation where scripts assume Bash/macOS.
- Retain the tracked OpenSpec skills under `.agents/skills/`; each worktree
  receives them from Git. Personal installed skills remain at their existing
  user-level locations. Do not mass-reinstall unrelated plugins or alter their
  external account connections.
- Install both index tools and configure Codex MCP stdio entries with verified
  Windows executable paths. Back up configuration and merge only those entries;
  preserve existing servers, credentials and preferences. Verify an MCP handshake
  and representative calls in a new/reloaded session, not just a config file.
- Initialize repowise with `--yes --no-prose --no-claude-md --no-agents
  --no-codex --no-distill-hook --no-editor-setup`, then install its hooks.
  jCodeMunch setup uses only the minimal/no-share-savings path and indexes the
  current checkout. Disable telemetry/sharing; never generate agent instruction
  files or enable provider-backed indexing/prose.
- Establish structural/keyword indexing first, without requiring model downloads.
  Optional local semantic indexing may use the repo's documented Ollama model
  only when deliberately configured; no embedding provider key is introduced.
- Add refresh handling for post-merge, post-checkout, post-rewrite and post-commit,
  preserving existing hooks. A small Git-shell shim can dispatch a Windows
  PowerShell refresh owner. Lock and log by the resolved per-worktree Git dir,
  not an assumed `.git/` directory. No hook downloads dependencies or blocks Git
  on a long index rebuild. Initialize a new worktree explicitly as well.
- Resolve each index by canonical worktree path and actual HEAD. Prove that two
  worktrees on different commits return their own symbols and freshness. Perform
  `register_edit` where the client does not re-index edits itself.

**D5: One per-worktree setup entry point.** Proposed
`scripts/setup-worktree.ps1` performs architecture/tool checks, `npm ci`, required
resource/native verification and index initialization. It must return nonzero
with a specific recovery step for a missing required component. Re-running it
is safe. Machine bootstrap is separate so every worktree does not reinstall
Visual Studio or edit user configuration.

Codex's generated local-environment definition supplies the Windows setup action
and common doctor/check/test/dev actions. Inspect the app-generated schema before
authoring it. Narrow `.gitignore` to track only that reviewed environment file
(normally `.codex/environments/environment.toml`) while keeping private Codex
state ignored. Mac setup still invokes the current Mac contract.

Keep roots on local, non-synced disk. Prefer managed Codex worktrees; plain Git
worktrees use the same setup contract. Never share `node_modules`, native build
outputs or mutable helper stores between architectures/worktrees. Verified
immutable download caches may be shared; installed resources belong to their
worktree. Configure Git long-path/blame settings locally where needed; preserve
the repo's LF/text policy without mass-normalizing tracked files.

No `.env`, token store, provider helper store or real profile is copied by setup.
Preserve the existing main-checkout `.env` fallback instead of creating copies.
The doctor checks names/presence only, never values. GitHub CLI authentication is
verified without dumping tokens; private helper downloads report a clear
authentication prerequisite when access is missing.

## 6. Installation, native modules and development launch

**D6: Make the locked install genuinely platform-aware.** Move the two Apple
bindings and any other verified Darwin-only dependencies into appropriately
platform-scoped optional installation paths. On macOS their absence is still an
actionable native-binding failure, not silently ignored success. On Windows
they are neither built nor imported during startup. Maintain one package lock;
do not rely on `--force`, blanket `--ignore-scripts` or copied dependency trees.

Audit and extend the existing postinstall/native owner rather than creating a
parallel installer. Verify the exact Windows ARM64 artifacts for better-sqlite3,
sqlite-vec, sharp, resvg, Electron and build-time native packages such as
Rollup/esbuild/Tailwind's native dependencies. Use proven prebuilds or a pinned
source-build recipe for the same contract. A missing vector extension is not
permission to call FTS-only Search complete. A package bump required for ARM64
gets explicit compatibility review and both-platform tests.

**D7: Keep `npm run dev` as the sole supported launcher.** Replace POSIX inline
environment assignment with a Node launcher dispatcher. Darwin continues through
the existing `scripts/dev-launch.cjs` and shared bundle, preserving its exact
path, forwarding, signing fast path and LaunchServices attribution. Windows uses
the worktree's `electron.exe`, absolute entry/resource paths and the same
electron-vite renderer/main/preload build pipeline. Verify how electron-vite
accepts the wrapper before specifying task-level code.

Windows predev/E2E preparation selects platform resources and skips Darwin bundle
construction entirely. The dev marker must explicitly identify the checkout;
`app.isPackaged` alone remains unsuitable. Quit/restart and signal/exit handling
must settle owned children and return the actual failure code.

Verification launches use an explicitly owned `--user-data-dir`. The worktree
action derives or allocates its own profile and prints only its ownership/path
facts. A normal explicit user launch can use the normal Windows app profile;
setup and automated checks never launch against it. Two worktrees can run with
distinct profiles; two launches at the same profile retain the existing
single-instance behavior.

## 7. Platform capabilities and user-facing behavior

**D8: Add a small platform boundary, not scattered platform checks.** Main owns
platform facts and supported source operations; renderer receives a typed,
serializable capability view. Source presentation derives from the existing
`sourceDescriptors.ts` owner. Renderer filtering is not authorization: connect,
reimport, native-open and permission IPC reject unsupported operations in main
before loading a binding, reading an Apple store or spawning a helper.

On a fresh Windows profile the Apple Settings brand and Apple acquisition
choices are absent. An obsolete `/settings/apple` address resolves safely to
General without effects. Keep all thirteen source kinds/schema registrations:
platform support does not delete a type or migrate away retained records.
Supported copied test records/saved evidence can still be read as stored through
the normal reader contracts, without trying to acquire Apple data. Cross-device
profile migration itself is outside this change; no real Mac profile is moved.

Use Windows menu roles, Ctrl-based shortcut display/handling and proper close,
quit, taskbar activation and window restoration. Verify existing editing,
overlay and navigation shortcut exceptions. Replace user-facing Mac/Keychain/FDA
instructions only where Windows has a different recovery action. Do not redesign
the interface or promise unsupported Windows permissions.

## 8. Source helpers and process ownership

**D9: Retain the existing provider boundaries and exact helper contracts.**
Extend artifact selection to explicit platform/architecture keys with pinned
version, archive format, executable name, SHA-256 and provenance. Preserve current
Darwin lock compatibility and macOS trust checks. Windows binaries use `.exe`
where appropriate; never attempt codesign or copy Mach-O artifacts there.

For gog, verify the exact read and separate writer commands, stdio body/token
handling and Gmail read-hold behavior. For the Brief wacli and slacrawl forks,
build the current fork revisions for Windows with all Brief-specific commands:
send authorization/status, recovery, retained receipts, profile/catalog facts and
helper erasure. An upstream binary missing a fork extension is not an acceptable
replacement. Deliver reproducible recipes and verified release artifacts in the
helper repositories before wiring them into the app's locks.

Windows process ownership must preserve the existing bounded turn/lease/cancel
contracts. Spawn executables with argument arrays and `shell: false`; credentials
stay in the existing narrowly scoped environment/stdin paths, never command
strings. Audit descendant ownership and waiting on cancellation, Disconnect,
draft discard and quit. Use a proven Windows process-tree containment mechanism
(for example a narrowly owned Job Object adapter if required by actual helper
behavior); killing a PID or resolving a promise alone is not proof descendants
have exited. Do not use global process-name kills or create a permanent service.

An uncertain provider write never retries automatically, including after a
Windows lock/rename error, crash or architecture switch. Keep/Delete mirrors
verified receipts before helper-store release. Sessions, attempts, drafts and
helper databases remain private and account/generation fenced.

Missing helpers may expose the existing unavailable state during development,
but cannot pass full-parity acceptance. Real sign-in/linking needs a person;
provider sends need the existing exact user authorization. Porting does not
authorize test messages or broader real-account probes.

## 9. Credentials, files and media

**D10: Preserve Electron safeStorage and local ownership.** Main uses the existing
credential owners against Windows safeStorage. Verify encryption/decryption
after restart, expiry, reconnect and account deletion. DPAPI protects against
other Windows users, not arbitrary programs running as the same user; do not
claim Mac Keychain app-isolation semantics on Windows. No plaintext fallback,
new credential store or automatic import of Mac-encrypted credentials is added.
Preserve the already documented D88 exception for WhatsApp's linked-device
session database without extending it to OAuth or Slack credentials.
Newer documentation APIs must be checked against pinned Electron 44.3.0 before
use. Existing sync-to-async safeStorage migration is not expanded unnecessarily.

**D11: Adapt the existing file-safety and filename owners.** Handle drive letters,
case-insensitive comparisons, Unicode, separators, long paths, reserved names,
trailing spaces/dots, alternate data streams, junctions/reparse points and
Windows sharing violations. Never assume POSIX mode bits or `O_NOFOLLOW` alone
establish Windows safety. Prove containment and stable opened-file identity in
the platform adapter; fail closed for unverifiable identities.

Keep original provider filename/metadata and bytes intact. Derive only the safe
local copy name through the one shared filename/reservation policy; account-local
collision detection respects Windows case rules. Verified copies survive failed
replacement, retry and interruption. File IPC continues accepting stored IDs,
never paths. Windows-specific identity uses must preserve existing account/record
keys; no casual rekeying or duplicate imports.

Obsidian's current device/inode and no-follow assumptions need explicit Windows
identity tests: same vault versus replaced folder, moved note, junction escape,
case-only rename and cloud placeholder. Enumerate placeholders without hydrating
them as a side effect. If safe identity cannot be proved using the current Node
APIs, use a narrow Windows adapter shared with the existing owner rather than
weakening read-only/containment rules. Obsidian remains read in place.

**D12: Ship a complete Windows media resource set.** Build or obtain pinned
ARM64 FFmpeg/ffprobe with equivalent required decoders and local-only conversion
policy; do not carry over VideoToolbox/Darwin flags. Preserve the existing
non-GPL/nonfree build policy, notices, checksums, PDF.js/fonts and sandboxed PDF
window. Verify audio/video containers, HEIF/TIFF/SVG conversion and native addons
on the actual target. Optional acceleration must not be necessary for correctness.

The `brief-media` authorization boundary, trusted frame grants, bounded cache,
worker resource limits, thumbnail policy, cancellation and Delete from Brief
revocation are unchanged. Test cache replacement and grant/file closure under
Windows sharing semantics, without deleting a verified original or publishing a
partial output. Source Markdown/Search/Ask cannot supply live media URLs.

## 10. Component ownership and documented touchpoints

These paths locate the existing owners to inspect through jCodeMunch when the
indexes are available. New adapter filenames are proposals, not existing code.

| Area | Existing touchpoints | Proposed addition/responsibility |
| --- | --- | --- |
| Machine/worktree tooling | docs/WORKTREES.md, docs/BUILD.md, docs/agent-tooling.md, .gitignore, .agents/skills/ | setup-windows.ps1, setup-worktree.ps1, doctor-windows.ps1, agent-index-refresh.ps1; tool manifest and Codex environment definition |
| Dependencies/native install | package.json, package-lock.json, scripts/postinstall.cjs, scripts/rebuild-native.cjs, scripts/native-bindings.cjs, Apple native package manifests | Platform selection and exact native smoke verification in existing install owners |
| Dev/test launch | scripts/dev-launch.cjs, scripts/build-dev-app.sh, playwright.config.ts, e2e/helpers/launchServices.ts | Node dev dispatcher and platform-specific E2E launch port; keep Darwin wrapper intact |
| Platform/runtime | src/main/devBoot.ts, env.ts, runtime.ts, window.ts, src/main/ipc/, src/main/sources/, src/shared/web/sourceDescriptors.ts | Small main platform adapter and typed capability view; strict unsupported-operation checks |
| Provider binaries | scripts/install-helper.cjs, *.lock.json, src/main/sources/{slack,whatsapp}/binary modules, Gmail gog adapter | Verified Windows artifact resolution and process containment in existing spawn owners |
| Credentials/auth | src/main/google/, src/main/microsoft/, src/main/sources/slack/credential.ts | Windows secure-storage and loopback/session acceptance; no new provider clients |
| Files/vaults/media | src/main/storage/sourceFileSafety.ts, source file stores, src/connectors/obsidian/fs.ts, src/main/media/, media worker | Shared Windows file-identity/containment adapter, resource recipes and cancellation tests |
| UI/platform language | renderer Settings owners, navigation/menu/shortcut owners, shared source descriptors | Capability-derived Apple exclusion and Windows shortcut/recovery text |
| Packaging | electron-builder.yml, reader-media.lock.json, helper locks | Windows ARM64 packaging config/command and a complete staged resource manifest |
| Tests/docs | tests/, e2e/, openspec/specs/, CLAUDE.md, AGENTS.md, openspec/config.yaml | Windows acceptance, Mac regressions, platform-specific instructions and spec deltas |

No display SQL is moved onto main. No helper-owned store becomes an app database.
No new IPC argument accepts a renderer path or command. No schema/preference
version is chosen or duplicated in planning text.

## 11. Packaging, delivery and failure handling

**D13: Package and test locally on Windows.** First produce an unpacked ARM64
application and prove the real packaged resource paths, native modules and
workers work without a developer PATH. Then produce a per-user Windows installer
using electron-builder's supported Windows target, with explicit ARM64 selection,
stable application identity and notices. A separate x64 package can follow
after independent validation; never reuse the ARM64 staging directory.

Move Apple-only extraResources out of the Windows package and include the exact
Windows gog/wacli/slacrawl/media set. Check native addon and sqlite-vec unpacking,
ASAR paths, executable permissions/identity, dependency DLLs and failure reports.
Verify startup, relaunch, install-over-update, uninstall/reinstall and preservation
of the profile. Uninstall must not silently erase user data or retained evidence.

A local unsigned build is sufficient to prove compilation/runtime; it is not a
signed distribution. Public release requires the chosen Windows code-signing
identity and signing verification as a later release step. No purchase,
certificate enrollment, publication, hosted service, CI or auto-updater is
introduced by writing or implementing this development design.

Setup and build failures identify the component, target architecture and recovery
action, without secret values or source content. A partial download/build is
staged separately, verified and atomically promoted; the last working artifact
is retained on failure. Doctor distinguishes installed, configured, connected,
indexed, buildable and runtime-verified states. None is inferred from another.

## 12. Delivery sequence and acceptance

This sequence defines deliverables and gates; it is not the `tasks.md`
implementation plan. After written-design approval, writing-plans will turn each
focused change into failing-test-first steps with exact inspected symbols/paths.

| Milestone | Deliverable | Required evidence |
| --- | --- | --- |
| E1: machine tooling | Standalone tools, skills, MCP configuration and doctor | Exact versions/architectures, compiler component check, required skill references present, both MCP handshakes, local-only index policy |
| E2: worktree setup | One repeatable setup path and index hooks | Two worktrees on different commits; distinct dependencies/output/index identity; rerun/no-network warm path; no copied secrets/profile; setup interruption recovery |
| W1: runtime foundation | Native ARM64 install/build/dev launch | Clean locked install; all native dependency smoke tests; real Electron/worker startup; isolated profile; safeStorage round trip; single-instance/quit checks |
| W2: helper/resource builds | Windows gog, Brief wacli/slacrawl forks, media | Pinned artifacts and reproducible recipes, exact command/schema checks, descendant settlement, file/media smoke coverage; no upstream substitution |
| W3: complete source/UI parity | All eight sources and app-wide features | Source matrix below, unsupported Apple boundary tests, Windows controls/shortcuts, lifecycle and recovery checks |
| W4: packaged parity | ARM64 unpacked app and installer | Same source/runtime matrix from installed app, packaged resources/DLLs, update/profile preservation, no dependency on developer PATH |

Worktree creation itself can work after E1, but **full app worktree readiness is
not complete until the Windows install/runtime changes in W1 pass**. E2 may be
developed in parallel with that prerequisite, but cannot honestly report a green
full setup against the current Darwin-only manifest. This dependency must be
visible in the doctor and implementation plan.

### Automated coverage

- Build/platform dispatch: platform/architecture artifact selection, missing or
  wrong hashes, stale native builds, interrupted installs, quoted/spaced paths,
  non-ASCII worktree paths and dependency lock drift.
- Runtime: migrations only on owned profiles, too-new-profile refusal, both
  reader lanes and restart isolation, worker crashes, source backfill/scheduler,
  quit/child settlement, log rotation and resume revalidation.
- Files: Windows name collisions and reserved names, junction/reparse escapes,
  replaced handles, unavailable/removable vault, placeholders, locked files,
  atomic replacement and failed deletion/retry with verified-copy preservation.
- Media: supported formats, native playback or derivatives, exact attachment
  grants, retained versions, thumbnail bounds, PDF isolation and purge revocation.
- Writes: permission denial, stale account/revision, external draft conflict,
  Undo, uncertain send/restart, no automatic resend, retention and helper erase.
- Portable helper fixtures: replace shell-only stubs with contract-equivalent
  Node fixture executables/launch adapters where needed. Do not change captured
  provider schema or introduce fixture modes for sources that deliberately lack
  them. Test fixtures prove protocol handling, not live provider acceptance.
- Platform test selection: portable tests run on both platforms. Mac integration
  tests are explicitly scoped to Mac; Windows equivalents cover supported
  behavior. Do not blanket-skip failures, lower thresholds or count unsupported
  Apple tests as evidence for non-Apple parity.

### Source and model acceptance matrix

| Area | Acceptance beyond a visible screen |
| --- | --- |
| Google | Verified multi-account identity/scopes, refresh/reconnect, Calendar dates, Contacts Groups, Drive metadata/online results/previews and account retention |
| Gmail | Helper read/MIME/files plus formatted provider draft readback, external edits, Undo and separately authorized send/uncertain recovery |
| Outlook | Consumer/work tenant sign-in, admin-approval/denial states, account fences, reads/files, independent writing consent and authorized compose/send |
| Slack | Embedded/session-token sign-in contract, catalog/history/Threads, files, native facts, explicit supported sends, sign-out/Keep/Delete/erase and recovery |
| WhatsApp | Fresh link, history and recent/older files, quotes/mentions, approved recipients/groups and files, recovery, unlink/Keep/Delete/erase |
| Obsidian | Canonical vault identity, exclusions, rename/move/replacement, safe links/media, inaccessible vault and deletion lifecycle without vault writes |
| Search/Contacts/Inbox/Chat | FTS and actual vector queries, projection/identity/attention, paging and history anchors, favorites/unread/Threads, navigation and account-scope fences |
| Ask | Anthropic, LLM API and a user-run Windows-compatible Bonsai llama-server; streaming, tools, cancellation, branching, citations and frozen/retained evidence |
| Embeddings | Explicit Settings model setup, loopback Ollama readiness, real vector indexing/query and truthful unavailable/recovery states |

Live account sign-in and any send remain subject to existing authorizations.
Unperformed real-account/model checks are recorded as outstanding. They do not
become green because fixtures pass. Local Ask requires a proven compatible
Windows server/model setup, not merely a reachable health endpoint; unavailable
ARM64 server/model support remains a named parity blocker, without changing the
backend default or silently routing elsewhere.

The repository's merge gate remains `npm run check`, `npm test` and
`npm run test:e2e`, with the relevant Windows suites and macOS regression results.
An ARM64 Windows machine cannot prove Mac TCC/LaunchServices behavior: record
those checks from a Mac before merging affected changes. Run latency checks when
the modified reads require them and before release, per CLAUDE.md. Always record
the Ask MCP surface review; run Tier 1 when its surface is affected. No CI is
assumed or added to replace these gates.

## 13. Compatibility decisions and required spec/document updates

**D14: Keep platform support separate from stored semantics.** No new source kind,
profile schema, retention rule, provider authorization or Ask tool is introduced.
Windows credentials are created on Windows; existing schema/preference constants
remain authoritative. Any later migration need requires a reviewed delta, numbered
migration and isolation safeguards rather than an implicit portability change.

Current specs include explicit Mac wording. Update their requirements through
formal deltas before implementing affected behavior: platform-aware brands and
Apple routing in `settings-brand-accounts`; host-neutral local-server status in
`ask-backends`; Windows identity/permissions in `obsidian-vaults`; platform-neutral
vault failure and Windows resources in `content-media`. Add the two capabilities
named by the proposal. Preserve full existing requirement text when producing
modified requirements; do not copy partial fragments into main specs.

Update CLAUDE.md/AGENTS.md together for platform-qualified launch/setup rules,
docs/WORKTREES.md, docs/BUILD.md and docs/agent-tooling.md for actual commands,
README for supported platforms, openspec/config.yaml for platform context, and
source/validation docs plus CHANGELOG when behavior ships. Preserve the shared
Mac bundle path and every existing user authorization. Record helper repository
changes/releases and remaining release-signing work without saying they shipped
in this app repository.

## 14. Specific uncertainties to resolve before their implementation tasks

These are bounded evidence requirements with a defined owner and consequence,
not unspecified product choices:

| Evidence still needed | Owner | Decision on failure |
| --- | --- | --- |
| Exact engine/prebuild coverage for all locked runtime and build-time native packages on Windows ARM64 | Environment/native-install change | Pin a compatible package or reproducible same-contract source build; otherwise mark ARM64 runtime blocked |
| Python parser wheels/grammars and repowise/jCodeMunch behavior on native Windows ARM64 | Environment/index change | Use an isolated, recorded x64 index-tool environment if necessary; never mix app native binaries |
| Current fork source access/buildability, commands and helper-store cleanup on Windows | Each helper's release change | Patch the same fork with parity tests and publish pinned Windows artifacts before app integration |
| Windows file identity/containment and Obsidian placeholder detection | Runtime/file-safety change | Add a narrow native platform adapter if necessary; do not relax containment or read-only behavior |
| ARM64 media encoder/decoder build recipe and complete notices | Media resource change | Produce and verify a pinned equivalent Windows build before media parity acceptance |
| Compatible Windows ARM64 Bonsai server/model and embedding runtime | Ask/search acceptance | Document/prove supported execution; retain a visible parity blocker if unavailable |
| Generated Codex environment schema and config preservation/reload behavior | Environment integration | Use the actual installed app format; prove setup in a newly created worktree/session |
| Microsoft app registration and exact test-account grants available at execution | Source acceptance | Report the existing configuration prerequisite; do not fabricate tenant/account acceptance |

Before any existing code file is edited, resolve relevant symbols with jCodeMunch
and obtain repowise risk results for that file. Before a PR, obtain change risk
after the last code edit. No code is sent to a model provider by these tools.

## 15. Review and planning handoff

The user approved this written design on 2026-10-19. The detailed sequence is in
`tasks.md` with formal spec deltas. No dependency installation, machine
configuration or product change is performed by creating these records. The
plan requires review and execution-method selection; its indexed reconciliation
checkpoint must establish exact existing source bindings before product edits.
The milestones and acceptance above remain intact.

This design spans several independent delivery changes. Create focused plans in
dependency order rather than treating the roadmap as an instruction to launch
every subsystem at once. The first, tooling-only plan prepares the machine
tools/indexes without changing existing product code. Once that approved work
has restored indexed inspection, subsequent plans reconcile the exact source/build
seams and enable the platform-aware worktree install foundation. Preserve the
user's delegation model policy if subagent execution is selected later.

## References

Repository authority: [CLAUDE.md](../../../CLAUDE.md),
[worktrees](../../../docs/WORKTREES.md), [build](../../../docs/BUILD.md),
[agent tooling](../../../docs/agent-tooling.md),
[architecture](../../../docs/ARCHITECTURE.md),
[connectors](../../../docs/CONNECTORS.md),
[vocabulary](../../../docs/VOCABULARY.md) and
deferred work.

External platform references checked on 2026-10-19; exact pinned-version behavior
must still be exercised:

- [Electron Windows on ARM](https://www.electronjs.org/docs/latest/tutorial/windows-arm)
  establishes native module/architecture considerations.
- [node-gyp Windows prerequisites](https://github.com/nodejs/node-gyp#on-windows)
  documents the C++ workload, Python and ARM64 compiler components.
- [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)
  documents the Windows DPAPI security boundary.
- [Codex local environments](https://learn.chatgpt.com/docs/environments/local-environment)
  documents platform-specific worktree setup actions and project configuration.
- [repowise setup](https://docs.repowise.dev/getting-started/setup) and
  [jCodeMunch](https://github.com/jgravelle/jcodemunch-mcp) document installation;
  the repository's no-agent-rewrite/no-provider-upload restrictions take priority.
