# Windows Obsidian checkpoint

Native ARM64 checkpoint based on 4a92ae0c, 2026-10-20.
All app profiles and vaults used here were owned temporary directories.

Three native tests initially failed for ordinary zero-block NTFS notes and
drive-qualified source accounts. The original source/media matrix had 31
failures. Windows now inspects native offline/recall metadata instead of the
Mac allocation-block heuristic. Both the walk and pre-open recheck use that
policy; metadata refusal makes the walk incomplete, so it cannot prove removal.
Mac's existing block heuristic remains.

The shared metadata adapter opens attribute-only reparse handles. The mask
follows Microsoft's [file attribute constants](https://learn.microsoft.com/en-us/windows/win32/fileio/file-attribute-constants).
This metadata logic and injected refusal tests do not establish actual OneDrive
cloud-provider behavior; a real unhydrated placeholder remains unperformed.

A native picker E2E then exposed duplicate accounts from a differently cased
vault selection. Node's native Windows realpath resolves actual case and short
aliases; main now uses it on Windows, preserving existing Mac canonicalization.
The same E2E passes Unicode vault acquisition, case-only note identity, edited
Search, duplicate-vault prevention, Keep and Delete with unchanged vault bytes.
A unit case additionally rejects a differently cased nested vault.

The combined Search/Ask/Obsidian run passes 245 tests, with two explicit
file-symlink privilege skips. Junction escape, traversal, media-in-place,
retention, source validation and read-only checks run. Node and renderer
TypeScript and changed-file lint pass. Real cloud-placeholder acceptance and
Mac/full final gates remain open; task 30 is not claimed complete.
