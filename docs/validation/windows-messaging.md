# Windows messaging validation

Native Windows ARM64 checkpoint on 2026-10-20, based on 9fe8b030.
All app profiles and helper stores were owned temporary fixture data.

The Slack and WhatsApp locators select pinned .exe files on Windows and retain
the existing bare executable name on Mac. Development overrides and fixture
guards keep their existing precedence; packaged builds ignore them.
The new path matrix failed before the change. Four actual ARM64 helper
executions pass from development and simulated packaged Unicode resource paths
with only System32 on PATH. This is a resource-location probe, not installed-app acceptance.

The focused source/store/send/worker matrix passes 118 tests, with no skips.
The two lifecycle E2Es pass acquisition, restart, Keep and Delete.
Slack's two send E2Es pass five target kinds, canonical replies, rich mentions,
second-workspace isolation, Inbox draft resumption and file refusal.
WhatsApp's twelve send/recovery E2Es pass exact native quotes, separately
approved fixture recipients/groups, partial membership, mentions, two accounts,
image/document uploads, explicit remaining parts and uncertain restart without
automatic resend. Existing assertions check private attempts and exact native
receipts before normal message publication. The native launcher owns process
cleanup. These are existing fixture modes, not real provider sends.

Node TypeScript and changed-file lint pass. Mac execution remains deferred to
task 37. Real embedded Slack sign-in, WhatsApp linking, real files/groups and
separately approved recipient sends remain unperformed. Hosted immutable
helper distribution also awaits authentication. Historical rare Go helper
crashes still require the cold/stress validation in the final gates.
Task 28 remains incomplete until that acceptance exists.
