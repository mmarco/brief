# Windows source capability boundary (task 9)

Implemented in the existing managed Windows ARM64 worktree on 2026-10-19,
based on task 10 commit `7b459fc1dff63c1206b10b4dfd241d2614593c91`.

The shared capability policy exposes eight acquisition sources on Windows and
all thirteen descriptor kinds on Mac. Stored source kinds and readers remain
complete. Main rejects unsupported Connect/Reimport, native-open, permission
and Send requests with `source-platform-unsupported`, after trusted-sender
and strict argument validation and before native/provider acquisition.

The source registry retains display, cancellation and retention owners, but
suppresses Apple resume/housekeeping. Raw Contacts/Calendar loaders and lazy
boot/FDA facts do not enter their native implementations on Windows. Apple Mail
compose and Apple attachment Retry use the same policy. Held enabled Apple
accounts are omitted from scheduled due/attempt paths without disabling or
deleting their stored accounts. Normalized Apple URL schemes are blocked at
both IPC and renderer window-open entry points; HTTPS and Mac links remain
supported.

Renderer capability IPC and presentation belong to task 15. An unused
ahead-of-caller IPC declaration was removed after the existing declaration
test exposed it; task 9 adds no test-hook exception. Runtime/helper loading,
Windows media resources, packaging, E2E startup and real-source acceptance
remain later tasks. No Brief app was launched and no real profile was changed.

## Acceptance and review

- RED: missing capability API, then unguarded existing owners. The new raw
  loader, compose and attachment Retry tests also failed before their guards.
- Fresh read-only review found two Important gaps: Apple scheduler retries and
  Apple links bypassing main IPC through window-open. Five additional regression
  cases failed before the fixes and passed after them, in one fix pass.
- Final focused run: **184/184 passed**, twelve files, including the shared/main
  capability tests, native/review boundary tests, source registry, boot, IPC
  registry/domains, sync runtime, external links, window and Calendar refusal.
- Both TypeScript projects pass. ESLint passes for changed TypeScript files.
  Changed-file Prettier also passes. All 63 Node tooling tests, strict OpenSpec
  validation and diff whitespace checks pass.
- Mac permission/URL/scheduler fixtures now explicitly describe Mac host
  behavior. Calendar fixtures load host SQLite before mocking the Mac permission
  flow. The owned FDA path fixture uses host path construction. No assertions
  were relaxed and no product authorization gate was weakened.
- Review did not judge renderer consumption, helpers/native dependencies,
  runtime/E2E launch or Mac-host acceptance. There were no Minor findings.

Native commands use the pinned ARM64 Node executable with the installed
`node_modules/vitest/vitest.mjs`, `prettier/bin/prettier.cjs` and
`eslint/bin/eslint.js` entry points. The focused files are:

```text
src/shared/web/platformCapabilities.test.ts
src/main/platform/capabilities.test.ts
src/main/platform/nativeCapabilities.test.ts
src/main/platform/reviewBoundaries.test.ts
tests/sourceRegistries.test.ts
src/main/bootConnectors.test.ts
src/main/ipc/registry.test.ts
src/main/ipc/domains.test.ts
src/main/sourceSyncRuntime.test.ts
src/main/externalUrls.test.ts
src/main/window.test.ts
src/main/sources/apple-calendar/connectRefusal.test.ts
```

## Product gates and remaining validation

The final full Windows unit suite exited 1: **8,251 passed; 372 failed; 8 pending/skipped; 8,631 total**,
across 102 failed files. Every failed test name is recorded in [the failure inventory](windows-capabilities-failures.md).
The full suite was repeated after the review fixes because scheduler and URL
owners changed. The earlier run was 8,239 passed, 379 failed and 8 pending;
that intermediate result is not the final snapshot.

The existing Mac compose QA tests still require genuine Mac authorization.
Two scheduler diagnostic assertions and two IPC declaration path assertions
also fail on Windows in unchanged baseline tests. The full `npm run check`
previously passed type checking and then failed on 2,228 checkout CRLF formatting
files; this slice does not rewrite the repository wholesale. E2E is unrun
because its Mac preparation/launcher adaptation remains later work.

Task 10's genuine Mac clean-install validation was explicitly deferred by the
user and is still required before merge. The three product gates and real Mac
regressions are not waived. This checkpoint establishes the task 9 boundary;
it does not establish a runnable or merge-ready Windows app.

MCP surface: unchanged. Stored fields, retrieval/search rules, tool handlers,
Ask prompt building and frozen evidence semantics are unchanged.

Change-risk review: repowise flagged the existing content IPC factory length,
boot branching and compose conditional. These size/complexity findings were
inspected; the changes retain existing owners and add central guards. No
functional defect was reproduced beyond the two fixed reviewer findings.

The two WhatsApp worker names absent from the task 10 failure inventory failed with whatsapp-send-file-lease-changed (one also had EPERM cleanup). Both passed in a targeted native rerun without code changes: 2 passed, 10 unmatched tests skipped. The full-run total remains 372 failed; this rerun does not turn that gate green.
