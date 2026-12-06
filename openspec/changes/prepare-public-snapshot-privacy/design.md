# Design

## Context

The main-process Apple Mail QA owner checks a private per-run manifest, an isolated temporary profile, the account, sender and outgoing envelope. Its source contains the one permitted recipient. The real Google Calendar test and validation evidence also identify a maintainer account. The inspected Brief worktree and the remote default branch have diverged.

## Approaches

The maintainer selected a reviewed snapshot with fresh history. A history rewrite would require reviewing historical commits and coordinating references that other checkouts use. A snapshot lets the maintainer select the files, images and provenance that contributors need.

The maintainer requested the proposed local recipient configuration. Trusting the per-run manifest alone would let its author choose the destination. Use an independent private setting to retain the current two checks.

## Decisions

- Base the export candidate on a named commit of the private default branch. Apply the cleanup in isolation. Record the commit and the selected tracked paths in the private review evidence. Keep unrelated worktree commits separate.
- Read one expected recipient in the main process from an explicit developer-local setting, proposed as `BRIEF_APPLE_MAIL_QA_RECIPIENT`. Use the existing local development configuration path. Require an exact match with the manifest and the outgoing To address. Reject missing, malformed, multiple or mismatched addresses. Keep the existing development, filesystem, account, sender, Cc, Bcc and explicit-send checks. Keep the recipient out of IPC, logs, process arguments and packaged configuration.
- Configure the live Calendar check from a local expected-account value. An absent or mismatched value must preclude access to a real account. Use reserved example addresses and synthetic identities in fixtures.
- Review tracked text, test inputs and current specifications in the candidate. Replace personal paths with portable paths. Remove private mailbox, account and record identifiers from retained evidence. Preserve each historical outcome and limitation. Use the same synthetic identity across tests that depend on equality.
- Build the export from explicitly selected tracked files. Omit private QA archives and design captures by default. Inspect each selected image visually and review nested archive members. Record private exclusions outside the export. Keep upstream attributions and notices.
- Verify the export offline. Check for private account values using local comparisons that report only locations or counts. Inspect printed reports and distributed assets. Check documentation links and any tests that use retained assets. Record the actual files and platforms checked.

## Scope and trade-offs

This change covers the Brief snapshot inputs and the development-only QA checks. The helper assessment concerns reuse of their existing code. Helper publication, hosting, VitePress installation and the maintainer's license commit are separate work. The snapshot approach keeps existing private Git history and GitHub discussions in place.

## Acceptance

Use synthetic identities, fake delivery and owned temporary profiles for tests. Verify a matching authorization and rejected requests at the normal QA entry point. Verify that packaged and ordinary compose behavior preserve their existing boundaries. A later real-account run requires its existing authorization. A clean scan is evidence for the selected files. It cannot certify an uninspected image or archive.
