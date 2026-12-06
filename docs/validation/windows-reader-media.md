# Windows reader media checkpoint

Native ARM64 development app, based on dbc67a43, 2026-10-20.
Every profile, source record and media copy used here was owned temporary
fixture data. No real provider account or normal profile was changed.

Runtime converter verification now selects pinned Windows .exe files and
their exact raw hashes. The existing Mac Mach-O payload verification remains.
A real native test initially failed on missing converter names, then passed
version checks in Unicode resource paths and rejected a byte-appended copy.

Converters now use the shared owned-process adapter. Cancellation settles the
native job before the conversion completes; Mac retains its spawn behavior.
Windows working-set sampling uses the existing native host's read-only
statistics mode, including descendants and deduplicating overlapping roots.
It uses PROCESS_QUERY_LIMITED_INFORMATION, bounded roots/output and a deadline.
Unknown statistics remain unavailable, rather than zero.
The implementation follows Microsoft's [GetProcessMemoryInfo documentation](https://learn.microsoft.com/en-us/windows/win32/api/psapi/nf-psapi-getprocessmemoryinfo).
Two native memory tests failed before implementation. They now prove actual
working sets, a held 64 MiB descendant, deduplication and owned-job termination
when the existing memory monitor exceeds its budget.

The native media E2E passes four image formats, HEIF/TIFF page selection,
six audio and eight video playback cases, and a misleading-header fallback.
The sandboxed PDF renders two pages, finds text, navigates, serves exact byte
ranges, denies the app frame access to its document, and closes on account
Delete. The owned profile then cleans up successfully.
This tests development resources; installed packaging remains task 34.

Windows file actions now say Show in File Explorer through the existing trusted
preload platform. Mac retains Reveal in Finder. The action still carries the
same stored file ID and uses the existing verification owner.

Validation: 58 native/resource/media/ownership tests, 125 renderer tests and
two process-host build tests pass. Node and renderer type checks pass.
Mac native execution remains deferred to task 37. Full app gates, real-source
and installed acceptance remain outstanding; full parity is not claimed.

A deterministic native harness reproduced the root exit/job-drain race: exits0
and23 incorrectly reported127. The host now reads the held root handle after
its owned job drains; all three0/23/127 cases pass. The harness instruments a
separate native test binary without production test switches. This does not
claim to resolve earlier Go crashes or the isolated parallel test timeout.

The original four resource/codec/conversion tests are retained unchanged.
The new runtime probe lives separately and rejects a fresh tampered helper
before executing it, avoiding Windows executable image locking.

Fresh risk analysis has no critical production finding after decomposition.
Remaining medium complexity is bounded validation/snapshot handling; native
regressions exercise those paths. The long media E2E intentionally retains
one owned profile across acquisition, decoding, PDF ownership and deletion.
Final whole-branch review remains required; focused evidence is no substitute.
