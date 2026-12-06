# Windows ARM64 full-parity follow-up

On 2026-10-22 the user approved archiving the delivered development/build foundation as add-windows-development-foundation while retaining this change for unfinished acceptance. This is the canonical record of the original 54 unfinished substeps; their IDs, paths, interfaces and acceptance remain unchanged. Completed substeps below are historical references to the foundation, not new open work.

Use native execution, current indexed source and the repository's profile/worktree rules. Read design.md and readiness.md before executing. FullReadiness remains false. Required Mac, live-account/send, local/cloud model and actual automatic Codex-worktree acceptance are not implied by Windows fixture or package passes. New main WS-03 message-star behavior remains part of the current source contract.

The foundation adds no database migration; current main adds 082–084. Never open the signed-in development profile for migration testing. Owned isolated profiles are mandatory. Preserve Mac binding checks and shared bundle identity.

Cold native process-host compilation precedes the Job owner: abrupt interruption may leave a compiler or unique staging directory. Retain this narrow cancellation follow-up under setup/lifecycle acceptance; verified promotion prevents installing partial bytes.

The genuine Mac acceptance retained under 37.3 includes clean npm ci, required native bindings, runtime/crash behavior, dev-bundle identity/signing fast path, presentation, source-file no-follow/naming/reservations, helper fork execution and real media conversions. These were deferred from historical substeps 10.4, 11.4, 12.4, 14.4, 15.4, 19.4, 20.4, 21.4, 22.4, 23.4 and 31.4; transferred foundation checkboxes cover Windows/shared-contract evidence only.

## 1. Tool manifest, probe contract and read-only doctor

**Files:** create `resources/windows-dev-tools.lock.json`, `scripts/windows/tooling.cjs`, `scripts/doctor-windows.ps1`, `tests/tooling/windows-tools.test.cjs` and `docs/validation/windows-arm64.md`.

**Interfaces:** `probeMachine(io) -> Promise<MachineReport>`; `planInstalls(report, lock) -> InstallAction[]`. A report has `osArch`, `nodeArch`, `tools: [{id,path,version,arch,state}]` and stage facts. `state` is `missing | incompatible | installed | blocked`. The lock records exact version, artifact source/hash or signed package identity, architecture and invocation method per tool. No secret/environment dump is returned.

```js
assert.equal(report.osArch, 'arm64');
assert.equal(report.tools.find(t => t.id === 'npm').state, 'missing');
assert.equal(JSON.stringify(report).includes('TOKEN_SENTINEL'), false);
assert.equal(fakeIo.mutations.length, 0);
```

- Delivered in add-windows-development-foundation: 1.1 Write `doctor_reports_missing_npm_without_mutation` and `literal_unicode_paths_are_not_commands` using injected OS/process/fs probes, including the bundled-Node-versus-standalone distinction and redaction sentinel above.
- Delivered in add-windows-development-foundation: 1.2 Run `node --test tests/tooling/windows-tools.test.cjs`; observe missing new API/test assertions fail, not a project dependency error.
- Delivered in add-windows-development-foundation: 1.3 Implement the contracts and read-only PowerShell doctor (`-Json` output); initially missing components stay missing. Resolve exact tool pins using official release/package metadata and the design's Node 24/Python 3.12 constraints; verify availability/arch/signature/hash before recording them. Never commit fabricated digest values or a moving `latest` pin.
- Delivered in add-windows-development-foundation: 1.4 Re-run 1.2 and `pwsh -NoProfile -File scripts/doctor-windows.ps1 -Json`; record actual missing/incompatible states, then commit the probe/manifest slice.

**Verify:** Built-in tests PASS; doctor performs no writes and truthfully reports the current machine. A non-ready doctor exit is expected on this unprepared machine.

## 2. Resumable machine bootstrap and standalone Node/npm

**Files:** create `scripts/setup-windows.ps1`, `scripts/windows/install-tools.cjs`, `tests/tooling/windows-bootstrap.test.cjs`; extend task 1's lock/probes.

**Interfaces:** PowerShell `-PlanOnly`, `-Resume`, `-ManifestPath`, `-StateRoot`; no automatic elevation bypass. `applyInstalls(actions, io) -> Promise<{completed,blocked,failed,restartNeeded}>`. Persist successful artifact/version identities only after verification; staging directories never replace a last verified install on failure.

```js
assert.deepEqual(secondRun.actions, []);
assert.equal(hashMismatch.exitCode, 1);
assert.equal(hashMismatch.previousArtifactHash, originalHash);
assert.equal(noNodePlan.tools[0].id, 'node');
```

- Delivered in add-windows-development-foundation: 2.1 Write `bootstraps_without_node_on_path`, `resume_keeps_verified_steps`, `rejects_hash_mismatch` and `preserves_unrelated_user_path`; simulate failure between download, verification and promotion.
- Delivered in add-windows-development-foundation: 2.2 Run `node --test tests/tooling/windows-bootstrap.test.cjs`; observe the intended missing bootstrap/installer behavior.
- Delivered in add-windows-development-foundation: 2.3 Implement PowerShell's standalone Node/npm bootstrap using the verified lock, then the injected Node installer owner. Install Git for Windows, Python/uv and gh as needed; merge user PATH without overwriting entries, report required restart/elevation and retain a resumable fixed-code failure. Do not sign into gh or launch Brief.
- Delivered in add-windows-development-foundation: 2.4 Re-run 2.2; run `pwsh -NoProfile -File scripts/setup-windows.ps1 -PlanOnly` to inspect the concrete actions. Execute the authorized installer phase only during plan execution, then doctor and a second bootstrap must prove correct standalone executables and no redundant installations. Commit.

**Verify:** Node/npm/Python/uv/Git/gh versions and architecture match the lock in a new terminal; failed/elevated steps are visibly incomplete, never green markers.

## 3. ARM64 compiler and optional helper-build toolchains

**Files:** extend `scripts/windows/tooling.cjs`, `install-tools.cjs`, the tool lock; create `tests/tooling/windows-compiler.test.cjs`.

**Interfaces:** `probeCompiler(io) -> {state,installationPath,version,components,targetArch}`; `compilerActions(report, lock) -> InstallAction[]`. C++ workload, Windows SDK, ARM64 compiler and ARM64 ATL are separate checked facts. Helper-specific compilers are additional locked tool groups activated by actual inspected build recipes in task 8.

```js
assert.equal(missingAtl.state, 'incompatible');
assert.equal(x64Only.targetArch, 'x64');
assert.equal(restartRequired.state, 'blocked');
```

- Delivered in add-windows-development-foundation: 3.1 Write `compiler_requires_arm64_and_atl`, `does_not_treat_x64_cl_as_arm64` and `installer_restart_is_not_ready`, using vswhere/component records rather than PATH alone.
- Delivered in add-windows-development-foundation: 3.2 Run `node --test tests/tooling/windows-compiler.test.cjs`; observe missing component validation.
- Delivered in add-windows-development-foundation: 3.3 Implement supported Visual Studio Build Tools detection/install configuration from official metadata. Compile/run an owned ARM64 hello executable and inspect its PE machine type. Expose optional locked tool groups; tasks 21-23/31 add and invoke those groups only after task 8 proves their helper recipes. Do not make this initial compiler task depend on those later recipes or install a speculative complete compiler suite.
- Delivered in add-windows-development-foundation: 3.4 Re-run 3.2 and the real native probe after installation; record component IDs, versions, executable target and any restart, then commit.

**Verify:** Actual ARM64 compile/link/run passes; an x64 result cannot pass the ARM64 check.

## 4. OpenSpec/index tools and preserved MCP configuration

**Files:** create `scripts/windows/index-tools.cjs`, `scripts/windows/mcp_config.py`, `tests/tooling/windows-index-tools.test.cjs`, `tests/tooling/test_mcp_config.py`; extend lock/bootstrap.

**Interfaces:** `indexToolActions(report,lock) -> InstallAction[]`; Python `merge_mcp_config(original: str, servers: dict) -> str` uses an exactly pinned TOML-preserving parser in an isolated tooling environment. Add only `repowise` and `jcodemunch` stdio entries with verified absolute executable paths; configure repowise's stdio arguments/startup budget. Preserve all unrelated configuration and comments; write a backup and atomically replace.

```python
self.assertEqual(before_other_server, parse(after)['mcp_servers']['node_repl'])
self.assertIn('# keep this comment', after)
self.assertEqual(merge_mcp_config(after, servers), after)
```

- Delivered in add-windows-development-foundation: 4.1 Write config tests for quoted TOML server names, existing env fields, malformed config, interrupted replace, idempotence and path escaping. Node tests distinguish installed executables from a connected server and disallow provider keys/telemetry in setup.
- Delivered in add-windows-development-foundation: 4.2 Run `node --test tests/tooling/windows-index-tools.test.cjs` and `python -m unittest discover -s tests/tooling -p test_mcp_config.py`; observe only missing behavior after pinned test prerequisites exist.
- Delivered in add-windows-development-foundation: 4.3 Install pinned OpenSpec, repowise and jCodeMunch through their documented entry points. If ARM64 Python parser wheels fail, install only the index tools into an explicitly isolated x64 tool environment and record why. Merge MCP configuration, disable telemetry/sharing and initialize only minimal client-neutral settings; do not rewrite CLAUDE.md/AGENTS.md.
- Delivered in add-windows-development-foundation: 4.4 Re-run 4.2. In a newly loaded Codex session verify both MCP handshakes and `get_overview`/symbol search against an indexed owned fixture. `openspec context --json` must resolve this existing repo. Commit.

**Verify:** Tools execute at pinned versions; config round-trip tests PASS; both real MCP connections work. Config written without a real handshake is incomplete.

## 5. Required skills and referenced-script audit

**Files:** create `scripts/windows/skills.cjs`, `tests/tooling/windows-skills.test.cjs`; extend doctor; update `docs/agent-tooling.md` only after verifying instructions.

**Interfaces:** `auditSkills(roots, requiredNames, io) -> {present,missing,unsupportedReferences}`. Required names: brainstorming, writing-plans, executing-plans, subagent-driven-development, test-driven-development, systematic-debugging, requesting-code-review, verification-before-completion, finishing-a-development-branch, using-git-worktrees and the tracked OpenSpec workflows.

```js
assert.deepEqual(audit.missing, ['writing-plans']);
assert.equal(audit.unsupportedReferences[0].kind, 'macos-command');
assert.equal(fakeIo.pluginInstalls.length, 0);
```

- Delivered in add-windows-development-foundation: 5.1 Write `resolves_plugin_and_repo_skills_from_linked_worktree`, `reports_broken_supporting_reference` and `does_not_reinstall_unrelated_plugins`; include a plugin-cache version change.
- Delivered in add-windows-development-foundation: 5.2 Run `node --test tests/tooling/windows-skills.test.cjs`; observe missing audit behavior.
- Delivered in add-windows-development-foundation: 5.3 Implement discovery using configured roots without hardcoding this user's cache version. Verify supporting command adapters; document required Windows adaptations without altering downloaded skill bundles. Preserve the user's exact subagent-model policy and installed unrelated skills.
- Delivered in add-windows-development-foundation: 5.4 Re-run 5.2 and real doctor skill audit from this checkout and a linked worktree; verify all required instructions are readable and unsupported references are explicit. Commit.

**Verify:** Required skills and their supporting resources resolve from either checkout; no silent assumption that skill discovery proves every shell script portable.

## 6. Worktree-aware index initialization and refresh hooks

**Files:** create `scripts/agent-index-refresh.ps1`, `scripts/windows/worktree-index.cjs`, `tests/tooling/windows-worktree-index.test.cjs`; modify installed hook blocks through the setup owner, not tracked sample hooks.

**Interfaces:** `resolveWorktree(root, git) -> {root,gitDir,commonDir,head}`; `refreshIndexes(context, io) -> Promise<RefreshReport>`. Lock/log under the resolved per-worktree gitDir. Initialize repowise with all no-prose/no-agent-write flags from design D4 and jCodeMunch with the current canonical root.

```js
assert.notEqual(a.gitDir, b.gitDir);
assert.notEqual(a.indexIdentity, b.indexIdentity);
assert.equal(mergedHook.includes(existingHookLine), true);
assert.equal(hookInvocation.waitedForIndexing, false);
```

- Delivered in add-windows-development-foundation: 6.1 Write `linked_git_file_is_not_a_directory`, `serializes_same_worktree_only`, `preserves_existing_hook_once` and `refresh_errors_do_not_block_git`; include spaces, Unicode, repeated install and simultaneous checkout/commit events.
- Delivered in add-windows-development-foundation: 6.2 Run `node --test tests/tooling/windows-worktree-index.test.cjs`; observe missing ownership/merge behavior.
- Delivered in add-windows-development-foundation: 6.3 Implement Git-shell shims to the PowerShell refresh owner for post-merge, post-checkout, post-rewrite and post-commit, preserving repowise's own block and unrelated content. Do not download packages/models in hooks. Explicitly initialize new worktrees; register edits where client hooks do not.
- Delivered in add-windows-development-foundation: 6.4 Re-run 6.2; create two owned disposable worktrees at different fixture commits, invoke each refresh and verify real indexes return each one's commit-specific symbol. Commit.

**Verify:** Isolated index identity/freshness and retained hook content are proven; background failures produce fixed diagnostics rather than blocking Git.

## 7. Index-only worktree setup and honest readiness states

**Files:** create `scripts/setup-worktree.ps1`, `scripts/windows/worktree-setup.cjs`, `tests/tooling/windows-worktree-setup.test.cjs`; extend doctor/report documentation.

**Interfaces:** `planWorktreeSetup(context, readiness, mode) -> SetupAction[]`; mode is `IndexesOnly | Full`. A report separately records tools, MCP, skills, index, dependency, runtime and parity status. `Full` returns nonzero if native/dependency prerequisites cannot be satisfied; no catch-all successful marker.

