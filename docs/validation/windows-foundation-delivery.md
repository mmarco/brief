# Windows development foundation delivery

The Windows ARM64 development and build foundation is delivered and archived at the completed change. Full parity remains incomplete. All 54 original unfinished steps remain in the active add-windows-parity change. The separate WhatsApp progress proposal is outside this delivery.

## Delivered behavior

Native developer tools, required skills, local indexes, explicit worktree setup, isolated dependencies and resources, platform-aware native rebuilds, the Windows development launcher, pinned ARM64 helpers/media, owned process/file boundaries and local unsigned packaging are available. Windows rejects Apple-only acquisition and native actions in main. Mac retains its shared development bundle, native launch path and binding checks.

The user approved the foundation boundary and retained parity follow-up. The signed-in profile remained closed throughout integration and verification; automated checks used owned isolated profiles.

## Final verification

The integrated candidate passed all three required native Windows gates on 2026-10-23:

| Gate | Result |
| --- | --- |
| npm run check | 0 errors, 54 warnings |
| npm test | 9103 passed, 31 skipped; 974 files passed, 4 skipped |
| npm run test:e2e | 193 passed, 94 skipped; all 287 cases collected, no failures |

The complete UI gate took 49.4 minutes. Windows uses one native UI worker and Mac retains three; the dedicated Windows isolation spec still launches two apps concurrently. This does not establish general multiworker resilience. Real-account and Mac acceptance is not inferred from skipped tests.

Fresh unsigned ARM64 packaging passed with two packaged native/PDF smoke cases. Current install/reinstall and the test-only 1.85.999 registration-upgrade flows passed native/PDF smoke before and after replacement (eight installed cases), 435 resource checks, profile sentinel preservation and owned uninstall cleanup. The app ran with System32-only PATH. The previous-version fixture uses the current payload, so it proves installer identity/version replacement rather than historical schema migration. Exact hashes and sanitized flow receipts are in [the delivery record](windows-foundation-delivery.json).

## Integration repairs and limits

A real PowerShell descendant exposed setup cancellation settling too early. Setup now awaits the existing Job-object owner, including cold pre-install host bootstrap. Its new regression failed before implementation and passed afterwards alongside existing ownership tests. Initial compiler invocation still precedes the owner; abrupt interruption can leave compiler/staging work, while verified parent-only promotion protects the previous artifact.

Measured cold ARM64 image creation took 10.266 and 10.735 seconds before normal helper output/exit. Windows media helper version verification now allows 20 seconds per executable; Mac remains at five seconds. Hashes, content probing, conversion/acquisition budgets and owned cancellation settlement are unchanged. An eleven-second startup regression failed then passed; a hung check still waits for owned close. No particular security product is established as the cause.

Current main's Gmail-star shell cases use the existing portable transport on Windows. New E2E cases use owned profiles and the native launcher, preserving assertions and Mac paths. Settings' Windows return check awaits its initial Today view and captured frame measurement; its 500 ms limit remains. Cold first-reader latency of 592–770 ms stays open for parity acceptance. Messaging Keep/restart checks preserve every held record ID while allowing valid arrivals; Delete requires zero live account rows and intentionally permits opaque registry tombstones.

Earlier complete E2E runs had 188 passed/94 skipped/5 failed and 190 passed/94 skipped/3 failed. A subsequent serial run also reproduced the Threads badge failure. Event/IPC traces showed its test reading partially committed messages before initial import completion; the helper now awaits the exact account's public completed-import summary before the unchanged five-second badge assertions. All three cases passed twice, then the complete gate passed. Earlier red receipts remain under .superpowers/sdd/tasks/task44-*; focused passes did not replace aggregate verification.

## Records and remaining acceptance

Two new main specifications and nine requirements across four existing capabilities were synchronized with no removed scenarios. All six deltas matched; main-spec validation and strict foundation/follow-up validation passed. All 103 foundation tasks are complete. Source verification matched 460 frozen build inputs; the final branch risk review is recorded with the PR.

MCP surface: no change to tool read/match/return rules, handlers or prompts; platform availability and local file handling only. No additional Tier 1 trigger was introduced.

Gmail exceeded 1325 acquired records and the linked WhatsApp handoff produced 3154 records in earlier bounded observations. These do not complete live-source/send acceptance. Dedicated eight-source and supported-write acceptance, cloud/local model checks, affected Mac execution, actual automatic managed-worktree setup and cold first-reader acceptance remain in add-windows-parity. Local app packages remain unsigned and unpublished.
