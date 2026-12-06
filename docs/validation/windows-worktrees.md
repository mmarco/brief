# Windows worktree development setup

The implementation worktree and a fresh Codex-managed verification worktree pass explicit Full setup and Doctor at 0a950bba. The fresh checkout began without dependencies, credentials or provider stores. Current warm Full setup, six physically independent native files, separate loadable index identities and semantic lock-drift refusal/restoration are verified. appReady is true; parityComplete remains false.

Automatic Codex setup was not observed. Manual source sign-ins, real-account acceptance, live-model configuration and deferred Mac gates remain open. See [the current development candidate](windows-native-candidate.md); dated records below retain their original scope.

## Commands and stages

Run from the intended checkout:

```powershell
pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode IndexesOnly
pwsh -NoProfile -File scripts/setup-worktree.ps1 -Mode Full
pwsh -NoProfile -File scripts/doctor-windows.ps1 -Json
```

IndexesOnly keeps its existing hooks/index/skills behavior and does not install
application dependencies. Full verifies native machine tools and the ARM64
compiler before running these ordered steps:

1. A real, worktree-local `npm ci`, with scripts enabled.
2. The ordinary application build.
3. Standalone Node and Electron native dependency probes in owned empty
   temporary profiles.
4. Strict required helper/media resource verification.
5. Worktree-specific hooks/index initialization and the existing skill audit.

The first failed step stops later work and leaves `appReady: false`. A failed
attempt invalidates a previous ready marker before installation starts.
Successful local candidates are usable for development, but are not described
as hosted releases. Full setup does not launch the app or copy credentials,
provider stores, profiles, environment files or another checkout's dependencies.
Warm Full setup still honors npm ci's locked reinstall contract. Offline success
depends on all required caches and is not promised for an uncached npm artifact.

The initial real attempt failed because node-gyp could not find Python in the
desktop process's older PATH. The setup now resolves the pinned Python,
including the approved isolated fallback, and supplies PYTHON/npm_config_python
and the managed tool directories only to the setup process. The subsequent
complete install/build/probe/resource/index/skill run passed. Global PATH was not
changed by this worktree implementation.

Doctor checks package state and resource bytes, and binds saved runtime evidence
to the worktree, HEAD and lockfile. It reports separate tools, compiler, MCP,
index, skills, dependencies, prepare, runtime and resources stages.
`appReady: true` means these development stages passed; `parityComplete` stays
false. Changing a lockfile, losing a package/resource or borrowing another
worktree's runtime record cannot inherit readiness.

## Codex environment and actions

The reviewed file is `.codex/environments/environment.toml`. The installed
26.1013.4894.0 ARM64 app's schema and pure serializer were inspected, then only
its serializer functions were executed in an isolated VM to generate the file.
No app settings or private RPC were invoked. The schema uses `setup.win32`,
version 1 and platform-qualified actions. The default setup remains `npm ci`
for other platforms. Git permits this one environment file while continuing to
ignore other private Codex state.

The [official local environment documentation](https://learn.chatgpt.com/docs/environments/local-environment)
describes automatic setup when a worktree starts a new chat and supports
platform-specific scripts. Recognition and automatic execution in a fresh
managed checkout remain acceptance checks; a valid serialized file alone does
not prove them.

Windows actions provide Doctor, Check, Test and Dev (owned profile). The dev
action invokes `npm run dev` through the native managed Node/npm paths, with a
fresh temporary profile and a worktree ownership marker. It retains the
profile after exit for diagnosis. It never launches the normal profile.

Two actual dev-action launches used separate owned profiles and booted this
worktree's main code, backfill/retrieval and both reader lanes. Ctrl-C left none
of the 17 observed app processes running in either run. The first run exposed an
unavailable status-channel message during console cancellation; the action now
waits for close and classifies an explicit cancellation separately. The outer
PowerShell terminal reports an interrupt exit of 1; it is not claimed as a
successful ordinary app quit or a verified exit 130. Normal quit/lifecycle
acceptance remains separately covered by task 14 and the final gates.

## Fresh-checkout text and source pins

The repository specifies LF text checkout in .gitattributes, including when a
machine has core.autocrlf enabled. A real isolated Git checkout verifies this.
Existing modified files are preserved; this implementation does not bulk
restore the current worktree.

Owner/text-artifact readiness pins declare `hashEncoding: utf8-lf`: strict
UTF-8, preserving a BOM, with only CRLF normalized to LF. Code changes still
invalidate the pin. Native binaries, source archives and the helper patch/build
recipes retain their existing exact byte checks. The readiness record binds
175 owners and 264 unique indexed symbols; AST source is verified within its
reported physical line span, which may also contain an export prefix.

The broader tooling run also caught stale-install diagnostics being masked by
resource validation, and native build fixtures assuming an old header cache.
Package-lock drift is again reported first. Native fixtures now explicitly
prepare checksum-pinned headers through the same production header verifier,
and retain the missing-link, reproducible-build, failed-compile retention and
offline bad-pin assertions.

The app's Apple source support, Mac build/signature behavior and shared dev
bundle location are unchanged. Task 37 still requires the deferred Mac gates.

## Unicode checkout follow-up

An independent native Git checkout containing spaces, Unicode and an ampersand
exposed two real failures. npm cmd shims split the ampersand path; setup/actions
now scope the pinned Git shell and its utilities to their child environment,
with managed ARM64 Node first and BASH_ENV/ENV removed. No global shell setting
changes. The shell/MSYS runtime is an explicitly recorded x64 developer-tool
fallback from the pinned ARM64 Git archive; app/compiler/native outputs remain
ARM64. Native argument tests preserve spaces, Unicode, ampersands and apostrophes.
Windows tar also corrupted a Unicode archive argv. sqlite-vec extraction now
uses an ASCII staging archive name and a native Unicode working directory,
retaining every source/header/PE/query check and previous-output retention.

The second checkout passed real npm ci with scripts, native builds, app build,
Node/Electron smoke, resources, indexes and skills using the two recorded source
candidate files. Six native/resource files match hashes and have distinct
physical file identities with one link each; modules are not shared. Both committed warm Full runs and Doctor now pass at 9fe8b030. Codex automatic setup remains open.

The concurrent committed warm runs passed install, native runtime, build and
resources, then correctly failed when a Git hook owned index refresh. Explicit
setup now waits with a ten-minute lock deadline, then performs its own current
refresh; hooks still queue asynchronously. Two actual native waits and the
PowerShell IndexesOnly entry pass. Both complete Full reruns after committing this fix and their Doctors pass at 9fe8b030; queued work never means readiness.

The existing editing checkout predated the LF policy and retained2058 CRLF code/config files. Their normalized bytes were checked against their exact Git index blobs before LF materialization. The tracked and staged diffs remained unchanged; Git index stat entries were then refreshed without changing blob IDs. This was a physical checkout repair, not a2058-file source patch. Prettier and ESLint explicitly ignore only the untracked .superpowers scratch/source-build trees and .repowise index state alongside their existing generated-output exclusions. All tracked app/test source rules remain active.