```js
assert.equal(indexOnly.dependencies.state, 'not-attempted');
assert.equal(indexOnly.appReady, false);
assert.equal(currentDarwinManifest.fullSetupExitCode, 2);
assert.deepEqual(indexOnly.copiedCredentialFiles, []);
```

- Delivered in add-windows-development-foundation: 7.1 Write `index_only_does_not_claim_app_ready`, `full_setup_refuses_current_darwin_manifest` and `never_copies_env_profile_or_helper_store`; check an early error cannot mutate the default profile.
- Delivered in add-windows-development-foundation: 7.2 Run `node --test tests/tooling/windows-worktree-setup.test.cjs`; observe missing mode/readiness behavior.
- Delivered in add-windows-development-foundation: 7.3 Implement explicit index-only setup first. Preserve existing `.env` fallback by making no env copies. Use managed worktrees or user-selected local roots; do not require a second clone or shared mutable dependency directory.
- Delivered in add-windows-development-foundation: 7.4 Re-run 7.2, then `pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode IndexesOnly`; doctor must show real index readiness and app readiness still false. Commit.

**Verify:** Machine/index foundation is usable and current Windows app-install blocker remains visible. Stop for slice review; do not claim full development readiness.

## 8. Indexed source reconciliation and downstream activation

**Files:** update this `tasks.md`, `proposal.md`, affected delta specs, `resources/windows-dev-tools.lock.json`; create `readiness.json` and `readiness.md` in this change, `scripts/windows/plan-readiness.cjs`, `tests/tooling/windows-plan-readiness.test.cjs`; update `docs/validation/windows-arm64.md`.

**Interfaces:** Readiness records `{ownerPath,symbolIds,indexedHead,riskCheckedAt,tests,decision,evidence}` for each named existing-code owner. Helpers additionally record `{repository,revision,buildRecipe,commands,windowsArm64Artifact}`. Artifact records distinguish `role: 'input' | 'output'` and verification status. Producer tasks can activate with verified source/build/test bindings and input toolchains; their not-yet-produced Windows outputs remain explicitly unverified until delivery. Consumers/full-readiness gates require those outputs to be verified. These are planning/evidence records, not production APIs.

```js
assert.equal(readiness.existingOwners.every(o => o.symbolIds.length > 0), true);
assert.equal(readiness.artifacts.filter(a => a.role === 'input').some(a => !a.sha256), false);
assert.equal(readiness.missingEvidence.length, 0); // only for the slice being activated
```

- Delivered in add-windows-development-foundation: 8.1 Write a failing readiness-validator test for activation without exact source/test bindings or required slice artifacts. Run `node --test tests/tooling/windows-plan-readiness.test.cjs` and observe that failure; implement `validateSliceReadiness(readiness, slice) -> {ok, missingEvidence}` in the new tooling checker. Do not create a fake green report for an unavailable helper repository.
- Delivered in add-windows-development-foundation: 8.2 Use repowise overview/context/why and jCodeMunch outlines, ranked context and symbol source for the exact install, launch, spawn, file-safety, source and test owners named below; run reference/blast-radius checks before any proposed move/delete. Record indexed HEAD and existing tests. Application source remains read through these tools.
- Delivered in add-windows-development-foundation: 8.3 Reconcile tasks 9-38 to those actual symbols and file paths. Inspect each private helper fork and native dependency's exact source/engine/prebuild coverage; pin verified recipes/versions rather than guessing APIs or hashes. Capture the installed app's generated environment schema. Activate only tasks whose source/input evidence is complete; issue a concrete blocked reason for a missing fork or required input. Do not require a producer's future output as its own activation prerequisite, invent its checksum or let an unverified output pass a consumer gate.
- Delivered in add-windows-development-foundation: 8.4 Run `openspec context --json`, `openspec status --change add-windows-parity --json` and `openspec validate add-windows-parity --strict`; re-run `node --test tests/tooling/windows-plan-readiness.test.cjs` against each activated slice's JSON record. Repair planning artifacts and commit before existing product-code edits.

**Verify:** CLI validation PASS and the selected slice's symbols/tests/recipes are verified against its actual HEAD. This task does not itself modify product code, declare absent assets available or substitute a generic exploration task for later test-first work.

## 9. Platform capabilities and strict unsupported-operation boundary

**Indexed activation (7b459fc1 plus inspected working-tree edits): activated.** Task 9 completed with 184 focused tests; main guards include scheduled-account suppression and normalized Apple URL checks. Exact source/risk evidence is in [readiness.json](readiness.json), slice 9.

**Bound regressions:** `tests/sourceRegistries.test.ts`, `src/main/bootConnectors.test.ts`. These supplement the explicit new red tests below.

**Files:** create `src/shared/web/platformCapabilities.ts`, `src/shared/web/platformCapabilities.test.ts`, `src/main/platform/capabilities.ts`, `src/main/platform/capabilities.test.ts`; bind existing `src/shared/web/sourceDescriptors.ts`, main source/IPC composition and Settings owners after task 8.

**Interfaces:** `PlatformId = 'darwin' | 'win32'`; `platformCapabilities(platform) -> {sources: readonly SourceKind[], nativeApple: boolean}` imports `SourceKind` from `src/shared/web/sourceDescriptors.ts` (thirteen descriptor kinds, including Contact cards); it does not narrow or rewrite the stored/retrieval source union. Define `SourceOperation = 'connect' | 'reimport' | 'native-open' | 'permission' | 'send'`; main's `requireSourceOperation(platform, source, operation) -> void` throws fixed `source-platform-unsupported` before native/provider acquisition effects. Existing thirteen stored source kinds remain valid.

```ts
expect(platformCapabilities('win32').sources).toHaveLength(8);
expect(() => requireSourceOperation('win32', 'imessage', 'connect')).toThrow('source-platform-unsupported');
expect(nativeLoader).not.toHaveBeenCalled();
```

- Delivered in add-windows-development-foundation: 9.1 Add capability and main-boundary tests covering every excluded Apple operation, forged renderer requests and a supported Gmail action; preserve stored Apple-record readers without acquisition.
- Delivered in add-windows-development-foundation: 9.2 Run `npx vitest run src/shared/web/platformCapabilities.test.ts src/main/platform/capabilities.test.ts`; observe red at new API/unguarded owner behavior.
- Delivered in add-windows-development-foundation: 9.3 Implement the small capability owner and wire checks into existing main owners before imports/spawns. Reuse strict IPC validation and existing source descriptors; do not filter stored schema kinds.
- Delivered in add-windows-development-foundation: 9.4 Re-run 9.2 and the existing source registry/IPC tests located in task 8; all PASS, then commit.

**Verify:** Unsupported operations cannot load a binding, launch a helper or request macOS permissions even with direct IPC.

## 10. Platform-aware locked installation and native rebuilds

**Indexed activation (6d337192 plus inspected working-tree edits): activated.** First step: `node --test tests/tooling/windows-install.test.cjs`. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 10. Bound owners: `scripts/postinstall.cjs` (postinstall); `scripts/rebuild-native.cjs` (rebuildNative); `scripts/native-bindings.cjs` (BINDINGS, nativeBindingsFor); `scripts/check-install.cjs` (staleInstall).

**Bound regressions:** `tests/nativeBindings.test.ts`. These supplement the explicit new red tests below.

**Files:** modify `package.json`, `package-lock.json`, `scripts/postinstall.cjs`, `scripts/rebuild-native.cjs`, `scripts/native-bindings.cjs`, `scripts/check-install.cjs`, `tests/nativeBindings.test.ts`; create `tests/tooling/windows-install.test.cjs`.

**Interfaces:** Extend existing native-binding selection with `nativeBindingsFor(platform, arch)`; Windows excludes Darwin-only builds, while macOS validation still requires its bindings. Keep the existing source-stamp and required-export checks on Mac.

```js
assert.equal(nativeBindingsFor('win32', 'arm64').some(b => b.appleOnly), false);
assert.equal(validateMacBindings(missingContacts).ok, false);
assert.notEqual(lockfileDrift.exitCode, 0);
```

- Delivered in add-windows-development-foundation: 10.1 Write red manifest/install tests proving the two local Darwin packages and node-mac-permissions cannot remain mandatory Windows build steps; add Mac missing-binding failure coverage.
- Delivered in add-windows-development-foundation: 10.2 Run `node --test tests/tooling/windows-install.test.cjs` before installing app dependencies; observe the targeted manifest/selection failure. Inspect JSON manifests and use injected native-binding/install probes so missing Vitest is never the red result.
- Delivered in add-windows-development-foundation: 10.3 Make Darwin-only package installation platform-scoped optional with a regenerated single lockfile. Extend existing postinstall/rebuild owners to select the platform, retaining real Mac required-binding verification. Never use `--force`, ignore all scripts or swallow an unexpected required native failure.
- Delivered in add-windows-development-foundation: 10.4 Run clean Windows ARM64 npm ci and the install/native-binding tests; record results. User explicitly deferred the genuine Mac clean-install validation on 2026-10-19 and authorized committing task 10 and continuing task 9. Mac acceptance remains unverified and required before merge.

**Verify:** A clean Windows install no longer attempts Objective-C frameworks; the Mac install still proves its required native modules, and lock drift remains actionable.

**Execution checkpoint:** Windows ARM64 clean install and focused tests pass. User deferred genuine Mac clean-install validation on 2026-10-19 and authorized this commit and task 9. The Mac check remains open before merge. [Evidence](../../../docs/validation/windows-install.md).

## 11. Actual ARM64 native dependency and vector smoke

**Indexed activation (0d6a2384 + inspected task 11 edits): activated.** Prerequisites: task 10. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 11. Bound owners: `src/db/index.ts` (DuplicateMigrationError); `src/main/sqliteVecExtension.ts` (physicalSqliteVecPath); `src/main/localEmbedding.ts` (LocalEmbedding); `src/main/media/media-pipeline.ts` (MediaPipeline).

**Bound regressions:** `src/main/sqliteVecExtension.test.ts`, `src/db/rag/scopedSearch.test.ts`, `src/main/localEmbedding.test.ts`, `src/main/media/media-pipeline.test.ts`. These supplement the explicit new red tests below.

**Source-build hold resolved:** Exact sqlite-vec 0.1.9 source, headers and native ARM64 compiler are pinned and exercised. Windows acceptance passes; genuine Mac native regressions remain open in 11.4. See [native evidence](../../../docs/validation/windows-native.md).

**Files:** create `scripts/windows/native-smoke.cjs`, `tests/windowsNativeSmoke.test.ts`, `tests/fixtures/native-smoke-electron.cjs`; bind existing SQLite/embedding/media initialization tests and packaging unpack rules.

**Interfaces:** `smokeNativeRuntime({target:'win32-arm64',profileDir}) -> NativeSmokeReport` records actual loaded module architecture and operation results. Cover better-sqlite3 13.0.3, sqlite-vec 0.1.9, sharp 0.35.5, resvg 2.6.2 and locked build-time native packages. Existing APIs are invoked through task 8's verified symbols.

```ts
expect(report.arch).toBe('arm64');
expect(report.sqlite).toMatchObject({ wal: true, fts: true, vectorQuery: true });
expect(report.missingLibraries).toEqual([]);
```

- Delivered in add-windows-development-foundation: 11.1 Write red smoke coverage for actual SQLite create/read/WAL, FTS match, vector extension load/query, image/SVG output and a deliberately wrong-architecture artifact. Use an owned empty profile.
- Delivered in add-windows-development-foundation: 11.2 Run `npx vitest run tests/windowsNativeSmoke.test.ts`; its owned standalone CJS Electron probe loads actual native modules without starting Brief, Playwright or the normal profile. Observe the exact missing/wrong native result; the probe reports structured results over stdout and exits.
- Delivered in add-windows-development-foundation: 11.3 Supply proven ARM64 prebuilds or reproducible pinned source builds; address build-time native dependencies too. A required version bump gets an explicit design/compatibility review and Mac regression coverage; FTS-only fallback cannot make this task green.
- Delivered in add-windows-development-foundation: 11.4 Re-run 11.2 under actual ARM64 Node and Electron, then Mac native regressions; record exact module/extension provenance and commit.

Windows portion of 11.4 passed and provenance is committed. The user explicitly deferred genuine Mac native validation on 2026-10-19 and authorized continuing all remaining tasks. This checkbox records the accepted deferral, not a Mac pass; the final Mac gate remains outstanding.

**Verify:** Real operations succeed in both runtime processes; package import or file presence alone does not pass.

## 12. Cross-platform `npm run dev` dispatcher

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10, 9. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 12. Bound owners: `scripts/dev-launch.cjs` (envArgs, child); `scripts/build-dev-app.sh` (embed_helper).

**Bound regressions:** `tests/dev-launch.test.ts`, `scripts/build-dev-app.sh`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10, 9

**Files:** create `scripts/dev.cjs`, `scripts/dev-launch-windows.cjs`, `tests/windowsDevLaunch.test.ts`; modify `package.json` and existing `tests/dev-launch.test.ts`; preserve `scripts/dev-launch.cjs` and `scripts/build-dev-app.sh` behavior.

**Interfaces:** `planDevLaunch({platform,root,args,env}) -> {file,args,env,cwd}`. A Windows plan selects the worktree Electron exe/absolute built entry; a Darwin plan retains the current LaunchServices wrapper and forwarding allowlist. No shell-interpolated `$PWD` assignment remains in the shared npm script.

```ts
expect(win.cwd).toBe(worktreeWithSpaces);
expect(win.file.endsWith('electron.exe')).toBe(true);
expect(mac).toEqual(existingMacLaunchPlan);
expect(spawnOptions.shell).toBe(false);
```

