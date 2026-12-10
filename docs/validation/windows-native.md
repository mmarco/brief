# Windows ARM64 native dependency validation

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the Mac Apple bindings and `tests/nativeBindings.test.ts`.** The Mac binding lines below record the state of 2026-10-19. The Windows native pieces are unchanged.

Task 11 Windows acceptance was executed natively on 2026-10-19 in the existing
windows-tooling worktree, at base `0d6a2384e621d0c7c4d74a3bf3791f1da9c4a40f`
plus the task 11 implementation. Steps 11.1–11.3 pass. The user explicitly deferred the genuine Mac native regression portion of step11.4 on 2026-10-19 and authorized continuing all remaining tasks. Task11 is now an accepted implementation checkpoint; the Mac run is not a pass.

## Actual native operations

ARM64 Node 24.22.0 and standalone ARM64 Electron 44.3.0 (Node 24.20.0) both pass
SQLite create/read, WAL, FTS and sqlite-vec nearest-neighbor queries through the
production extension loader. Both report SQLite 3.53.4 and vector v0.1.9.
sharp produces and resizes PNG output; resvg renders SVG to PNG.
esbuild, Rollup, Tailwind oxide and lightningcss perform real build operations.

The probe uses an owned empty temporary profile, standalone Electron entry and
a restricted PATH containing only the runtime directory and Windows system
directories. It never launches Brief. PE headers and SHA-256 hashes cover the
loaded addons, vector DLL, sharp's libvips DLLs and esbuild executable.
An actual x64 SQLite binary is rejected with the named architecture diagnostic.
Every relevant installed package version is checked against the repository lock.
Missing libraries are empty in both runtime reports.

[Machine-readable evidence](windows-native-runtime.json) contains exact versions,
native operation results, artifact hashes and source/compiler provenance.

## sqlite-vec build

The upstream [sqlite-vec 0.1.9 amalgamation](https://github.com/asg017/sqlite-vec/releases/download/v0.1.9/sqlite-vec-0.1.9-amalgamation.zip)
is built without a version change or vector fallback.
[The source lock](../../resources/sqlite-vec.lock.json) pins its archive,
extracted C/header bytes, matching better-sqlite3 13.0.3 SQLite headers,
MSVC compiler binary and Windows SDK. The upstream MIT license is retained.

The private optional Windows ARM64 package exports the built vec0.dll.
Required rebuild verifies its installed npm link, compiler identity, PE
architecture, recipe and output hashes, then runs a real vector query before
publishing the output. Hash or build failure preserves the last verified DLL.
A missing optional package link fails explicitly, including with an otherwise
valid cached DLL. Other platforms continue using the upstream sqlite-vec
resolver. Existing Mac binding link/stamp/export checks remain in place.
ASAR unpack rules include the Windows DLL and provenance; an actual packaged
Brief launch is still a later task.

Two consecutive native source builds produced identical DLL SHA-256:

`bf29ebc25181d08c1ba78700d828e69a0fa18287f1bba4c0636b4b6023b12c92`

The final rebuild after the link guard produced the same output.
The compiler runs through its official native VS environment and direct cl.exe,
without running a PowerShell script or changing execution policy. The source
emits an existing min macro redefinition warning; no upstream source was patched.

A cold `npm ci`, with scripts enabled and generated DLL/provenance removed,
passed and built the extension. Its verified source archive cache was retained.
A prior clean install also passed. All existing lockfile package versions are
unchanged; only the private optional package and link were added. No force
install, audit fix, provider helper execution or model installation was used.

## Verification

Native commands, using the pinned Node on PATH:

```powershell
npm ci
node scripts/windows/sqlite-vec-build.cjs --rebuild
node --test tests/tooling/*.test.cjs
npx vitest run tests/windowsNativeSmoke.test.ts src/main/sqliteVecExtension.test.ts src/db/rag/scopedSearch.test.ts src/main/localEmbedding.test.ts src/main/media/media-pipeline.test.ts tests/nativeBindings.test.ts
npm run typecheck
npm test -- --reporter=json --outputFile=.superpowers/sdd/tasks/task11-unit-results.json
```

For tooling tests, PWSH_EXE names the running PowerShell executable explicitly;
it is a test-runner prerequisite and is not used by the vector compiler.

- Focused native/regression run: 28 passed, one genuine Mac binary check skipped,
  six files. Actual Node and Electron smoke tests both passed.
- Built-in tooling: 68 passed, including required Windows rebuild failure,
  corrupted source preservation, version drift and missing npm link regressions.
- Node and renderer TypeScript checks passed.
- Full unit run: 8,306 passed, 322 failed, eight skipped/pending; 8,636 total,
  97 files with failures; exit 1. No failed assertion names are new relative to
  the task 9 inventory. [Every failed name](windows-native-failures.md) is retained.
  The builder-only final npm-link guard was added after this full run; its
  RED-to-GREEN coverage and all tooling tests passed afterward.
- Changed-file formatting/lint, strict OpenSpec and whitespace checks are
  recorded at the final checkpoint.

One fresh gpt-6-sol/high reviewer found an Important version-drift gap.
The new lock comparison failed first and passed after the fix.
The final review reported no remaining findings or deferred minors. The author
also reproduced and fixed the cached-DLL/missing npm-link false success.

## Remaining gates and rulings

Genuine Mac native regression validation cannot run on this Windows host.
Mac resolver and binding fixtures pass, but the real binary check remains skipped.
The previous user deferral covers task 10's Mac clean install; task11's Mac
native portion is now explicitly deferred by the user. Its implementation checkbox records that accepted deferral, not performed native validation.

The repository-wide check remains held by the previously measured 2,228 CRLF
format failures in the Windows checkout. No mass formatting was performed.
Full unit remains red as above; E2E is unrun because its Mac launcher is not yet
ported. All three product gates and real Mac acceptance remain required before
merge. Helper/media/model integration and the runnable Windows app remain later
tasks. No real Brief profile was opened or modified.

MCP surface: unchanged. The Windows loader supplies the same pinned vector
extension; tool fields, query/ranking rules, source eligibility, prompts and Ask
evidence contracts are unchanged.

Rulings:
- Build exact sqlite-vec 0.1.9 from its pinned official amalgamation because no
  ARM64 Windows prebuild exists in that package. Cost if wrong: rebuild/reverify
  the compiler recipe before native or packaging acceptance.
- Keep task 11 incomplete until genuine Mac native regressions pass. Cost if
  wrong: Mac compatibility remains unproven; no merge gate is waived.
- Retain bounded validation/build/probe orchestration despite repowise
  complexity and file-I/O heuristics: the guards and small pinned file loops
  are inherent, the cache-read catch deliberately triggers a verified rebuild,
  and real builds, RED-to-GREEN negative cases and fresh review cover the slice.
  Cost if wrong: maintenance/refactoring effort. Full run-all advice was honored.
