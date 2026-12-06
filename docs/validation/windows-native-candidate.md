# Windows ARM64 development handoff

Brief 1.86.1 is running from the Windows implementation worktree at source candidate `0a950bbab2360d0cd57fab17d093be0654ed7dde`. The user requested this development build for manual account sign-ins and deferred Mac and live-model acceptance. Full parity, integration and OpenSpec archive remain open.

The development app was launched through `npm run dev`, with fixtures disabled and a new persistent profile at `%USERPROFILE%/.local/share/brief-dev/profiles/windows-dev-2026-10-21`. This profile is for the user's account sign-ins in Settings; it is not an automatically cleaned test profile. The ordinary Brief profile was not opened or changed. No provider credentials or stores were copied.

## Current native evidence

| Check | Result |
| --- | --- |
| `npm run check` | Exit 0; both TypeScript targets and formatting pass; ESLint 0 errors/54 existing warnings |
| Full unit suite | 8,941 passed, 0 failed, 31 skipped; 959 files passed/4 skipped |
| Complete serial fixture E2E | 174 passed, 2 failed, 38 skipped; 42.2 minutes |
| Both failed files, unchanged focused rerun | 4 passed, 0 failed, 0 skipped; does not replace the failed aggregate |
| Native package commands | ARM64 unpacked and unsigned NSIS builds pass |
| Unpacked native/PDF checks | 2 passed with System32-only PATH |
| Owned installed lifecycle | Both flows pass; 435 resources verified at each stage, 8 native/PDF smoke cases |
| Fresh managed worktree | Explicit Full setup, current warm Full and Doctor pass with appReady true |
| Worktree isolation | Two distinct index identities; 6 physically independent native/helper files with one link each |
| Semantic dependency-lock drift | Doctor refuses readiness after an owned lock mutation and returns ready after exact restoration |

The fixture aggregate failures were an Open record menu detaching during Chat navigation and a third-target Slack fixture send whose post count remained 2 instead of 3. Both complete test files then passed on the same source without assertion changes, retries or timeout increases. Their aggregate failures remain unresolved; this candidate does not have a passing final E2E gate.

The final review found a Windows main-window lifecycle defect. Native tests first reproduced it, then passed after the main window was explicitly owned and Windows quit began before destroying the renderer. The full unit run also exposed a shared helper-cache directory creation race; deterministic native filesystem interleavings reproduced it before the narrowly handled EEXIST fix. The current full unit result includes those regressions.

## Artifact identity

The local, unsigned and unpublished installer is `release/windows-arm64/Brief-1.86.1-windows-arm64-unsigned-setup.exe` (197,003,840 bytes).

SHA-256: `92baa59b5f6770e7e6c366ba12a00f49d5041cd3539be8abc8193f869f05daf8`.

The 1.85.999 upgrade fixture uses the current application payload and exercises installer registration replacement. It does not prove historical schema migration. Both owned install flows preserved their custom profile sentinel and removed their installation/registration afterward. The earlier accepted installer is preserved under `release/windows-arm64/history/`.

## Remaining acceptance

Manual source sign-ins and real-account/provider behavior remain to be exercised. Automated live sends require an explicitly scoped test account and recipient. Live-model endpoint/backend configuration and Mac validation are deferred by the user; none is reported as passed. Codex automatic managed-worktree setup and a fresh frontend session using those MCP connections have not been observed.

Automatic approval review rejected unrestricted live-account E2E because dedicated account/profile and send scope was missing. The fixture gate and manual development launch are separate from that unrun acceptance.

The whole-range risk scan exceeded its 300-file analysis ceiling. Four partitioned scans cover all 419 eligible changed files, with their unsupported files, truncation and metric findings retained; this is not a clean whole-range zero-finding claim. Ask/MCP handlers, fixed Ask rules and ordinary retrieval semantics have no net change against the reconciled main. No real-model Tier 1 pass is claimed.

Exact artifact, installer, worktree, index, risk and launch receipts are retained in [the current machine-readable record](windows-native-candidate.json). Earlier dated validation documents retain their historical scope. No app release, PR, main merge or OpenSpec archive was performed.