- Delivered in add-windows-development-foundation: 12.1 Write red launch-plan tests for spaces/Unicode/metacharacters, renderer URL, forwarded dev flags, Electron CLI separators, child exit codes and Mac equivalence.
- Delivered in add-windows-development-foundation: 12.2 Run `npx vitest run tests/windowsDevLaunch.test.ts tests/dev-launch.test.ts`; observe the missing dispatcher/platform behavior.
- Delivered in add-windows-development-foundation: 12.3 Implement dispatch using the verified electron-vite wrapper interface; make Windows predev avoid Darwin bundle construction. Retain `npm run dev` as the supported entry point and set the explicit checkout dev marker before main imports that need it.
  - Verified electron-vite 5.0.0 `getElectronPath/startElectron` use a direct executable spawn. On Windows set `ELECTRON_EXEC_PATH` to the locked `electron.exe`, never a CJS file; the Node dispatcher owns the Vite CLI process, inherits its HMR environment and passes the owned `--user-data-dir` via the supported JSON `ELECTRON_CLI_ARGS` array. Add argv and cancel/restart tests for this exact interface.

- Delivered in add-windows-development-foundation: 12.4 Re-run 12.2, launch from an owned worktree/profile with `npm run dev -- -- --user-data-dir=<owned-absolute-path>`, verify correct cwd/entry/renderer and quit; record Mac fast-path regression evidence and commit.

**Verify:** Both platforms run the selected worktree, exit truthfully and preserve the Mac shared bundle path/identity.

## 13. Platform-aware E2E preparation and fixture launch port

**Execution ruling:** Task24 transport is implemented and its source-bound focused checks run before13. Task24.4 consumes13 E2E preparation, so13 depends on10/12 plus the verified local fixture source; both tasks remain incomplete until their remaining acceptance passes. This removes an acceptance cycle without waiving a check.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 12, 24. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 13. Bound owners: `e2e/helpers/projects.ts` (e2eProject); `e2e/helpers/launchServices.ts` (launchServices); `playwright.config.ts` (within).

**Bound regressions:** `tests/e2eProjects.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 12, 24

**Files:** create `e2e/helpers/platformLaunch.ts`, `tests/platformLaunch.test.ts`, `e2e/windows-profile-isolation.spec.ts`; bind `playwright.config.ts`, `e2e/helpers/projects.ts`, `e2e/helpers/launchServices.ts` and `package.json` preparation scripts.

**Interfaces:** `launchBriefForTest({profileDir,fixtureEnv,platform}) -> Promise<TestApp>` delegates Darwin to existing LaunchServices behavior and Windows to the owned Electron launch. Real specs remain in the serial `real` project by their established filename prefixes.

```ts
expect(first.userDataDir).not.toBe(second.userDataDir);
expect(defaultProfileOpened).toBe(false);
expect(realProject.workers).toBe(1);
```

- Delivered in add-windows-development-foundation: 13.1 Write red tests for two concurrent profiles, too-new-profile refusal, cancellation, cleanup ownership and real-project classification; ensure missing prep is a visible error.
- Delivered in add-windows-development-foundation: 13.2 Run `npx vitest run tests/platformLaunch.test.ts` and `npx playwright test e2e/windows-profile-isolation.spec.ts`; observe targeted launch/preparation failure.
- [ ] 13.3 Add the shared test port and Windows preparation. Scope only genuine Apple/macOS integration cases to Mac; preserve portable tests and real-account opt-in rules. Do not blanket-skip a suite or bypass install freshness.
- [ ] 13.4 Re-run 13.2 and the existing E2E-project tests; prove both profiles are owned and cleanup cannot target the normal app profile, then commit.

**Verify:** Full npm E2E entry prepares the correct platform, and parallel test apps cannot collide with a running user's profile.

## 14. Windows credentials, log paths and lifecycle behavior

**Accepted native-validation deferral:** Current user instruction defers the genuine Mac Keychain/native runtime portion of14.4. Windows184 focused tests and6 actual runtime/profile E2E cases passed; simulated Mac selection is not an actual Mac pass. Final full Mac37 gates stay open.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 11, 12, 16. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 14. Bound owners: `src/main/devBoot.ts` (format); `src/main/devLog.ts` (createDevLog); `src/main/workers/utility-client.ts` (UtilityClient); `src/connectors/gmail/auth.ts` (classAndCode); `src/main/sources/google/group.ts` (resolveGogBinaryPath); `src/main/microsoft/credentialStore.ts` (path); `src/main/sources/slack/credential.ts` (SlackEncryptionUnavailableError). Additional composition owner: `src/main/index.ts` (`src/main/index.ts::primaryInstance#constant`).

**Bound regressions:** `src/main/devLog.test.ts`, `src/main/workers/utility-client.test.ts`, `src/main/microsoft/credentialStore.test.ts`, `src/main/sources/slack/credential.test.ts`, `src/main/google/googleConnection.test.ts`, `src/connectors/gmail/auth.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 11, 12, 16

**Files:** create `e2e/windows-runtime.spec.ts`; extend existing `src/main/devBoot.ts`, `devLog.ts` and tests only as needed; extend Google/Microsoft/Slack credential-owner tests identified in task 8.

**Interfaces:** Preserve existing TokenCipher/credential ports and UtilityClient APIs. Platform path selection takes `platform` and Electron-provided userData/log roots; no hardcoded Library path on Windows. No plaintext credential export API is added.

```ts
expect(await decryptAfterRestart(ciphertext)).toBe(secret);
expect(logText).not.toContain(secret);
expect(secondLaunch.sameProfile).toBe('existing-instance');
```

- Delivered in add-windows-development-foundation: 14.1 Write red Windows safeStorage restart, credential denial/reconnect, account deletion, log rotation, window close/quit and per-profile single-instance tests. Keep fixture identity cipher restricted to existing test/dev paths.
- Delivered in add-windows-development-foundation: 14.2 Run targeted credential/devLog unit tests plus `npx playwright test e2e/windows-runtime.spec.ts`; observe actual failing Windows behavior.
- Delivered in add-windows-development-foundation: 14.3 Adapt only the existing credential/lifecycle/log owners where required; use pinned Electron's supported safeStorage API. Retain the main/worker ownership model and D88 exception; do not import Mac-encrypted credentials or claim DPAPI app isolation.
- Delivered in add-windows-development-foundation: 14.4 Re-run 14.2 and existing runtime/crash regressions on both platforms; record restart/decryption and no-secret evidence, then commit.

**Verify:** Runtime survives restart/crashes correctly, encrypted OAuth/Slack state remains scoped, and the correct process settles on quit.

## 15. Capability-derived Settings, Windows controls and shortcuts

**Windows execution:**265 focused tests and5 actual navigation/runtime E2E cases passed. Existing Mac presentation/shortcut unit contracts pass; actual Mac validation stays deferred and final37 remains open. Task35 still owns interactive/live-source acceptance.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 9, 12. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 15. Bound owners: `src/renderer/src/pages/SettingsPage.tsx` (SettingsPage); `src/renderer/src/components/settings/SettingsList.tsx` (SettingsList); `src/shared/web/sourceBrands.ts` (isBrandId); `src/renderer/src/lib/navigationHistoryContext.tsx` (newVisitId); `src/main/window.ts` (createMainWindow); `src/renderer/src/lib/navigationShortcuts.ts` (navigationShortcutDelta).

**Bound regressions:** `src/renderer/src/lib/navigationShortcuts.test.ts`, `e2e/settings-brands.spec.ts`, `src/main/window.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 9, 12

**Files:** create `tests/windowsPresentation.test.ts`, `e2e/windows-navigation.spec.ts`; bind renderer Settings brand model/components, platform menu/shortcut/navigation owners and source descriptors from task 8.

**Interfaces:** Consume task 9 capabilities; proposed `platformShortcutLabel(platform,key)` and existing navigation handlers must use one platform mapping. Windows Search uses Ctrl+K and navigation uses Alt+Left/Alt+Right, leaving Ctrl+Left/Right editing semantics intact. Keep Mac Cmd mappings. Windows hides Apple acquisition controls, and `/settings/apple` redirects safely to General.

```ts
expect(windowsBrands).not.toContain('apple');
expect(windowsBrands).toEqual(['google', 'microsoft', 'whatsapp', 'obsidian', 'slack']);
expect(platformShortcutLabel('win32', 'search')).toBe('Ctrl+K');
expect(platformShortcutLabel('win32', 'back')).toBe('Alt+Left');
```

- Delivered in add-windows-development-foundation: 15.1 Write red source/brand action, deep-link, Ctrl-search, Alt-back/forward and editor/overlay exception tests; prove Ctrl+Left/Right still edit text, and add close/restore/taskbar activation coverage plus Mac presentation equivalence.
- Delivered in add-windows-development-foundation: 15.2 Run `npx vitest run tests/windowsPresentation.test.ts` and `npx playwright test e2e/windows-navigation.spec.ts`; observe the old platform assumptions fail.
- Delivered in add-windows-development-foundation: 15.3 Derive presentation from capabilities; qualify OS-specific permission/recovery text and menu roles without redesigning the UI or disabling supported source actions.
- Delivered in add-windows-development-foundation: 15.4 Re-run 15.2 plus existing navigation/Settings tests and Mac checks; commit.

**Verify:** Eight non-Apple sources remain reachable; absent Apple UI cannot be bypassed through IPC; Windows editing/overlay keyboard behavior remains correct.

## 16. Owned Windows helper descendants

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 16. Bound owners: `src/main/workers/utility-client.ts` (UtilityClient); `src/connectors/gmail/gog-process.ts` (defaultSpawn); `src/connectors/whatsapp/wacli-client.ts` (WacliClient, WACLI_COMMANDS, BRIEF_COMMANDS); `src/connectors/slack/slacrawl-client.ts` (SlacrawlClient, SLACRAWL_COMMANDS); `src/main/workers/backfill-client.ts` (backfillProgressDeadlineMs).

**Bound regressions:** `src/main/workers/utility-client.test.ts`, `src/connectors/gmail/gog-process.test.ts`, `src/connectors/slack/slacrawl-client.test.ts`, `src/connectors/whatsapp/wacli-client.test.ts`, `src/main/workers/backfill-client.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10

**Files:** create `src/shared/node/ownedProcess.ts`, `src/shared/node/ownedProcess.test.ts`, `tests/fixtures/owned-process-tree.cjs`; bind actual helper spawn and worker settlement owners identified in task 8. Connector consumers import this shared Node owner, never main. Add a narrowly scoped native process adapter only if the real descendant test requires it.

**Interfaces:** `startOwnedProcess({file,args,cwd,env,signal}) -> {result: Promise<ProcessResult>, terminate: () => Promise<void>}`. Termination settles after all owned descendants exit. Preserve existing progress/turn/deadline ownership; this is a spawn adapter, not a new scheduler.

```ts
await owned.terminate();
expect(await descendantsAlive()).toEqual([]);
expect(observedArgv).toEqual(argsWithQuotesAndUnicode);
expect(unrelatedProcessAlive()).toBe(true);
```

- Delivered in add-windows-development-foundation: 16.1 Write red real Windows child/grandchild tests for cancel, worker crash, quit, late output and inherited handles; include hostile-looking literal argv and a non-owned control process.
- Delivered in add-windows-development-foundation: 16.2 Run `npx vitest run src/shared/node/ownedProcess.test.ts` on Windows; a rejected promise while descendants remain alive must fail.
- Delivered in add-windows-development-foundation: 16.3 Implement Windows containment in the narrow adapter, using a Job Object when needed. If creating a native host, assign a suspended child to a kill-on-close job before resuming, prohibit breakaway and verify nested-job behavior. Never use global taskkill/image-name termination or shell command construction. Retain Darwin behavior.
- Delivered in add-windows-development-foundation: 16.4 Re-run 16.2 plus helper/UtilityClient settlement regressions; confirm no credentials in argv and no leaked processes, then commit.

**Verify:** Exact owned descendant lifetimes, not just parent exit, are proven through actual OS processes.

## 17. Platform/architecture helper lock and safe installer selection

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 21, 22, 23, 31. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 17. Bound owners: `scripts/install-helper.cjs` (resolveArtifact, installOne); `scripts/reader-media-resources.cjs` (installReaderMedia).

**Windows checkpoint:** verified platform selection, immutable cache/worktree copies, journal recovery, Unicode extraction, strict required readiness and59 focused passes/1 existing Mac-only skip. Authenticated hosted helper releases and real two-worktree acceptance remain open. See [validation](../../../docs/validation/windows-media.md).

**Bound regressions:** `tests/installHelper.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 21, 22, 23, 31

**Files:** modify `scripts/install-helper.cjs`, helper locks and `scripts/reader-media-resources.cjs`; create `tests/windowsHelperInstall.test.ts` and an artifact contract fixture under `tests/fixtures/`.

**Interfaces:** `selectArtifact(lock,{platform,arch}) -> Artifact | Unavailable`; `Artifact` carries `version`, `platform`, `arch`, `url` or authenticated release identity, `sha256`, `archive`, `executable` and provenance. Existing Darwin lock formats stay accepted; generated manifests bind all target fields.

```ts
expect(selectArtifact(lock, { platform: 'win32', arch: 'arm64' }).executable).toMatch(/\.exe$/);
expect(promoteCorruptDownload()).toBe(false);
expect(lastVerifiedArtifact.exists()).toBe(true);
```

