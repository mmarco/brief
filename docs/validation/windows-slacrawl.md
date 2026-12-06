# Windows ARM64 slacrawl native checkpoint

Task23 has a reproducible Windows ARM64 build and a [published private prerelease](https://github.com/mmarco/slacrawl/releases/tag/brief-v0.2.6-windows-arm64-0dc27f48). All nine uploaded assets and authenticated fresh downloads matched their pinned SHA-256 hashes. An empty owned cache installed the real executable, and a warm install reused it without downloading. The prerelease is not Latest. SHA-256 pins and no asset replacement provide the trust anchor; server-side immutability is not claimed. The original Mac release URL, tag and archive hash are unchanged.

## Source and build

The exact Brief fork commit is c375da3b112c363926398d50ce485e506c829632, tree b9a2a453a371d83588369f59b182b04358f7b8e4. All304 original Git blobs are recorded in resources/windows-helpers/slacrawl.source.lock.json. The reviewed patch produces317 files, with32 changed or added files.

The locked recipe is resources/windows-helpers/slacrawl.build.lock.json. It uses native Windows ARM64 Go1.27.3, CGO disabled, arm64/v8.0, trimpath, disabled VCS stamping and the fork's original version linker assignment. Native Windows compiler inputs remain required for the separate WhatsApp recipe. The shared builder reproduced that candidate's unchanged hash after adding pure-Go support.

Build from an authenticated export of the exact original source:

```powershell
node scripts/windows/helper-build.cjs --helper slacrawl --source <exact-original-source-directory>
```

The builder checks every original blob, patch hash, resulting source blob, tool executable hash and final PE/hash. Builds run in owned temporary directories with isolated homes and settled Windows process jobs. The app and build locks now record the actual hosted prerelease metadata. Its attached build receipt remains the unchanged prepublication build record; the repository lock records that receipt hash and the verified publication.

Executable SHA256: 6f4f366d56a3bb1fdfe8717180eace0ce98613754fb9792a03104ccf2a3b3290.

Patch SHA256: 0dc27f488a8f25f339f5e595ed98bc1fc243f110ff3d7f4d7384048822e1aa50.

Candidate ZIP SHA256: de7527f0838f71593af284ee38e1e042ba3a30f219ed2e7e23c067b6f674745b. The machine cache contains the ZIP, executable, license, build information and checksums; binaries are ignored by Git.

## Native behavior and verification

The importer now captures full Windows file identity from the opened handle. Windows junctions resolve through canonical handle names, are checked for containment and then opened as relative targets through the pinned directory root. Real fixtures cover contained and escaping junctions, linked roots, conflicting hard-linked records, frozen files and same-byte replacements. Media paths reject rooted, drive-relative and alternate-stream aliases on Windows. Mac path and identity implementations retain their existing behavior.

Private Windows export plans, projection outputs and downloaded file parts receive protected current-user/System/Administrators DACLs. Unix creation modes and permission assertions remain intact. Native stdio cancellation tests launch the Go test executable; provider/home fixtures use actual executable paths and HOME/USERPROFILE. Test Git is confined to unit-test execution.

The native suite passed3962 tests (16 explicit skips) with explicit platform/fixture skips. After the final handle-lifetime and test-helper changes, all touched helper packages passed again. Vet and production/test reachability checks passed. The existing allowlist-copy helper moved to its test file; the runtime allowlist and supported methods are unchanged.

The app's65 focused assertions passed, including actual executable architecture/hash, every app command and read-yield flag, system-only PATH, schema5, offline byte erasure with distinct subsecond message identities, cross-workspace refusal and idempotence. Repeated uncertain-send lookups against a local HTTP fixture made only auth/history requests and left the send ledger empty. Both TypeScript projects and changed-file lint passed.

File-only symlink fixtures explicitly skip when Windows returns ERROR_PRIVILEGE_NOT_HELD. Directory fixtures use actual junctions without enabling global Developer Mode. These skips are recorded in the runtime evidence; file-symlink execution on this account is not claimed.

## Remaining acceptance

Task23.3 is complete for the pinned hosted release and authenticated installation. Mac native validation is deferred by the user. Final clean-worktree, cold/stress, complete app, installed-app and live-source gates remain open under tasks35–38. Only the two approved private helper prereleases were published; no app publication, source push, merge, PR or OpenSpec archive has occurred.

Machine-readable evidence: [windows-slacrawl-runtime.json](windows-slacrawl-runtime.json).
