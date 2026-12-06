# Windows mail compose checkpoint

Native Windows ARM64 evidence for the task26/27 implementation. Real provider
acceptance, final Mac gates and complete application parity remain open.

## File and tooling fixes

Compose attachment storage built logical source keys with the host path
separator. The safety boundary correctly rejected Windows backslashes. Both
key constructors now use POSIX separators; the existing native containment,
identity, byte/hash, account, revision, attempt and lease checks remain active.

The Windows attachment suite covers Unicode/ampersand paths, retained original
bytes, provider readback, partial-batch rollback, same-size tampering, account
and traversal refusal, real directory junctions, release and immutable unknown
attempts. NTFS alternate-stream selection is refused. Private-copy assertions
inspect real Windows ACLs, permitting only the current user, System and
Administrators; Mac retains its mode0600 assertion. Two file-symlink cases
explicitly skip only when creation returns EPERM. The other checks still run.

The shared QA file-access probe is read-only. The existing composer quit helper
now accepts its actual close-method requirement, allowing the shared native
launcher to use the same leave-prompt handling. The readonly Google QA helper
is explicitly included in tsconfig.node.json after a final broad type check
caught TS6307; the corrected project passes.

## Gmail

The Windows E2E passes with the existing supported Gmail fixture and production
backfill worker topology. It exercises formatted rich text, a Unicode file
picked through the main-owned dialog, provider draft readback, five-second Undo,
restart, recovered attachment bytes and one confirmed send attempt plus one
ordinary Sent record. It uses owned temporary profiles and no real account.

The fixture writer exercises GogGmailWriter's existing argv through its
established in-process fake. This is not a real external Gmail send or an
additional native-helper hosted-release acceptance.

## Outlook

The existing Outlook fixture discarded upload bytes and returned deterministic
filler during readback. Brief correctly reported a conflict. The fixture now
preserves exact bytes for direct and chunked uploads while retaining its seeded
corpus, existing flag and API shapes. A full 256-byte-range test and a multi-chunk
SHA256 roundtrip were red against the unmodified 54ec9990 source in the independent
native checkout, then passed against the fix. No application conflict policy
was changed.

The Windows Outlook E2E passes with separate write consent, rich text, a Unicode
attachment, exact provider readback and Undo. The existing fixture is
process-local, so restart deliberately loses the remote draft. The test verifies
held private content/files, honest missing-draft reporting, explicit Keep as
separate draft and one explicit Send. Outlook's existing accepted state remains
honest; the user-facing read-only Check again confirms the attempt without
another provider send call. The test records one confirmed attempt and one Sent
record.

This send E2E uses the existing in-process backfill fixture setting to share
its in-memory provider model. It does not prove a real Outlook account's normal
remote draft persistence or production-worker send confirmation. Those remain
live acceptance work.

## Verification and remaining acceptance

The combined mail/auth/provider/fixture regression run passed 254 tests, with
two explicit Windows file-symlink privilege skips. The targeted byte/provider
suite passed 23 tests. Gmail and Outlook Windows E2E each passed. Type/style and
record verification are linked in the OpenSpec readiness record.

Real Gmail read/compose, Microsoft tenant registration/admin consent, real
provider outcomes and separately approved recipients remain open. No live
provider writes, publication, PR, merge or archive occurred. The Ask tool
surface is unchanged: fields, search/query semantics and write eligibility are
unaffected by these OS path and fixture corrections.