- Delivered in add-windows-development-foundation: 17.1 Write red target-selection, wrong-arch, empty-hash, corrupted archive, missing auth, interrupted promotion and concurrent-worktree cache tests; include Darwin-format compatibility.
- Delivered in add-windows-development-foundation: 17.2 Run `npx vitest run tests/windowsHelperInstall.test.ts`; observe missing target or validation behavior.
- Delivered in add-windows-development-foundation: 17.3 Extend the one installer/resource owner; select only verified artifacts released by tasks 21-23/31. Keep Mac signature/team checks on Mac, Windows checks on Windows and immutable cache reuse separate from worktree-local installed copies. Required readiness verification must fail even if the legacy best-effort downloader only warns.
- [ ] 17.4 Re-run 17.2 and real warm/cold installs in two owned worktrees; verify last-known-good retention and no copied stores, then commit.

**Verify:** Every installed helper's target/version/hash is proven; absence is truthful and cannot pass full setup.

## 18. Full worktree setup and Codex environment integration

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 11, 12, 13, 14, 17. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 18. Bound owners: `scripts/windows/worktree-setup.cjs` (planWorktreeSetup); `scripts/windows/tooling.cjs` (toolRoot).

**Current worktree verified:** Full native install/build/Node+Electron probes/resources/indexes/skills and Doctor pass. The app-serialized environment, isolated dev action and LF source pins are implemented. Fresh managed-worktree automatic setup/two-worktree acceptance remain open. See [validation](../../../docs/validation/windows-worktrees.md).

**Bound regressions:** `tests/tooling/windows-worktree-setup.test.cjs`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 11, 12, 13, 14, 17

**Files:** extend task 7 setup/doctor; modify `.gitignore`, `docs/WORKTREES.md`; create the actual app-generated `.codex/environments/environment.toml` after checking its schema and `tests/tooling/windows-environment.test.cjs`.

**Interfaces:** Full setup runs `npm ci`, platform preparation/native smoke, required resource verification and current-checkout indexing. Readiness stages remain separate; dev actions allocate an owned profile. A warm rerun skips already-verified immutable tool/resources where possible; `npm ci` still honors its locked reinstall contract and may need the package cache.

```js
assert.equal(full.appReady, true);
assert.equal(full.profileDir.startsWith(ownedRoot), true);
assert.equal(gitIgnored('private-codex-state'), true);
assert.equal(gitIgnored('.codex/environments/environment.toml'), false);
```

- Delivered in add-windows-development-foundation: 18.1 Write red setup sequence/short-circuit, ignored-state allowlist, no-copy, changing-lockfile and two-worktree-profile tests. Test offline cached preparation separately from an unavailable uncached npm artifact; never promise offline success without its cache.
- Delivered in add-windows-development-foundation: 18.2 Run `node --test tests/tooling/windows-worktree-setup.test.cjs tests/tooling/windows-environment.test.cjs`; observe incomplete full mode/config tracking.
- Delivered in add-windows-development-foundation: 18.3 Enable full setup only after required runtime/resources are verified; wire the inspected Codex Windows setup and doctor/check/test/dev actions. Preserve current Mac setup and all ignored private state apart from the one reviewed environment file.
- [ ] 18.4 Re-run 18.2; create a fresh managed worktree through Codex, observe automatic setup, open a new session and verify both MCP indexes, dependencies, isolated dev launch and rerun behavior. Commit.

**Verify:** E2/full development readiness is achieved only when actual setup and runtime checks pass. This task may remain open until required helper/media releases land.

## 19. Windows contained file identity and private-copy lifecycle

**Windows execution:**213 focused assertions,17 build/install tests and5 native runtime/navigation E2E cases pass. See [file-identity evidence](../../../docs/validation/windows-file-identity.md) and its runtime JSON. Mac native validation is deferred under the standing instruction; final37 remains open. Full suite remains red and all failures are inventoried.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 19. Bound owners: `src/main/storage/sourceFileSafety.ts` (openCheckedPath); `src/main/storage/sourceFilePaths.ts` (SourceFileJob); `src/main/storage/sourceFileResolution.ts` (resolveSourceFile); `src/main/storage/sourceFileStore.ts` (fileJobsPort).

**Bound regressions:** `src/main/storage/sourceFileSafety.test.ts`, `src/main/storage/sourceFileNamingFences.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10

**Files:** create `src/shared/node/fileIdentity.ts`, `src/shared/node/fileIdentity.test.ts`; bind `src/main/storage/sourceFileSafety.ts`, `sourceFilePaths.ts`, `sourceFileResolution.ts`, `sourceFileStore.ts` and their existing tests. Both main and Obsidian's connector may consume this shared Node owner without crossing import directions. Add a narrow native adapter only if Node cannot prove the required handle facts.

**Interfaces:** `openContainedFile({root,relativePath,expectedIdentity}) -> Promise<VerifiedFile>`; identity is an opaque platform-tagged volume/file identity plus checked size/mtime. No renderer API gains a path. Preserve exact current owner disposal/stream contracts after indexed reconciliation.

```ts
await expect(openContainedFile(junctionEscape)).rejects.toMatchObject({ code: 'file-unverified' });
expect(await readVerifiedBytes(beforeReplacement)).toEqual(originalBytes);
expect(await originalCopyStillAvailable()).toBe(true);
```

- Delivered in add-windows-development-foundation: 19.1 Write red real NTFS tests for junction/reparse traversal, alternate data streams, drive-relative/UNC/device paths, replaced opened files, access denied, sharing locks and interrupted atomic replacement.
- Delivered in add-windows-development-foundation: 19.2 Run `npx vitest run src/shared/node/fileIdentity.test.ts src/main/storage/sourceFileSafety.test.ts`; observe the exact unproven containment/identity cases.
- Delivered in add-windows-development-foundation: 19.3 Adapt the existing file-safety owner with platform handle verification and bounded retry where safe. Reject unverifiable access rather than trusting mode bits/O_NOFOLLOW. Preserve the last verified copy and avoid reopening an attacker-replaced path after authorization.
- Delivered in add-windows-development-foundation: 19.4 Re-run 19.2, existing source-file tests and Mac no-follow regressions; record the filesystem/OS evidence and commit.

**Verify:** Only contained verified bytes can reach read/export/media owners, and transient Windows locks cannot discard a held verified original.

## 20. Shared Windows-safe filename reservations

**Windows execution:**73 policy/naming assertions and17 additional consumer assertions pass; four actual stored-source repositories retain original bytes/metadata and recover the same reservation after restart. See [filename evidence](../../../docs/validation/windows-file-names.md). Mac native remains deferred, final37 open.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10, 19. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 20. Bound owners: `src/shared/node/sourceFileName.ts` (sourceFileLeaf); `src/main/storage/sourceFileNaming.ts` (namedSourceFile).

**Bound regressions:** `src/shared/node/sourceFileName.test.ts`, `src/main/storage/sourceFileNamingFences.test.ts`, `src/main/storage/sourceFileNamingFormats.test.ts`, `src/main/storage/sourceFileNaming.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10, 19

**Files:** modify `src/shared/node/sourceFileName.ts`, its tests and the existing `src/main/storage/sourceFileNaming.ts`/fence/format tests.

**Interfaces:** Extend the one shared naming policy with target filesystem rules; preserve original source filename metadata and durable reservation identity. A local reserved name may differ from the source name, never the stored source bytes.

```ts
expect(localName('CON.txt', 'win32')).not.toBe('CON.txt');
expect(reserve('Photo.PNG').localName.toLowerCase()).not.toBe(reserve('photo.png').localName.toLowerCase());
expect(originalMetadata.filename).toBe('CON.txt');
```

- Delivered in add-windows-development-foundation: 20.1 Add red reserved device name, trailing-dot/space, colon/ADS, Unicode, length and case-insensitive collision tests, including restart/retry reusing the same reservation.
- Delivered in add-windows-development-foundation: 20.2 Run `npx vitest run src/shared/node/sourceFileName.test.ts src/main/storage/sourceFileNamingFences.test.ts src/main/storage/sourceFileNamingFormats.test.ts`; observe Windows naming failures.
- Delivered in add-windows-development-foundation: 20.3 Add Windows rules to existing naming/reservation owners; keep Mac behavior and original metadata/bytes. Do not introduce an independent filename sanitizer or rekey records.
- Delivered in add-windows-development-foundation: 20.4 Re-run 20.2 and source file naming tests on both platforms; commit.

**Verify:** Local copies are legal and non-colliding on Windows while source identity/metadata remains unchanged.

## 21. Required Windows gog artifact

**Windows execution:** exact published ARM64 executable verified/staged; actual native schema and policy barriers plus130 regressions pass. See [gog evidence](../../../docs/validation/windows-gog.md). Task17 owns required platform-aware installation; live25/35 and Mac native/final37 remain open.

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10, 16. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 21. Bound owners: `src/connectors/gmail/gog-client.ts` (GOG_ENABLED_COMMANDS, GogGmailClient, GOG_ENABLED_COMMANDS); `src/connectors/gmail/gog-process.ts` (defaultSpawn); `src/connectors/gmail/gog-writer.ts` (GogGmailWriter).

