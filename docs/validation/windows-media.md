# Windows ARM64 media and verified resource installation

This is a Windows implementation checkpoint, not full application acceptance.
Task 31's Windows build/conversion work is verified. Mac conversion/native
validation is deferred to task 37. Tasks 22/23 still need authenticated hosted
releases; the Windows installer currently consumes their immutable local
source-build candidates. Neither task 17 nor the full port is complete.

## Build and provenance

The sources retain the existing root lock: FFmpeg 9.0.2, libvpx 1.16.0, Opus
1.6.1, pkgconf 3.0.6 and PDF.js 6.3.289. Mac pins, build flags, outputs and
signature checks are preserved. The Windows recipe is
`resources/reader-media-recipes/windows-arm64.json`; compiler/build-driver
archive and executable hashes are in `resources/windows-media-toolchain.lock.json`.

LLVM MinGW 20261006 / Clang 23.1.3 and both shipped executables are native ARM64.
MSYS2's pinned Unix build drivers are x64, isolated under the developer-tool
root. This is the approved design D1 developer-tool fallback, consistent with
[MSYS2's ARM64 documentation](https://www.msys2.org/docs/arm64/). It does not
change the app or converter architecture, install WSL or modify global shell
configuration.

Two separately extracted source trees produced exactly these unmodified
executable hashes:

| Output | SHA-256 |
| --- | --- |
| ffmpeg.exe | 2e7bfad76b2c8d327d0fbb5b5fc630e104d0b212147a5381b05102bbc4c5efb7 |
| ffprobe.exe | c13ff932678805f9839a8f93afbed43778ae7e308f012956761bc84be5948729 |

The intermediate static libraries differ only in ARM64 COFF object
TimeDateStamp fields. Independently comparing both archives after zeroing only
those four-byte fields yields the same complete archive hashes. The recipe
records those normalized hashes explicitly; source archives and final
executables always use exact byte hashes. No executable is patched to make
reproduction pass.

An initial candidate crashed video conversion with illegal instruction
0xc000001d. An owned native debugger identified `vp9_block_error_fp_sve` and its
unsupported SVE instruction. Disabling runtime detection alone left optional
libvpx extensions enabled. The final recipe explicitly disables SVE/SVE2,
Dotprod and I8mm, retaining baseline ARMv8/NEON. All conversions pass without a
runtime CPU override. This finding does not establish a cause for the earlier,
separately recorded Go-helper crashes.

## Reproduce and install

The locked compiler and MSYS2 driver inputs must first be installed under the
relative paths in the toolchain lock. Populate
`~/.local/share/brief-dev/cache/media-sources/` from each exact source URL in
`reader-media.lock.json`, retaining its URL basename; the builder verifies every
archive before extraction. Source builds use owned temporary directories and
the shared Windows job/process owner, with isolated environment and bounded
child lifetimes.

From an installed native ARM64 worktree:

```powershell
node scripts/windows/media-build.cjs all
python scripts/windows/package-media.py <reported-resource-output-directory>
node scripts/install-helper.cjs gog wacli slacrawl reader-media
node scripts/check-install.cjs
npx vitest run tests/windowsMediaResources.test.ts
```

The packaging command reports a candidate manifest; it does not publish a
release or silently rewrite pins. The recorded candidate ZIP has SHA-256
`6647242be5428af8ca68863365671b635f284c71453f631b00f71d180fae8650`.
It contains 423 files: two converters, 409 PDF.js files, notices and the exact
build manifest. ZIP timestamps are fixed. Runtime installation does not build
media or invoke MSYS2.

## Verification boundary

Actual ARM64 converters exercised all 16 owned audio/video format fixtures:
WAV, FLAC, AAC, M4A, Ogg, MP3, MP4, MKV, AVI, WMV, FLV, MPEG, 3GP, the existing
unsupported MP4/MOV fixtures, and VP9/Opus WebM. Required decoders and encoders,
disabled network/GPL/nonfree/version3 options, exact PE hashes, complete PDF.js
and notice bytes are checked. Tests also pass with only System32 on PATH.
Image decoder/grant/PDF-window acceptance remains in task 32.

The existing installer delegates Windows resources to one staged promotion
implementation. It checks archive hashes before extraction, rejects unsafe
paths and special/link entries, verifies ARM64 PE and every held payload file,
and rehashes warm installations. Worktrees hold independent copies; cache
archives are immutable. PID-owned locks and journals recover the previous
verified resource after process termination. Sharing violations have a bounded
rename retry. Windows tar receives ASCII arguments and a Unicode working
directory, covering spaces, Unicode and shell metacharacters without a shell.

Native tests cover corrupt replacement retention, missing private artifacts,
wrong-architecture bytes with matching hashes, real interruption between old
and new promotion, and two concurrent setup processes. The strict pretest
readiness check exits 1 for a missing/changed required resource even when the
legacy downloader only warns. A deliberately invalid manifest was rejected,
then restored; warm setup and readiness passed.

Legacy Mac reuse fixtures now run on Windows with a test-only equivalent copy
adapter. Mac still runs its real APFS copy and signature checks. Windows tests
use junctions where file symlink privilege is unavailable and compare directory
identity rather than short/long path spellings. Production main-checkout
detection canonicalizes native Windows paths; its Mac comparison is unchanged.

Full app gates, packaged acceptance, live sources/models, authenticated helper
distribution and final Mac evidence remain open. See the parent task record and
`docs/validation/windows-media-runtime.json`.
