# Windows private-copy filename checkpoint

Task 20 extends the existing shared source-file naming policy. Windows names replace forbidden characters, remove trailing spaces/dots, and prefix reserved device names, including names with extensions and COM/LPT superscript digits. The existing 240-byte component budget, compound extensions, case/Unicode collision key and durable reservation owner remain.

Target filesystem selection defaults to the native platform. Explicit Mac-policy tests preserve its existing output and caller-supplied first candidate. Source filenames, fingerprints, original bytes and source records remain unchanged; local reservations may use a different legal filename. No independent sanitizer, source rekeying or schema migration was added.

Eleven new Windows cases first failed against the existing policy. A further regression test caught an unintended change to Mac's first-candidate behavior and passed after narrowing that normalization to Windows. The final policy/naming/fence/format run passes 73 assertions.

Real NTFS copy tests run through the existing Gmail, Apple Mail, iMessage and WhatsApp stored-attachment repositories. Each exercises reserved names, forbidden characters, case and normalized-Unicode collisions, long Unicode names, interrupted linking, database close/reopen, recovery and repeated reuse of the same reservation token. These are local stored-record checks, not Apple acquisition on Windows or real-provider acceptance.

The Slack consumer regression exposed an existing privileged directory-symlink fixture. It now uses a genuine Windows junction and retains a directory symlink on Mac; the same staging cleanup and outside-file preservation assertions remain. Additional reservation/draft/lease consumer results are recorded in the change's readiness record.

Naming rules follow Microsoft's [file and directory naming conventions](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file). Both TypeScript projects and changed-file formatting/lint pass. Mac native execution remains explicitly deferred. The last full suite was the task19 run, with its failures and subsequent repairs documented there; no full-suite pass or final parity claim is made here.