**Bound regressions:** `src/connectors/gmail/gog-contract.test.ts`, `src/connectors/gmail/gog-writer.test.ts`, `src/connectors/gmail/gog-client.test.ts`, `src/connectors/gmail/gog-process.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10, 16

**Files:** `gog.lock.json`, new `tests/windowsGogContract.test.ts`; source/build recipe and actual upstream/fork paths must be recorded in task 8 readiness before external-repository work.

**Interfaces:** Preserve the pinned gog command allowlists, read-only flags, writer stdin/HTML/MIME contract and env-token handling. Artifact output is `win32-arm64` with a verified version/revision/hash and actual executable command schema.

```ts
expect(gogReadFlags).toEqual(expect.arrayContaining(['--readonly', '--gmail-no-send']));
expect(writerPayload.transport).toBe('stdin');
expect(probedCommands.missingRequired).toEqual([]);
```

- Delivered in add-windows-development-foundation: 21.1 Write red command/schema and packaging contract tests for the exact read/writer operations already used by Gmail; verify no token/body in argv/log capture.
- Delivered in add-windows-development-foundation: 21.2 Run `npx vitest run tests/windowsGogContract.test.ts`; absent Windows binary/schema is a real failing prerequisite, not a mock success.
- Delivered in add-windows-development-foundation: 21.3 Build or obtain a provenance-verified compatible Windows ARM64 artifact from the exact inspected revision; patch the same helper only if necessary with its own tests/review. Add reproducible recipe and real checksum to the app lock after release. Do not replace the Gmail client or add a credential store.
- Delivered in add-windows-development-foundation: 21.4 Re-run 21.2 against actual Windows exe and existing Mac gog contract checks; record helper release/build evidence and commit app lock integration.

**Verify:** Native Windows helper supports the full existing Gmail read/compose command contract.

## 22. Required Brief wacli Windows fork release

**Updated native inputs:**397 exact Git blobs exported/verified, pinned native Go1.27.1 and LLVM/MinGW20261006 UCRT installed from checked archives, actual ARM64 CGO compile/run passed. Task22 native implementation, owned-store/protocol checks and published release installation are verified; final37 cold/stress and deferred Mac acceptance remain open. Exact fork source reveals signed64 file-ID fields; full Windows identity-range compatibility is being verified here rather than inferred from fixtures.

**Indexed activation: verified native inputs; remaining final acceptance is recorded separately.** Prerequisites: tasks 16. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 22. Bound owners: `src/connectors/whatsapp/wacli-client.ts` (WacliClient, WACLI_COMMANDS, BRIEF_COMMANDS); `src/connectors/whatsapp/schema.ts` (WACLI_SCHEMA_VERSION); `src/connectors/whatsapp/send-protocol.ts` (goJSONStringify).

**Bound regressions:** `src/connectors/whatsapp/eraseContract.test.ts`, `src/connectors/whatsapp/wacli-client.test.ts`, `src/connectors/whatsapp/schema.test.ts`. These supplement the explicit new red tests below.

**Native checkpoint:** source, compiler, recipe, executable, owned-store contracts and app regressions are verified. The approved private Windows prerelease is published; authenticated cold/warm installation and all nine uploaded/downloaded assets are verified. Mac native and final37 cold/stress checks remain open. See [evidence](../../../docs/validation/windows-wacli.md).

**Files:** `wacli.lock.json`, `tests/windowsWacliContract.test.ts`; helper source/test paths and revision resolved in task 8.

**Interfaces:** Preserve Brief fork extensions for linked store, message/files, recipient/quote/mention/group validation, immutable send observations, recovery, logout and erase-message. Source evidence still requires exact native confirmation.

```ts
expect(contract.requiredCommandsMissing).toEqual([]);
expect(recoveryProbe.dispatchCount).toBe(0);
expect(eraseProbe.remainingTargetRows).toBe(0);
```

- Delivered in add-windows-development-foundation: 22.1 Write red schema/command and owned test-store erase/recovery coverage for every current Brief extension; use test data, never a real linked store.
- Delivered in add-windows-development-foundation: 22.2 Run `npx vitest run tests/windowsWacliContract.test.ts`; record absent artifact or missing fork command failure.
- Delivered in add-windows-development-foundation: 22.3 Implement/build the exact Brief fork on ARM64 Windows, including SQLite/toolchain requirements and owned process cancellation. Preserve store/journal semantics; release verified artifact with reproducible recipe and update the lock. Do not substitute upstream wacli lacking Brief extensions.
- Delivered in add-windows-development-foundation: 22.4 Re-run 22.2 against the real executable and Mac fork regressions; record artifact and helper-source tests, then commit integration.

**Verify:** The full helper contract and local erase/recovery semantics work on Windows before WhatsApp acceptance.

**Verified fork inputs:** `3aeaf6ae1a55f8b58b340b6eb2f785b1333ac649`; Inspected .goreleaser.yaml: CGO_ENABLED=1, sqlite_fts5, -trimpath, main.version/releaseLinkerSetting, ./cmd/wacli for Darwin. .goreleaser-linux-windows.yaml uses x86_64-w64-mingw32-gcc for Windows amd64 only. package.json pins pnpm 12.5.1 and test:go/test:fts/test:windows-lock/test:cgo-required/test:docs; The fork minimum remains Go1.27.1; the verified Windows recipe uses Go1.27.3 and native LLVM/UCRT with explicit external linking. Exact remote paths/blob IDs and required source tests are in the helper record.

**Hosted checkpoint:** [Windows prerelease](https://github.com/mmarco/wacli/releases/tag/brief-v0.19.0.5-windows-arm64-70bbdb0e), all nine assets verified after upload and fresh authenticated download; empty owned-cache installation and warm reuse pass. Mac native validation remains deferred.

## 23. Required Brief slacrawl Windows fork release

**Native input activation: ready.** Prerequisites: tasks 16. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 23. Bound owners: `src/connectors/slack/slacrawl-client.ts` (SlacrawlClient, SLACRAWL_COMMANDS); `src/connectors/slack/schema.ts` (SLACRAWL_SCHEMA_VERSION).

**Bound regressions:** `src/connectors/slack/eraseContract.test.ts`, `src/connectors/slack/slacrawl-client.test.ts`, `src/connectors/slack/schema.test.ts`. These supplement the explicit new red tests below.

**Native checkpoint:** exact304-blob source and317-file patched tree, native ARM64 executable, reproducible pure-Go recipe, complete app command flags, owned-store erasure/subsecond identities and read-only uncertain-send lookup verified. The private Windows prerelease is published, all nine assets passed authenticated download/hash verification, and fresh owned-cache installation plus warm reuse passed;23.3 is complete. SHA-256 pins and no asset replacement are the trust anchor; server-side immutability is not claimed. Mac native and final37 gates remain open. See [evidence](../../../docs/validation/windows-slacrawl.md).

**Files:** `slacrawl.lock.json`, `tests/windowsSlacrawlContract.test.ts`; private fork source/build/test paths resolved in task 8.

**Interfaces:** Preserve auth-test, catalogs/profiles/mentions, selected acquisition/files, supported text writes, status/recovery, own-session sign-out and Brief erase extensions. Credentials enter only the existing helper env contract.

```ts
expect(contract.requiredCommandsMissing).toEqual([]);
expect(unknownSend.recoveryDispatched).toBe(false);
expect(eraseProbe.targetContentFound).toBe(false);
```

- Delivered in add-windows-development-foundation: 23.1 Write red complete command/schema, subsecond message identity, owned store erase and unknown-send recovery checks; include private release authentication failure diagnostics.
- Delivered in add-windows-development-foundation: 23.2 Run `npx vitest run tests/windowsSlacrawlContract.test.ts`; the source is readable through the connected GitHub app; absent Windows inputs/artifact remain named blockers.
- Delivered in add-windows-development-foundation: 23.3 Build/test the exact Brief fork for ARM64 Windows and release pinned assets with reproducible recipes; keep acquired profiles/mentions/erasure semantics and no bot/new API auth path. Update the app lock only with real release metadata.
- Delivered in add-windows-development-foundation: 23.4 Re-run 23.2 against the actual exe and Mac fork regression checks; record the helper release and commit integration.

**Verify:** No Brief-specific command or recovery/erase behavior is lost in the Windows helper.

**Verified fork inputs:** `c375da3b112c363926398d50ce485e506c829632`; Inspected scripts/brief-release.sh: CGO_ENABLED=0, GOWORK=off, -trimpath, -s -w, internal/cli.version, ./cmd/slacrawl, GOOS=darwin/GOARCH arm64+amd64 then lipo/codesign. Makefile test is GOWORK=off go test -count=1 ./...; .goreleaser.yml lists linux/darwin only. The fork minimum remains Go1.27.1; the native Windows Go1.27.3 recipe and exact patched artifact are verified. The approved private Windows prerelease is published with verified SHA pins; server-side immutability is not claimed. Exact remote paths/blob IDs and required source tests are in the helper record.

## 24. Portable provider helper fixtures

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 10. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 24. Bound owners: `seeds/gog-fixture/gog-stub.sh` (emit); `seeds/wacli-fixture/wacli-stub.mjs` (code); `seeds/slacrawl-fixture/slacrawl-stub.mjs` (code); `src/main/devFixturePort.ts` (installDevFixtures).

**Bound regressions:** `src/connectors/gmail/gog-client.test.ts`, `seeds/gog-fixture/gog-stub.sh`, `seeds/wacli-fixture/wacli-stub.mjs`, `seeds/slacrawl-fixture/slacrawl-stub.mjs`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10

**Files:** create `tests/fixtures/helper-launch.cjs`, `tests/helperFixturePlatform.test.ts`; bind the existing `seeds/{gog,wacli,slacrawl}-fixture/` stubs and corresponding source-test launcher owners after indexed reference checks.

**Interfaces:** Fixture launch returns `{file: process.execPath,args:[fixtureEntry,...providerArgs],env}` on Windows while retaining exact stdout framing, exit codes and captured provider schemas. This is test/development fixture transport, never a new source mode or provider command.

```ts
expect(parsedWindowsOutput).toEqual(parsedMacGoldenOutput);
expect(launch.shell).toBe(false);
expect(newGoogleCalendarFixtureFlag).toBeUndefined();
```

- Delivered in add-windows-development-foundation: 24.1 Write red line framing, partial chunk, EOF/cancel, argv, error-code and schema golden comparisons for the supported existing fixtures.
- Delivered in add-windows-development-foundation: 24.2 Run `npx vitest run tests/helperFixturePlatform.test.ts` plus the fixture parser tests found in task 8; observe platform fixture launch failures.
- [ ] 24.3 Port shell-only fixture execution to Node adapters where needed, checking references before replacement and retaining captured schemas. Do not add Calendar/Contacts/Drive production fixture switches or turn helper fixtures into a product demo mode.
- [ ] 24.4 Re-run 24.2 on both platforms and targeted Gmail/Slack/WhatsApp E2E suites; commit.

**Verify:** Existing fixture contracts behave identically without requiring Windows Bash to impersonate provider binaries.

## 25. Google source sign-in, reads and account lifecycle

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 9, 13, 14, 19, 21. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 25. Bound owners: `src/main/google/googleConnection.ts` (GoogleConnection); `src/connectors/google-calendar/source-connector.ts` (GoogleCalendarSourceConnector); `src/connectors/google-contacts/source-connector.ts` (GoogleContactsSourceConnector); `src/connectors/google-contacts/groups-client.ts` (record); `src/connectors/google-drive/api-client.ts` (GoogleDriveClient); `src/main/google/googleDrivePreview.ts` (sameOwner).

**Bound regressions:** `src/connectors/gmail/auth.test.ts`, `src/connectors/google-calendar/source-connector.test.ts`, `src/connectors/google-contacts/source-connector.test.ts`, `src/connectors/google-contacts/groups-client.test.ts`, `src/connectors/google-drive/api-client.test.ts`, `src/main/google/googleDrivePreview.test.ts`, `src/main/google/googleConnection.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 9, 13, 14, 19, 21

**Files:** extend existing Google auth/connection/calendar/contact/drive tests selected through task 8; create `e2e/windows-google-sources.spec.ts` for fixture-supported flow boundaries only; adapt existing `e2e/qa-real-google-{calendar,contacts,drive}.spec.ts` through task 13's launch port.

**Interfaces:** Preserve current PKCE loopback, all-four-source scope request/loss guard, account verification and refresh fencing; reuse existing Google source ports and source envelopes. No new API or fixture flag.

```ts
expect(refreshForWrongAccount.committed).toBe(false);
expect(cancelledOAuth.lateResultSaved).toBe(false);
expect(allDayResult.date).toBe(providerDate);
expect(drivePreview.persistedBytes).toBe(0);
```

- [ ] 25.1 Add red Windows callback/cancel, multi-account fencing, scope-loss, Calendar date/zone, Contacts Group completion and Drive preview/temp behavior cases to the verified existing owners.
- [ ] 25.2 Run `npx vitest run src/connectors/gmail/auth.test.ts src/connectors/google-calendar/source-connector.test.ts src/connectors/google-contacts/source-connector.test.ts src/connectors/google-contacts/groups-client.test.ts src/connectors/google-drive/api-client.test.ts src/main/google/googleDrivePreview.test.ts` and `npx playwright test e2e/windows-google-sources.spec.ts`; identify actual Windows failures without inventing provider fixtures. Task 8 may add verified owner tests, not silently replace this coverage.
- [ ] 25.3 Adapt only OS-sensitive browser/loopback/file/lifecycle seams. Keep calendars/contacts/Drive behavior, source-owned membership and metadata-only Drive policy unchanged.
- [ ] 25.4 Re-run 25.2, then separately authorized existing real Google specs on isolated profiles; record sign-in participation or outstanding account/API prerequisites. Commit.

**Verify:** All four Google source scope/account rules remain intact; live Calendar/Contacts/Drive acceptance is not inferred from mocked responses.

## 26. Gmail formatted compose and durable sends on Windows

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 25, 20. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 26. Bound owners: `src/connectors/gmail/gog-writer.ts` (GogGmailWriter); `src/main/emailCompose/service.ts` (EmailComposeService); `src/main/emailCompose/send.ts` (EmailSendCoordinator).

**Bound regressions:** `e2e/qa-real-gmail.spec.ts`, `e2e/qa-real-gmail-compose.spec.ts`, `src/connectors/gmail/gog-process.test.ts`, `src/connectors/gmail/gog-writer.test.ts`, `src/main/emailCompose/service.test.ts`, `src/main/emailCompose/send.test.ts`, `src/main/emailCompose/retention.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 25, 20

**Files:** bind existing `src/connectors/gmail/{gog-process,gog-writer}.ts`, compose owners/tests, `e2e/qa-real-gmail.spec.ts`, `e2e/qa-real-gmail-compose.spec.ts`; create `e2e/windows-gmail-compose.spec.ts`.

**Interfaces:** Preserve existing provider adapter, main-owned composition, revision/lease checks, D10 read hold, HTML/text/attachment serialization, five-second Undo and uncertain outcomes. Consume tasks 16, 19-21 and 24.

```ts
expect(readLease.activeDuringWrite).toBe(true);
expect(afterLostSendReply.dispatchCount).toBe(1);
expect(restartRecovery.dispatchCount).toBe(0);
expect(conflict.providerDraftChanged).toBe(false);
```

- [ ] 26.1 Add red Windows helper spawn/path, MIME/files, formatted draft readback, external edit, Undo, lost reply/restart and Keep/Delete tests using existing Gmail fixture semantics.
- [ ] 26.2 Run `npx vitest run src/connectors/gmail/gog-process.test.ts src/connectors/gmail/gog-writer.test.ts src/main/emailCompose/service.test.ts src/main/emailCompose/send.test.ts src/main/emailCompose/retention.test.ts` and `npx playwright test e2e/windows-gmail-compose.spec.ts`; observe Windows-specific failures.
- [ ] 26.3 Fix narrow spawn/file/lease seams through existing owners; do not replace the gog transport or broaden writes. Only exact acquired provider data enters ordinary Sent evidence.
- [ ] 26.4 Re-run 26.2 and authorized existing live Gmail read/compose checks on isolated profiles; unapproved sends remain open. Record results and commit.

**Verify:** Full read/compose behavior works through the actual Windows helper, with no automatic duplicate dispatch.

## 27. Outlook sign-in, Graph reads and formatted compose

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 9, 13, 14, 19, 20. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 27. Bound owners: `src/main/microsoft/msalAuth.ts` (createMsalAuth); `src/main/microsoft/credentialStore.ts` (path); `src/connectors/outlook-mail/graph-client.ts` (isAllowedGraphRequest); `src/connectors/outlook-mail/graph-writer.ts` (isAllowedGraphWrite); `src/main/emailCompose/send.ts` (EmailSendCoordinator).

**Bound regressions:** `e2e/qa-real-outlook-mail.spec.ts`, `src/main/microsoft/msalAuth.test.ts`, `src/main/microsoft/credentialStore.test.ts`, `src/connectors/outlook-mail/graph-client.test.ts`, `src/connectors/outlook-mail/graph-writer.test.ts`, `src/main/emailCompose/service.test.ts`, `src/main/emailCompose/send.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 9, 13, 14, 19, 20

**Files:** bind existing Microsoft/MSAL/Graph and neutral compose tests; create `e2e/windows-outlook-compose.spec.ts`; adapt `e2e/qa-real-outlook-mail.spec.ts` through the platform launcher.

**Interfaces:** Preserve consumer/work tenant identity, separate Mail.Read versus writing consent, admin-approval states, main-only refresh tokens, guarded GET acquisition and separate write adapter.

```ts
expect(writeDenied.readsStillEnabled).toBe(true);
expect(wrongTenant.commitCount).toBe(0);
expect(afterUnknownSend.automaticDispatches).toBe(0);
```

- [ ] 27.1 Write red Windows system-browser/loopback/cancel, tenant mixup, permission denied/admin approval, formatted draft conflict, attachment lock and send-recovery tests.
- [ ] 27.2 Run `npx vitest run src/main/microsoft/msalAuth.test.ts src/main/microsoft/credentialStore.test.ts src/connectors/outlook-mail/graph-client.test.ts src/connectors/outlook-mail/graph-writer.test.ts src/main/emailCompose/service.test.ts src/main/emailCompose/send.test.ts` and `npx playwright test e2e/windows-outlook-compose.spec.ts`; observe targeted failures.
- [ ] 27.3 Adapt platform-sensitive existing owners only; retain SDK containment, consent and account fences, rich draft fidelity and explicit Send rules.
- [ ] 27.4 Re-run 27.2 and authorized real Outlook checks; record missing Entra registration/admin approval as explicit external prerequisites. Commit.

