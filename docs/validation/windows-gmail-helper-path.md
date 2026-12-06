# Gmail helper lookup and status errors on Windows

Date: 2026-10-22. Implementation worktree based on 70f697ae; this is a development repair within add-windows-parity, not final Windows parity acceptance.

## Observed cause

Google sign-in completed and the Calendar and Contacts imports succeeded. Gmail alone showed source-check-failed. Temporary worker diagnostics restricted to safe error class and source location first identified GogBinaryMissingError. The native helper existed under the worktree's resources/gog directory.

The native launcher runs out/main/index.js. Electron identifies that entry directory as its app path, while the launcher supplies the actual checkout through BRIEF_DEV_PROJECT_DIR. Gmail resolved its helper relative to the app path and therefore searched under out/main/resources/gog. Slack, WhatsApp and reader media already use the supplied worktree root.

The development Gmail resolver now uses that same root, with app.getAppPath as the fallback. Explicit helper overrides, fixture handling and packaged-resource precedence remain in their original order. Packaged Mac behavior is unchanged.

## Subsequent live result

After the lookup repair, the running development app reached the helper. Its getProfile operation then exhausted rate-limit retries: the pinned helper returned exit 7, classified by the existing runner as HTTP 429, and the worker reported GmailRateLimitError. No successful Gmail import is claimed; the bounded read-only status check found zero Gmail records.

The worker sanitizer previously preserved the error category but collapsed both helper absence and Gmail throttling to source-check-failed. It now retains fixed gmail-helper-missing and gmail-rate-limited codes. The Gmail row maps these to actionable messages without exposing helper paths, provider response text or credentials. Existing retry/backoff behavior remains.

The exact quota type and reset time were not established. Google documents several possible causes for Gmail 429 responses, including per-user bandwidth and concurrent-request limits; these are not all project quotas. See [Google's error guide](https://developers.google.com/workspace/gmail/api/guides/handle-errors). No quota or billing setting was changed.

## Verification

Two helper-path regressions failed before the lookup fix, including executing the native helper with Electron's out/main launch layout. Four further regressions failed before the error-code/status fix. All 126 focused tests then passed, covering native ARM64 execution, packaged precedence, explicit overrides, existing writer/process behavior, worker-envelope serialization and private-data redaction.

Both TypeScript projects, changed-file ESLint and formatting pass. The final full unit command exits 1: 8,946 passed, 1 failed, 31 skipped across 958 passing files (963 files total). The failing test was tests/windowsMediaRuntime.test.ts (preview-timeout); it passed unchanged on a focused rerun. The full-suite failure remains recorded and is not replaced by that rerun. The initial whole-repository check was cancelled during diagnosis; only the stated TypeScript and changed-file checks are claimed for the final repair. E2E was not rerun. The focused reviewer found no actionable Critical or Important issue. Review did not establish quota recovery, Mac execution, full Windows parity or merge readiness.

All temporary worker instrumentation was removed. The account was reused through normal npm run dev launches and ordinary acquisition. No profile migration, reset or crash test was performed, no real send was attempted, and no credential or source body was added to Git. Both .env files remain ignored.

The earlier aggregate E2E failures and deferred live/model/Mac acceptance remain open. The local installer predates this repair; it is not described as a rebuilt artifact.

Exact results and source hashes are in [the repair receipt](windows-gmail-helper-path.json).
