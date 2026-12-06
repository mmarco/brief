# Windows ARM64 wacli release

Task 22 now has a published private Windows ARM64 prerelease. It is staged at
`resources/wacli/wacli.exe`; the original Mac release URL, archive hash and
resource path remain unchanged. Task 17 still owns required installation and
fresh-worktree repair. Final app, live-account, packaging and Mac validation remain open.

## Reproduce

Use native Node 24.22.0 on this Windows ARM64 machine:

```powershell
node scripts/windows/helper-build.cjs --source <exact-original-fork-source>
```

The builder verifies all 397 Git blobs from fork commit
`3aeaf6ae1a55f8b58b340b6eb2f785b1333ac649`, copies them to an owned temporary
directory, applies the locked patch with LF bytes, and verifies every resulting
blob before building. Go 1.27.3 and LLVM/MinGW 20261006 UCRT executable hashes are
checked. The build uses SQLite FTS5, explicit external linking, no PE timestamp,
trimmed paths, and disabled VCS stamping. A fresh patched source directory
reproduced the locked ARM64 executable hash. Build children settle before temporary
files are removed; a different existing cache artifact is preserved.

The ZIP, source patch, manifests, build references, checksums and direct reproduction recipe are published in the [private Windows prerelease](https://github.com/mmarco/wacli/releases/tag/brief-v0.19.0.5-windows-arm64-70bbdb0e). All nine uploaded assets and authenticated fresh downloads matched their pinned SHA-256 hashes. An empty owned cache installed the real executable successfully, and a warm install reused it without downloading. The release is a prerelease and is not Latest; SHA-256 pins are the trust anchor, and assets must never be replaced. Server-side immutability is not claimed. The source manifest, patch, recipe and MIT
license are committed; helper binaries and source exports are not committed.

## Platform behavior

The original Windows file-dispatch stub is replaced with handle-based checks for
every ancestor and the opened file. Reparse points, UNC/device paths, alternate
streams and drive-relative paths are refused. Full file IDs and volume identity
are checked; unsupported 128-bit projections fail closed. Accepted bytes remain
bound to their open descriptor. Windows request IDs carry exact unsigned 64-bit
JSON integers; Mac aliases and its existing signed/safe-number checks remain.

Private stores, SQLite sidecars and file writes use a protected DACL for the
current owner, SYSTEM and Administrators. Rewrites narrow access before changing
bytes. The descriptor setter uses ReOpenFile and cannot change the ACL of a foreign
file substituted at the old name. Existing shared export directories retain their
ACL; new directories are private. Windows tests use real junctions and ACLs, while
Unix permission and symlink tests are retained.

## Evidence and limits

See [runtime evidence](windows-wacli-runtime.json). The actual executable passes
its required command/flag matrix, read-only uncertain-operation lookup, and
offline erase/replay over owned stores with only Windows system folders on PATH.
The app's two erase contracts execute the staged Windows helper.

Native Go FTS, untagged, vet, production/test reachability, Node tests and docs
checks are recorded separately. Initial Go test launches had intermittent native
faults, including an untagged external-link run; isolated and subsequent full
runs passed. These faults have not been attributed or claimed fixed. Final task
37 retains cold/stress verification. Mac native validation is deferred, not passed.

Only isolated test stores were used. No normal Brief profile, provider account,
real send, model runtime or shared Mac bundle was opened or changed.