**Verify:** Outlook parity includes reads and separately granted writes; missing tenant access cannot be called a successful live acceptance.

## 28. Slack and WhatsApp full app-level parity

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 13, 14, 16, 17. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 28. Bound owners: `src/main/sources/slack/sending.ts` (createSlackSending); `src/main/sources/whatsapp/sending.ts` (createWhatsappSending); `src/main/workers/slackSendWorker.ts` (runSlackSendWorker); `src/main/workers/whatsappSendWorker.ts` (runWhatsappSendWorker); `src/db/slack/slackSendAttempts.ts` (attemptFromRow); `src/db/whatsapp/whatsappSendAttempts.ts` (digest).

**Bound regressions:** `src/main/sources/slack/sending.test.ts`, `src/main/sources/whatsapp/sending.test.ts`, `src/connectors/slack/store-reader.test.ts`, `src/connectors/whatsapp/store-reader.test.ts`, `src/connectors/whatsapp/whatsappSendProtocol.test.ts`, `src/db/slack/slackSendAttempts.test.ts`, `src/db/whatsapp/whatsappSendAttempts.test.ts`, `src/main/workers/slackSendWorker.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 13, 14, 16, 17

**Files:** create `e2e/windows-messaging-parity.spec.ts`; extend existing Slack/WhatsApp source, Chat/send/recovery/retention tests and real-source specs through task 13. Task 8 binds exact source/worker/store paths.

**Interfaces:** Consume verified Windows helper artifacts, owned process/files and existing app contracts. No new Slack send kinds or WhatsApp scope. Keep 50-row acquisition/recovery bounds and existing smaller UI bounds where specified; do not replace native thread/quote semantics.

```ts
expect(unknownAttempt.autoRetryCount).toBe(0);
expect(disconnect.helperChildrenAlive).toEqual([]);
expect(kept.verifiedReceiptsMirrored).toBe(true);
expect(erased.helperTargetReadable).toBe(false);
```

- [ ] 28.1 Write red Windows Slack embedded/session sign-in, catalog/Threads/files/sends and WhatsApp link/quote/mention/file/approved recipient/group tests; include uncertain restart, account-store replacement, Keep/Delete/erase and quit settlement.
- [ ] 28.2 Run `npx vitest run src/main/sources/slack/sending.test.ts src/main/sources/whatsapp/sending.test.ts src/connectors/slack/store-reader.test.ts src/connectors/whatsapp/store-reader.test.ts src/connectors/whatsapp/whatsappSendProtocol.test.ts src/db/slack/slackSendAttempts.test.ts src/db/whatsapp/whatsappSendAttempts.test.ts` and `npx playwright test e2e/windows-messaging-parity.spec.ts`; observe platform differences with existing fixtures.
- [ ] 28.3 Adapt narrow source/store/spawn/credential seams; preserve main-worker fences, exact confirmations and private attempts. Ensure delete helper jobs and durable receipts keep their existing semantics under Windows locks.
- [ ] 28.4 Re-run 28.2 and the authorized real Slack/WhatsApp read/recovery/send cases using owned profiles/stores and exact recipient approval. Record any unperformed linking/group/send cases as outstanding; commit.

**Verify:** Both helper-backed messaging sources retain their complete current behavior and documented limits, not merely history import.

## 29. Windows Search, vector retrieval, Ask and embeddings

**Indexed activation (60122b2b): blocked.** Prerequisites: tasks 11, 13, 14. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 29. Bound owners: `src/llm/askRoute.ts` (resolveAskRoute); `src/ask/runner.ts` (runToolLoop); `src/ask/backends/registry.ts` (createAskBackend); `src/db/rag/search.ts` (rrfScore); `src/main/localEmbedding.ts` (LocalEmbedding); `src/llm/providers/llamacpp.ts` (loopbackBaseUrl).

**Bound regressions:** `e2e/qa-real-basic-search.spec.ts`, `src/llm/askRoute.test.ts`, `src/ask/runner.test.ts`, `src/ask/backends/backends.test.ts`, `src/db/rag/scopedSearch.test.ts`, `src/main/localEmbedding.test.ts`, `src/llm/providers/llamacpp.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 11, 13, 14 Actual user-run ARM64 Bonsai model/server and embedding runtime compatibility are unverified. Brief must not install/start them implicitly.

**Files:** create `e2e/windows-search-ask.spec.ts`; bind existing embedding setup/local-server/Ask-route/tool-loop tests, `e2e/qa-real-basic-search.spec.ts`, `qa-real-llm.spec.ts`, `qa-real-tool-ask.spec.ts`; update platform copy through existing owners.

**Interfaces:** Preserve existing backend/model defaults, loopback-only local URLs, independent cloud keys, Nomic embedding contract, vector index and nine read-only MCP tools. A compatibility report records actual Windows runtime/server/model versions and architecture; it does not install/start models implicitly.

```ts
expect(vectorLookup.usedExtension).toBe(true);
expect(missingLlmApiKey.route).toMatchObject({ provider: 'local', reason: 'no-key' });
expect(remoteLocalUrl.networkRequests).toBe(0);
expect(cancelledAnswer.extraToolCalls).toBe(0);
```

- [ ] 29.1 Write red Windows local-server status/copy, explicit embedding setup, actual vector query, tool/citation/branch persistence, streaming cancellation and missing-key/remote-host cases.
- [ ] 29.2 Run `npx vitest run src/llm/askRoute.test.ts src/ask/runner.test.ts src/ask/backends/backends.test.ts src/db/rag/scopedSearch.test.ts src/main/localEmbedding.test.ts` and `npx playwright test e2e/windows-search-ask.spec.ts`; observe genuine platform or runtime failures.
- [ ] 29.3 Adapt OS-sensitive setup/browser/process/copy seams and prove a compatible user-run Windows Bonsai server/model and embedding runtime. Do not change backend defaults, silently route to another provider or mark FTS-only Search as vector parity.
- [ ] 29.4 Re-run 29.2, authorized Tier 1/cloud and real basic/local tool-driven Ask checks; record actual ARM64 model/runtime compatibility or a named blocker. Commit.

**Verify:** All three Ask backends and real vectors work; a ready health endpoint or fixture model alone is insufficient for local-model acceptance.

## 30. Obsidian vault identity, placeholder and media-in-place parity

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 9, 13, 19, 20. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 30. Bound owners: `src/connectors/obsidian/fs.ts` (fsErrorCode); `src/connectors/obsidian/walk.ts` (walkVault); `src/connectors/obsidian/source-connector.ts` (ObsidianSourceConnector); `src/main/sources/obsidian/module.ts` (createObsidianSource); `src/main/media/contentMedia.ts` (createContentMedia).

**Bound regressions:** `e2e/qa-real-obsidian.spec.ts`, `src/connectors/obsidian/walk.test.ts`, `src/connectors/obsidian/source-connector.test.ts`, `src/main/media/obsidianContentMedia.test.ts`, `src/main/sources/obsidian/module.test.ts`, `src/main/media/contentMedia.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 9, 13, 19, 20

**Files:** extend `src/connectors/obsidian/fs.ts`/existing tests and main vault/media owners verified in task 8; create `e2e/windows-obsidian.spec.ts`; adapt `e2e/qa-real-obsidian.spec.ts` with its existing authorization rules.

**Interfaces:** Consume task 19's file identity/containment and existing ObsidianFs port. Preserve account/note keys, read-only acquisition, stable note identity and explicit replaced-vault Reimport.

```ts
expect(caseRename.noteId).toBe(originalNoteId);
expect(replacedVault.readCount).toBe(0);
expect(placeholder.hydrationAttempts).toBe(0);
expect(vaultWriteSpy.calls).toEqual([]);
```

- [ ] 30.1 Write red Windows native picker, case-insensitive overlap, moved/replaced directory, note rename, junction/media escape, access denied and unhydrated cloud-placeholder cases.
- [ ] 30.2 Run `npx vitest run src/connectors/obsidian/walk.test.ts src/connectors/obsidian/source-connector.test.ts src/main/media/obsidianContentMedia.test.ts` and `npx playwright test e2e/windows-obsidian.spec.ts`; observe OS-specific identity/picker failures.
- [ ] 30.3 Adapt existing fs/picker/open/reveal owners through the shared Windows adapter; keep note bodies and embeds read in place, no private copies or implicit hydration, and no removal proof from inaccessible walks.
- [ ] 30.4 Re-run 30.2 plus an authorized real-vault read-only check and owned fixture-copy edit/move checks; preserve vault bytes and commit.

**Verify:** Stable identity and containment are proven on NTFS; no write to the user's vault or duplicate imports from a case-only rename.

## 31. Locked Windows ARM64 media resources

**Windows implementation accepted:** native artifact/conversion/provenance work is committed in c305728f. Mac native validation is deferred under the standing user instruction; final task37 remains required.

**Windows checkpoint:** two independent exact ARM64 converter builds,16 owned format probes,409 PDF.js files and complete notices verified;423-file immutable bundle promoted through the shared resource owner. Mac conversion validation remains deferred to task37. See [validation](../../../docs/validation/windows-media.md).

**Bound regressions:** `src/main/media/media-av.test.ts`, `e2e/reader-media-formats.spec.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 10 Existing media recipe requires Darwin clang 2100.0.123.102, SDK 26.4.1, xcrun and Mach-O normalization. Windows FFmpeg/libvpx/opus/pkgconf compiler recipe and required codec evidence are unverified; do not relabel Mac outputs.

**Files:** `reader-media.lock.json`, `scripts/reader-media-resources.cjs`, new `resources/reader-media-recipes/windows-arm64.md`, `tests/windowsMediaResources.test.ts`; retain existing PDF.js/font/notice locks.

**Interfaces:** Produce Windows FFmpeg/ffprobe artifacts through the existing resource owner for task 17 to consume later and an exactly reproducible source/toolchain recipe. Preserve current network-disabled, non-GPL/nonfree policy and required decoders; no VideoToolbox flags on Windows.

```ts
expect(binary.machine).toBe('arm64');
expect(ffmpegCapabilities.networkEnabled).toBe(false);
expect(resourceReport.requiredDecodersMissing).toEqual([]);
```

- Delivered in add-windows-development-foundation: 31.1 Write red artifact/arch/flags/codec/notice checks and real conversion smoke using existing owned media fixtures.
- Delivered in add-windows-development-foundation: 31.2 Run `npx vitest run tests/windowsMediaResources.test.ts`; missing artifact or decoder is the intended failure.
- Delivered in add-windows-development-foundation: 31.3 Build/verify Windows resources with pinned sources/compiler/dependencies, record exact hashes and complete notices, and stage/promote through the existing resource owner. Retain complete PDF.js/fonts and Mac recipes.
- Delivered in add-windows-development-foundation: 31.4 Re-run 31.2 and bounded real conversion probes on Windows ARM64 and Mac; record provenance and commit.

**Verify:** Required media operations work from locked artifacts; an ffmpeg version string alone cannot pass.

## 32. Reader media grants, conversion cancellation and PDF windows

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 13, 19, 20, 31. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 32. Bound owners: `src/main/media/media-pipeline.ts` (MediaPipeline); `src/main/media/media-av.ts` (nativeMediaProcess); `src/main/media/media-cache.ts` (MediaCache); `src/main/media/sourceMediaProtocol.ts` (mediaOwner); `src/main/media/pdf-viewer.ts` (PdfViewer); `src/main/workers/media-client.ts` (MediaClient).

**Bound regressions:** `src/main/media/media-pipeline.test.ts`, `src/main/media/media-av.test.ts`, `src/main/media/media-cache.test.ts`, `src/main/media/sourceMediaProtocol.test.ts`, `src/main/media/pdf-viewer.test.ts`, `src/main/workers/media-client.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 13, 19, 20, 31

**Files:** create `e2e/windows-reader-media.spec.ts`; bind existing `src/main/media/`, media worker, PDF window and source grant tests located in task 8.

**Interfaces:** Preserve opaque `brief-media` grants, verified ID-only file requests, trusted-frame ownership, bounded cache/thumbnail/conversion and separate PDF sandbox. Consume tasks 19-20 and 31.

```ts
expect(frozenAsk.suppliedMediaUrl).toBe(false);
expect(afterPurge.oldGrantReadable).toBe(false);
expect(cancelledConversion.liveChildren).toEqual([]);
expect(lockedReplacement.previousVerifiedOutputAvailable).toBe(true);
```

- [ ] 32.1 Write red Windows image/AV/HEIF/TIFF/SVG/PDF coverage, cache sharing locks, thumbnail bounds, source retention, Delete from Brief revocation and late conversion/closed-reader replies.
- [ ] 32.2 Run `npx vitest run src/main/media/media-pipeline.test.ts src/main/media/media-av.test.ts src/main/media/media-cache.test.ts src/main/media/sourceMediaProtocol.test.ts src/main/media/pdf-viewer.test.ts src/main/workers/media-client.test.ts` and `npx playwright test e2e/windows-reader-media.spec.ts`; observe platform decoder/closure/resource failures.
- [ ] 32.3 Fix only the existing resource/file/decoder/worker owners; retain YARL/Plyr/PDF.js UI and policy, original bytes, no new acquisition from media hooks and separate inert Ask copies.
- [ ] 32.4 Re-run 32.2 plus Mac media regressions; verify file handles and converters close before cleanup/quit, then commit.

**Verify:** Real authorized local media works and revoked/closed readers cannot retain or resurrect resources.

## 33. App-wide reading, Contacts, Chat and retention regression matrix

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 9, 13, 25, 26, 27, 28, 29, 30, 32. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 33. Bound owners: `src/main/workers/readerLanes.ts` (ReaderLanes); `src/main/workers/reader-client.ts` (ReaderClient); `src/db/source/sourceRetention.ts` (ids); `src/db/ask/sourceEvidence.ts` (deletedRecordSegment); `src/db/inbox/inboxRetention.ts` (removeInboxAccountState).

**Bound regressions:** `src/main/workers/readerLanes.test.ts`, `src/main/workers/readerScopeReads.test.ts`, `src/db/source/sourceRetention.test.ts`, `src/db/ask/sourceEvidence.test.ts`, `src/db/inbox/inboxRetention.test.ts`, `src/db/contacts/contactConsolidationRetention.test.ts`, `src/main/workers/reader-client.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 9, 13, 25, 26, 27, 28, 29, 30, 32

**Files:** create `e2e/windows-app-parity.spec.ts`; extend existing source lifecycle, reader lane, Contacts/attention, Inbox/Chat/navigation suites selected in task 8.

**Interfaces:** Preserve current ReaderPort request catalog/lanes, account generations, Contact naming/Unknown Never rules, bounded paging/anchors, Chat/Threads relevance, favorites and frozen evidence. No new platform-specific data schema.

```ts
expect(backgroundCrash.foregroundRequestSettled).toBe(false);
expect(afterBack.anchorRecordId).toBe(beforeNavigation.anchorRecordId);
expect(deletedFromBrief.searchHits).toEqual([]);
expect(deletedAtSource.retainedEvidenceReadable).toBe(true);
```

- [ ] 33.1 Add Windows real worker-crash/lane fairness, resume clock, paging/back anchors, outgoing/unread/favorites, Contact identity/Groups and source Keep/Delete/record-purge cases using existing fixture coverage.
- [ ] 33.2 Run `npx vitest run src/main/workers/readerLanes.test.ts src/main/workers/readerScopeReads.test.ts src/db/source/sourceRetention.test.ts src/db/ask/sourceEvidence.test.ts src/db/inbox/inboxRetention.test.ts src/db/contacts/contactConsolidationRetention.test.ts` and `npx playwright test e2e/windows-app-parity.spec.ts`; record any platform-specific failures and add the indexed navigation/Chat owner tests from task 8.
- [ ] 33.3 Repair only verified platform seams, preserving all existing owners and no display SQL on main; do not weaken counts, bounds, source eligibility or attention semantics to pass tests.
- [ ] 33.4 Re-run 33.2 and required read-latency tests on a quiet machine if affected, then commit.

**Verify:** Full app-wide parity is demonstrated independently of individual source sign-in tests.

## 34. ARM64 unpacked package and per-user installer

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 11, 12, 17, 32, 33. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 34. Bound owners: `electron-builder.yml` (appId); `scripts/native-bindings.cjs` (BINDINGS); `scripts/reader-media-resources.cjs` (installReaderMedia).

**Bound regressions:** `tests/installHelper.test.ts`, `tests/nativeBindings.test.ts`, `electron-builder.yml`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 11, 12, 17, 32, 33

**Files:** modify `electron-builder.yml`, `package.json`, relevant resource locks; create `tests/windowsPackaging.test.ts`, `e2e/windows-packaged-smoke.spec.ts` and a packaging resource manifest under `resources/`.

**Interfaces:** Add `package:win:arm64` for a local, publish-disabled ARM64 build and `package:win:arm64:dir` for unpacked staging. Use separate target output directories, platform-specific extraResources, correct native addon/vector unpacking and stable app identity. Do not introduce CI/updater/signing purchases.

```ts
expect(packageManifest.appleResources).toEqual([]);
expect(packageManifest.requiredWindowsResourcesMissing).toEqual([]);
expect(packagedSmoke.developerPathRequired).toBe(false);
```

- [ ] 34.1 Write red platform resource selection, ASAR/native/DLL load and no-developer-PATH smoke tests; add install-over-update/profile-preservation and uninstall-does-not-purge assertions.
- [ ] 34.2 Run `npx vitest run tests/windowsPackaging.test.ts`; observe missing Windows package configuration; then run package smoke once staging exists.
- [ ] 34.3 Add Windows ARM64 configuration, staged resource verification and per-user installer target while preserving Mac resources/signing rules. Package without publication. No unsigned build is described as signed distribution.
- [ ] 34.4 Run both package scripts and `npx playwright test e2e/windows-packaged-smoke.spec.ts`; exercise owned-profile installer/update/uninstall on Windows, record artifacts/hashes and commit.

**Verify:** Native ARM64 installed app loads every worker/native/resource path without development tools on PATH and preserves held user data across installer lifecycle.

## 35. Real Windows source/model and installed-app acceptance

**Indexed activation (60122b2b): blocked.** Prerequisites: tasks 34. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 35. Bound owners: `e2e/qa-real-google-calendar.spec.ts` (brief); `e2e/qa-real-outlook-mail.spec.ts` (microsoftClientId); `e2e/qa-real-slack.spec.ts` (cdhash); `e2e/qa-real-whatsapp.spec.ts` (q); `e2e/qa-real-tool-ask.spec.ts` (ask).

**Bound regressions:** `e2e/qa-real-tool-ask.spec.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 34 Real eight-source, three-backend and installed-app acceptance requires separately authorized account/model participation; absent acceptance cannot pass.

**Files:** create `e2e/qa-real-windows-parity.spec.ts`; extend `docs/validation/windows-arm64.md` with a per-source/action/platform evidence table and linked sanitized artifacts.

**Interfaces:** `BRIEF_WINDOWS_PARITY_QA=1` gates this test-only real spec; real cases also honor existing source/model flags and separate exact send approvals. Run through task 13's platform port, using installed app where supported. No new production fixture flag is introduced.

```ts
expect(report.nonAppleSources).toHaveLength(8);
expect(report.unperformedRequiredChecks).toEqual([]);
expect(report.arm64Packaged).toBe(true);
```

- Delivered in add-windows-development-foundation: 35.1 Write acceptance-matrix assertions that fail for a missing helper action, local model answer, vector query, linking, live consent or required source check. Explicitly represent blocked/not-run states rather than skipping them into success.
- Delivered in add-windows-development-foundation: 35.2 Run the matrix against a deliberately incomplete owned evidence set and observe failure; run the real spec only with required flags/authorizations during execution.
- [ ] 35.3 Perform the design section 12 matrix: eight sources, current supported writes, retention, Search/vectors, all Ask backends and media on native ARM64 development and installed builds. Ask for only genuinely missing live-account/recipient authorization when that step is concrete; preserve standing LLM-test authorization.
- [ ] 35.4 Re-run the matrix assertions against recorded results. Any unavailable provider/runtime/artifact leaves this task unchecked and parity incomplete; otherwise commit sanitized evidence.

**Verify:** Full parity requires zero outstanding required checks, not a count of passed fixtures or a build screenshot.

## 36. Platform-qualified instructions, specs and changelog

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 33, 35. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 36. Bound owners: `tests/planningDocs.test.ts` (listAfter); `tests/sourceRegistries.test.ts` (sorted); `src/shared/web/sourceDescriptors.ts` (SOURCE_DESCRIPTORS).

**Bound regressions:** `tests/planningDocs.test.ts`, `tests/sourceRegistries.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 33, 35

**Files:** update `CLAUDE.md`, `AGENTS.md`, `README.md`, `docs/WORKTREES.md`, `docs/BUILD.md`, `docs/agent-tooling.md`, `openspec/config.yaml`, relevant source docs/validation records, `TODOS.md`, `CHANGELOG.md`; preserve design/proposal/task evidence.

**Interfaces:** Documentation matches actual tested commands and source support; planning context keeps constant names rather than numeric schema/preference versions. Skill/index tools never author agent-file rewrites.

```ts
expect(documentedWindowsSources).toEqual(actualWindowsCapabilities.sources);
expect(documentedMacBundlePath).toBe('~/Library/Application Support/Brief-Dev/Brief-Dev.app');
expect(remainingRequiredParityBlockers).toEqual([]); // only when claiming parity
```

- Delivered in add-windows-development-foundation: 36.1 Extend existing planning/source registry documentation checks with Windows source/platform claims and Mac bundle-path invariants; observe stale instructions fail.
- Delivered in add-windows-development-foundation: 36.2 Run `npx vitest run tests/planningDocs.test.ts tests/sourceRegistries.test.ts tests/windowsPresentation.test.ts` plus any indexed owner test extended in 36.1.
- [ ] 36.3 Update both agent documents coherently, actual tool/version/setup commands, support matrix and shipped release behavior. Keep incomplete external helper/model/signing work plainly outstanding; do not write a full-parity changelog claim prematurely.
- [ ] 36.4 Re-run 36.2 and the doctor/actions documented in the instructions; commit.

**Verify:** Instructions reproduce the verified setup and do not contradict platform support, retained Mac grants or actual remaining blockers.

## 37. Final clean-worktree and Mac regression gates

**Indexed activation (60122b2b): blocked.** Prerequisites: tasks 18, 34, 35, 36. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 37. Bound owners: `scripts/check-install.cjs` (staleInstall); `scripts/dev-launch.cjs` (envArgs, child); `e2e/helpers/projects.ts` (e2eProject).

**Bound regressions:** `tests/nativeBindings.test.ts`, `tests/dev-launch.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 18, 34, 35, 36 Fresh ARM64 Windows and Mac three-gate results are outstanding. This Windows machine cannot stand in for the Mac regression run.

**Files:** `docs/validation/windows-arm64.md`, task progress; product fixes only through their owning task and renewed risk/re-index checks.

**Interfaces:** Final evidence identifies exact commit, OS/arch, owned profile, command/exit code and result for each platform. A Windows result does not stand in for a Mac permission/native-launch result.

```ts
expect(gates.windows).toEqual({ check: 0, test: 0, e2e: 0 });
expect(gates.mac).toEqual({ check: 0, test: 0, e2e: 0 });
expect(macPermissionEvidence.bundleIdentityChanged).toBe(false);
```

- [ ] 37.1 Exercise a fresh managed Windows worktree from the candidate commit with no copied `node_modules`, stores or secrets, then doctor/full setup; repeat a warm setup and dependency-lock change case. Verify real indexes use that worktree/HEAD.
- [ ] 37.2 Run `npm run check`, `npm test`, `npm run test:e2e` on native ARM64 Windows; inspect complete output/exit codes. No broad exclusions or green claims while a prerequisite is missing.
- [ ] 37.3 Perform genuine Mac acceptance: clean npm ci and required native-binding checks; runtime/crash and presentation checks; source-file no-follow, naming and reservation regressions; actual gog/wacli/slacrawl fork execution and real media conversions. Run the same three gates on Mac and required authorized dev-bundle checks; record the shared bundle's identity before/after and a signing fast path. Run affected latency gates and pre-release latency checks on a quiet machine. Record the deferred historical substep evidence listed above before marking this checkbox complete.
- [ ] 37.4 If any gate fails, return to its owning test-first task and repeat only invalidated checks. After all required gates pass, commit the aggregate verification record.

**Verify:** Both-platform gates and real acceptance are green for the same candidate; missing hardware/account authorization remains explicitly incomplete.

## 38. Ask surface review, branch review and OpenSpec completion

**Indexed activation (60122b2b): pending.** Prerequisites: tasks 37. Exact symbol IDs, risk checks, source hashes and existing tests are in [readiness.json](readiness.json), slice 38. Bound owners: `src/mcp/server.ts` (createBriefMcpServer); `src/mcp/tools/context.ts` (TOOL_GUIDE); `src/shared/web/askPrompt.ts` (DEFAULT_ASK_SYSTEM_PROMPT).

**Bound regressions:** `src/mcp/server.test.ts`, `src/mcp/tools/context.test.ts`. These supplement the explicit new red tests below.

**Activation hold:** Complete and verify prerequisite tasks: 37

**Files:** plan/spec/docs corrections as needed; PR body through normal repository workflow if later requested/authorized.

**Interfaces:** Preserve the current MCP tool names/arguments/results. Review tool descriptions, server argument descriptions, TOOL_GUIDE, fixed Ask rules and brief-mcp-tools delta if any changed stored/read semantics. PR description includes `MCP surface: ...` with evidence.

```ts
expect(review.requiredTaskGaps).toEqual([]);
expect(review.mcpSurfaceConclusionRecorded).toBe(true);
expect(review.afterLastEditRiskRecorded).toBe(true);
```

- [ ] 38.1 Perform the mandatory Ask surface assessment; run Tier 1 if its surface changed. Do not assume build-only intent proves no actual surface change after platform source filtering/file identity work.
- [ ] 38.2 Use requesting-code-review and a policy-compliant reviewer only when authorized by the selected workflow; obtain repowise `get_change_risk` for the actual main-to-HEAD diff after the last code edit. Resolve findings with focused verification.
- [ ] 38.3 Run `openspec validate add-windows-parity --strict`, inspect all task/evidence/spec links and apply verification-before-completion. Leave any unresolved task unchecked; do not archive an incomplete port.
- [ ] 38.4 Use finishing-a-development-branch and the repo's squash/version/changelog rules after the approved integration choice. Archive/sync OpenSpec only when the completed delivery slices actually ship; signing/public distribution remain separate unless authorized.

**Verify:** All required acceptance, review and Ask-surface evidence exists. The plan alone neither opens/merges a PR nor authorizes publication.

## Design Coverage Map

| Design contract | Tasks |
| --- | --- |
| D1 native ARM64 and isolated fallback | 1-4, 8, 11, 21-23, 29, 31, 34-35 |
| D2 process/read architecture | 9, 13-14, 16, 28-29, 32-33 |
| D3 machine bootstrap/doctor | 1-3, 7, 18 |
| D4 skills/MCP/index lifecycle | 4-8, 18, 37 |
| D5 worktree contract | 6-8, 10-13, 17-18, 37 |
| D6 locked/native install | 8, 10-11, 17, 21-24, 31 |
| D7 launch | 12-14, 18, 34, 37 |
| D8 capabilities/Windows UI | 9, 15, 25-30 |
| D9 helper/process contracts | 16-17, 21-24, 26-28, 35 |
| D10 credentials | 4, 14, 25-28, 35 |
| D11 filesystem/naming/Obsidian | 19-20, 26-28, 30, 32 |
| D12 media | 11, 17, 19-20, 31-32, 34-35 |
| D13 packaging/recovery | 2, 17, 34-35, 37 |
| D14 schema/Ask/source semantics | 9, 25-30, 33, 36-38 |
| All eight source requirements | 25-30, 35 |
| Written design review and execution selection | This plan handoff; execution begins only after its review/method selection |

## Execution Handoff

The detailed sequence is written, but downstream product bindings and external helper/native/model feasibility must pass task 8 before their slices execute. Do not hide this by declaring the entire change ready to apply solely because tasks.md exists.

Recommended first execution method: **native execution** through executing-plans for tasks 1-7, because they share one machine's installers, PATH, MCP configuration and Git hooks. Review that slice and activate downstream tasks before deciding whether independently owned helper/source slices benefit from subagents. The user selected native execution and authorized all remaining tasks through archive and branch finishing on 2026-10-19.

If subagent-driven execution is selected, follow the user's model policy: explicitly set `model: "gpt-6-sol"`, `reasoning_effort: "high"`, `fork_turns: "none"`, with at most two such subagents running. Pass repo/index instructions, assign file ownership and tell each worker that others may be editing the codebase and must not have their changes reverted. Never inherit the parent model or silently substitute another model. No subagents were required to write this plan.

Task18/25 Windows checkpoint: two path failures fixed and a separate Unicode/ampersand native worktree Full setup passes. Google focused124pass, owned-profile fixture E2E2pass, readonly QA2pass and process/launcher15pass. Calendar/Contacts real specs no longer require sqlite3 CLI. Live Google execution was refused by automatic approval review for missing explicit account participation; no real spec ran. Task25 remains partial; Mac/final37, hosted releases and managed automatic/warm acceptance remain open. See docs/validation/windows-google-sources.md and windows-worktrees.md.

Task18/26/27 checkpoint: explicit index setup now awaits a busy hook through a bounded lock wait; background hooks retain queued semantics. Both actual native index waits and PowerShell entry pass; complete committed Full rerun remains pending. Mail254focused pass/2file-symlink privilege skips; binary fixture23pass,2redagainst unmodified54ec9990. Gmail native worker E2E and Outlook in-process fixture E2E pass. Outlook restart intentionally loses its process-local remote draft, requiring explicit separate recovery; Check again is read-only and one provider send remains one. Source-file keys use POSIX separators; Windows ACL/ADS/junction/tamper/lease checks run. QA TS6307 include corrected; source owners reconciled. Live Gmail/Outlook, full/final Mac and hosted releases remain pending. No PR/push/release/merge/archive.

Task 28 native checkpoint:118 focused tests,4 actual helper executions and16 messaging E2Es pass. Windows helper .exe paths fixed; Mac naming/dev guards preserved. Real provider participation, hosted artifacts and final/Mac gates remain open. Committed9fe8 Full setup and Doctor now pass in both independent worktrees with distinct index roots and physical native/resource files. Codex managed automatic setup remains unobserved. See docs/validation/windows-messaging.md and windows-worktrees-runtime.json.

Tasks29/30 native checkpoint:245 focused tests pass,2 explicit file-symlink privilege skips; actual vector DLL semantic retrieval/reopen and2 native Search/Obsidian E2Es pass. Windows Obsidian account validation, NTFS placeholder facts and native canonical picker case/short aliases fixed. Loopback refusal and user-started model policy preserved; local-runtime copy says this computer. Default Bonsai/Ollama probes are refused; actual models/cloud Ask and real cloud placeholders remain open. Mac/final gates and hosted resources remain pending. See windows-search-ask.md and windows-obsidian.md. No PR/push/release/merge/archive.


Task32 final native checkpoint: exact Windows converter runtime selection/hash fixed; owned converter jobs and native read-only working-set accounting include descendants without duplicate roots. Real64MiB budget test terminates its owned job.58 native/media/ownership tests,125 renderer tests,2 build tests and the expanded native media E2E pass (4 image formats, HEIF/TIFF pages,6 audio,8 video, sandbox PDF ranges/find/page/Delete). Windows Explorer labels preserve Mac Finder labels. Installed/live/Mac/final gates remain open. See windows-reader-media.md. Three deterministic native exit-status cases preserve0/23/127 after the job-accounting race fix. Original four media resource/conversion tests retained; runtime tamper probe separated. No PR/push/release/merge/archive.

Task33/34 native checkpoint: real reader recovery/navigation E2Es2 pass; retention61, Apple fixture/parser54, probe refusal57 and guard173 tests pass. Earlier full unit gate remains red (8695 passed/147 failed/8 pending), predating these repairs. ARM64 unpacked app and unsigned installer build; packaged/native smoke passes with System32-only PATH. Forced BCJ fixes the pinned NSIS decoder dropping ARM64 PE files.435 installed resource hashes and native headers, same-version reinstall, version registration upgrade1.85.999→1.86.0, owned-profile sentinel preservation and uninstall/registration cleanup pass. The previous-version fixture uses the current app payload. Full app/live/Mac/final gates and hosted publication remain open. See windows-packaging.md and windows-app-parity.md. No publication, PR, merge or archive.


Task33/35 native fixture and acceptance checkpoint: generated Gmail message IDs now resolve through the shared native fixture transport.125 messages/134 real helper processes pass in the main benchmark (7519ms) and actual utility worker (16744ms,111932KiB peak RSS). Windows utility benchmark has a measured30s completion budget; Mac retains10s. All10 real crash/recovery cases and3 cancellation/control-output/128MiB disk-transfer cases pass. Fixture transcript25 and native transport5 cases pass.12 synthetic acceptance-validator cases pass; enabled read-only aggregate deliberately fails the138 not-run development/installed evidence checks. No live sign-in/send/model operation ran. Fresh full unit gate is in progress; no full-parity or archive claim. See windows-parity-acceptance.md.

Task36 documentation checkpoint: support table matches the actual eight-source Windows capability registry; both instruction documents retain the exact macOS shared bundle identity.87 planning/source-registry/presentation/evidence tests pass. Changelog/TODOs describe validation and outstanding acceptance explicitly; full doctor/final live/Mac prerequisites remain open.


Task33 further native repairs: the full diagnostic reports8789 passed/75 failed/8 pending before subsequent fixes.98 Gmail compose regressions pass after actual Windows read-handle verification; POSIX behavior stays intact.21 validation/Apple-path cases pass with Windows DACL privacy checks and directory-aware index discovery.98 physical-path cases pass in the earlier focused run; all7 path-discovery cases then pass.15 Gmail crash/process/benchmark cases pass together using owned parent cleanup (utility16304ms/111888KiB, main6977ms;125 messages/134 processes each). Git checkout regression and media-format pins pass after byte-preserving PDF attributes;3 PDF files restored only after Git-blob/pinned-hash and line-ending-only checks. Directory junction cases run on Windows; one separately isolated file-link case reports missing symlink privilege. Full candidate gates, live/model/Mac acceptance and managed automatic/warm setup remain outstanding.


Task33/35/36 checkpoint verification: npm run check exits0 (both TypeScript targets, all Prettier matches, ESLint0 errors/54 existing warnings). Subsequent Mac-boundary test edits passed their focused run:4 Windows/pure checks pass and17 explicitly macOS-only native/POSIX integration cases are skipped, leaving Mac validation outstanding. Two Windows tests prove a valid owned QA manifest never enables Apple Mail automation. Real Windows directory junction regressions run; the separately isolated file-symlink privilege case is reported as a skip.59 architecture/composition/source/planning/evidence guard tests pass. Exact current index sources/ranges for the two affected readiness owners were re-read and source hashes reconciled; fullReadiness remains false. The risk scan reports0 introduced/worsened findings across27 analyzed files; its unsupported-language/non-code omissions were manually inspected, including the three-line PDF attribute change with a failing-then-passing fresh Git checkout regression. This is a checkpoint, not final Windows/Mac three-gate acceptance.


Committed b77c348c candidate rebuild: npm run package:win:arm64 exits0. Installer SHA256 51957221fa92f1d52d7659614b7ba1e48345d5900c64f410b6056e281983c865; unsigned and unpublished. Current installed435-resource verification, same-version reinstall,1.85.999 registration upgrade,4 installed native/reader smoke cases with System32-only PATH, owned profile sentinel preservation and clean uninstall pass. Previous-version fixture uses the earlier current app payload and tests registration upgrade, not historical schema migration. The application sources stayed unchanged during the build; subsequent edits are test fixtures only. Real source/model, final unrestricted Windows/Mac gates and hosted helper acceptance remain pending.

Current checkpoint (2026-10-21 UTC): both approved private Windows ARM64 helper prereleases are published and hash-pinned. All 18 assets passed upload and fresh authenticated download verification; each helper installed from an empty owned cache and reused its verified files on a warm install. The Mac lock fields are unchanged. Final Windows/Mac gates and real source/model acceptance remain incomplete. Earlier dated checkpoints below retain their original evidence boundaries.


2026-10-21 native checkpoint: both explicitly approved private Windows helper prereleases are published; all18 release assets match upload and fresh-download hashes, with actual authenticated cold/warm installation. Current full unit diagnostic:8848 passed assertions,0 failed assertions,28 pending; suite teardown remains red until aggregate rerun. The owned SQLite-handle cleanup reproduces red and then passes all20 focused worker tests. Normal check exits0 (0 lint errors/54 warnings); subsequent cleanup edit passes Node typecheck and file lint. Strict OpenSpec/activated-plan validation pass. Focused retained readers, Gmail/Outlook preparation and full Chat navigation/relaunch/retention pass; the complete fixture E2E run remains in progress. Earlier installer evidence predates pinned PDF host byte restoration and needs a fresh package/installed PDF check. Live/model/final Windows and deferred Mac acceptance remain open. No app publication, PR, merge or archive.


2026-10-21 05:10 UTC: the fresh full native Windows unit command exits0:8848 passed,0 failed,28 pending; all suites pass after the owned worker SQLite connection is closed before cleanup. This is before reconciliation of seven newer main commits (main1.86.1). The complete fixture E2E diagnostic reports33 passed/10 failed/11 skipped/150 not run at its failure limit, with a disrupted trace from a parallel run reusing its output directory. Separate-output follow-ups pass Contact conversation, Contact deduplication and foreground reading; further native key/label and Apple-only send boundaries are under verification. The old packaged PDF fails the new real read-only-host check (Save visible), so a rebuilt package and installed proof remain necessary. Final candidate, real-provider/model and Mac gates remain open.


2026-10-21 05:15 UTC follow-up:11 native fixture E2Es pass,7 native Apple Messages sending cases explicitly require Mac. The successful cases cover Contacts deduplication/conversation, foreground reader lanes, all four Gmail compose scenarios, both Gmail attachment modes, paging and credential adoption. Mac editor/reveal behavior is retained. The new packaged PDF check renders two pages with sandbox and packaged/PATH identity assertions, then reproduces the old artifact defect at visible Save; a rebuild/installed rerun remains pending.

2026-10-21 reconciled checkpoint: candidate1.86.1 unsigned installer passes actual unpacked and installed native/PDF checks, including read-only PDF controls and both owned install flows (435 resources,8 installed smoke cases). Fresh managed worktree at6f029bb0 passes explicit Full setup and Doctor, with no copied dependencies/stores/credentials, distinct JCodeMunch roots and6 physically independent native/resource files. Automatic setup and fresh warm/lock-change acceptance remain pending. Five focused Chat/Threads/legacy/citation E2Es pass serially; the full reconciled fixture/unit gates, real provider/model and Mac acceptance remain open.


2026-10-21 current native development candidate0a950bba: check exits0; full unit8941 passed/0 failed/31 skipped. Full serial fixture gate174 passed/2 failed/38 skipped (Chat menu detachment and Slack fixture third-target send); unchanged focused follow-up 4 passed/0 failed, recorded separately without replacing the failed aggregate. Both native package commands and unpacked PDF/native checks pass; current unsigned installer92baa59b5f6770e7e6c366ba12a00f49d5041cd3539be8abc8193f869f05daf8 passes both owned installed flows (435 resources,8 smoke cases). Fresh managed checkout at0a950bba passes explicit Full/warm setup, Doctor, six independent files and lock-drift refusal/restoration; automatic setup remains unobserved. User requested a persistent development launch to sign into accounts manually and deferred Mac/live-model acceptance for later Settings work. Source parity, final gates, integration and archive remain open. Current detail: docs/validation/windows-native-candidate.md/.json.


2026-10-22 Gmail development repair on base70f697ae: native npm run dev resolved the installed gog helper from out/main instead of BRIEF_DEV_PROJECT_DIR. Two regressions reproduced this before correction; native ARM64 helper execution passes. Actual account then reported getProfile rate limiting (helper exit7/classifiedHTTP429), whose class/category had been collapsed to source-check-failed. Fixed safe Gmail helper/rate-limit codes and actionable status text; four further regressions reproduced before the mapping fix.126 focused tests and full unit8946 pass/1 fail (Windows media preview-timeout; unchanged focused rerun passes)/31 skip. Both TS projects, changed-file lint/format pass; full check was cancelled during diagnosis and E2E was not rerun. Focused review found no actionable issue. All temporary instrumentation removed; no credentials, private source content, sends or real-profile reset/migration/crash test. Live quota recovery and final Windows/Mac/model/archive gates remain open. See docs/validation/windows-gmail-helper-path.md/.json.
