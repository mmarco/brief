# Tasks

## 1. Establish the six visual tests before changing the UI

- [x] 1.1 Use the pinned [reference inventory](references/README.md). Read the current implementation base and intersecting navigation/email changes. Record affected owners and use the project’s indexed risk checks before editing existing code. Verify from this change directory with `shasum -a 256 -c references/SHA256SUMS`. All six must match.
- [ ] 1.2 Extend the isolated Electron fixture infrastructure behind `e2e/assistant-workspace.spec.ts`, `e2e/inbox-conversations.spec.ts` and `e2e/helpers/emailComposeFixture.ts`. Seed the exact synthetic sessions, records, counts, record types and timestamps in the inventory, then reach each state through normal user controls. Verify a second run starts from the same data and no real profile, provider or model is involved.
- [x] 1.3 Add a focused Electron visual spec and reproducible diff command for the six exports. Implement the full-frame and per-region checks in the inventory. Make the reference lookup survive OpenSpec archive, or move the identical files with their hashes to the owned test fixture directory at integration. Emit actual, expected, diff and structured pixel counts. Verify the current UI fails, a reference compared with itself scores 100, and moving a small control fails its own crop even if the full frame passes.

## 2. Dock Assistant in the shell

- [x] 2.1 Start with failing `TopBar`, `AppShell` and navigation tests for closed/open geometry, one accessible trigger and the active host destination. Remove Assistant from wide navigation, rail and compact sheet. Add the compact ink button, expanded dock-width header and X. Keep the host mounted across toggles. Verify the closed and open layouts at 1440 × 1100 and run `npm run test:e2e:targeted -- --spec=e2e/navigation-collapse.spec.ts --spec=e2e/chat-navigation.spec.ts`.
- [ ] 2.2 Bind the dock to the existing Ask session owner. Share session events, composer and transcript with routed Ask and preserve Contact, branch, citation, Stop, retry, configuration refusal and explicit Search handoff behavior. Verify with `npm run test:e2e:targeted -- --spec=e2e/assistant-workspace.spec.ts --spec=e2e/ask-streaming.spec.ts --spec=e2e/search-ask-toggle.spec.ts --spec=e2e/navigation-no-replay.spec.ts`. Closing, switching pages and reopening during a stream must yield exactly one answer.
- [ ] 2.3 Add New chat, searchable History and in-dock Back using the existing saved-chat owner. Test search beyond the initial page, Contact-linked sessions, deleted chats, empty results and load errors. Verify an existing chat resumes, starting fresh retains it in History, and switching views preserves unsent text, scroll, host selection and keyboard focus.
- [x] 2.4 Add screen-aware suggestions through the existing editable question path. Use frame 2a for Inbox and a separate meeting fixture for decision/follow-up prompts. Verify suggestion activation populates the editor and submit is the first model call.

## 3. Attach local records to a question

- [x] 3.1 Add the + trigger, anchored searchable popover and removable chips inside the shared Assistant composer. Use the local reader catalog, typed identities and existing accessible controls. Verify with keyboard and pointer that email/meeting/note results render, duplicate selection has no effect, hover/focus exposes one chip’s X, Escape restores focus and opening the popover changes neither transcript nor mail editor bounds.
- [ ] 3.2 Extend Ask’s typed turn input, main validation, prompt builder and evidence owner for explicitly attached records. Test an older saved session, a follow-up with changed chips, a stale selection, account deletion and purge during processing. Verify one submitted turn uses exactly its accepted references and the existing chosen backend; stale asynchronous responses cannot attach another record or disclose removed evidence.
- [x] 3.3 Connect Write for me in an eligible mail draft to the editable Ask draft with its selected email. Preserve any active question and mail draft through the handoff. Verify activating it sends neither a model request nor mail, and leaving Assistant restores the exact recipients, target, mode and text.

## 4. Implement source-specific reply interactions

- [x] 4.1 Extend Inbox reader and mail composer tests before changing `InboxEmailThreadReader`, the header, `ReaderReplyBox` and `MailReplyBox`. Render the adjacent Reply, Reply all, Forward actions after the message and the Gmail or Apple Mail source link in the source heading. Wire each to existing native target and authorization owners. Verify exact recipients, subject/thread behavior, Forward editing, account-aware external opening and unavailable sources. Run `npm run test:e2e:targeted -- --spec=e2e/email-compose.spec.ts --spec=e2e/inbox-conversations.spec.ts`.
- [ ] 4.2 Implement the inline draft layout for both short and overflowing mail, including restored local drafts and errors. Exercise typing, paste, deletion and dock/viewport resizing. Verify body height increases then caps, its scroll position changes past the cap, and recipients, footer, Send, saved state and recovery remain usable. Compare frames 2a and 2b and run `npm run test:e2e:targeted -- --spec=e2e/inbox-reader-layout.spec.ts --spec=e2e/email-compose-recovery.spec.ts`.
- [x] 4.3 Present the existing channel composer and replace channel contents with the shared Thread reader on Reply or reply-summary activation. Keep one parent, ordered replies, canonical thread target, Back and separate drafts. Omit the checkbox. Verify explicit Send through an isolated writer spy records one thread send with its parent timestamp and no broadcast flag. Back must restore the original channel draft, anchor and focus. Run `npm run test:e2e:targeted -- --spec=e2e/chat-threads.spec.ts --spec=e2e/slack-send.spec.ts`.
- [ ] 4.4 Apply the inline non-email field treatment only where the source supports it. Verify WhatsApp quotes, iMessage native actions, offline/disabled reasons, keyboard Send and unknown delivery retain their owners’ behavior. Exercise a thread reply draft and an Assistant follow-up simultaneously and verify that neither composer can send or clear the other.

## 5. Accept the integrated change

- [ ] 5.1 Reproduce all six states on the final candidate. Publish the comparison table and native-size image diffs using the fixed scoring contract. Verify **each** full capture and **each** named crop scores at least 95% before rounding. Also inspect the sign-off-to-actions gap, aligned dock edge, popup anchor, chip removal, thread target, and keyboard focus in the running app. Record the authorized checkbox omission in frames 4a and 4b.
- [ ] 5.2 Run compact, 200% zoom and dark-mode checks for focus order, independent scrolling, no horizontal overflow, nested Escape, reachable actions and host restoration. Verify source inspection, Contact Ask, routed Search-to-Ask and local drafts through the existing targeted Electron suites. Use fixtures and record unsupported platform checks explicitly.
- [ ] 5.3 Update `docs/DESIGN.md`, `docs/ask.md`, `docs/inbox.md`, `docs/chat.md`, navigation guidance where its contract changed, and the user-facing changelog. Review Ask tool/argument descriptions, TOOL_GUIDE, fixed instructions and `brief-mcp-tools` against the resulting prompt/evidence behavior. Run the authorized Tier 1 real-model check for changed prompts under the validation reference. Record what Ask can read and the resulting MCP surface assessment.
- [ ] 5.4 Complete independent review per the project workflow. Integrate fixes and current main, then run strict OpenSpec validation, affected file checks and targeted Vitest and Electron tests. The maintainer requested targeted tests only for this implementation on December 3, 2026. Record the candidate, visual results, targeted outcomes and platform limits. Follow the repository’s merge, owned dev-bundle smoke, Subframe sync and archive procedures when shipping.


## Local verification on December 3, 2026

The working tree targets version 1.87.0.0 on base `4c1b7fa4`. The six captures use an owned macOS arm64 Electron profile with synthetic mail, Slack messages, meetings, notes and chats. The comparison report links each native Subframe export, Electron capture and pixel diff. Rebuild it with `npm run test:e2e:targeted -- --spec=e2e/assistant-dock.spec.ts`, then `node scripts/compare-assistant-dock.mjs test-results/assistant-dock/actual`.

The six-state interaction test passed. It exercises the growing and shrinking email editor, the anchored context picker, per-chip removal, independent thread and Assistant drafts, searchable history, screen-specific meeting suggestions, compact keyboard dismissal and Write for me. The focused Vitest selection passed 235 tests across 12 suites. Follow-up runs passed the reader-anchor tests and the 41 shell tests, including retry after a History load failure and deletion of the final saved chat. TypeScript and file-scoped ESLint passed. The six-source reader test passed the split and expanded layouts, dark appearance and 200% zoom. Separate targeted Electron runs exercised provider drafting and recovery, Slack thread sends, Search-to-Ask handoff, streaming and navigation.

The Ask tool catalog retains its nine read-only tools. Each model dispatch checks the eligibility of explicitly attached record IDs. The Ask flow regression covers replay after removal. The seven Tier 1 real-model cases skipped because this shell has no configured test key. Verification used targeted suites as requested. Windows visual acceptance remains open.

The largest shared difference is the Inbox list, which scored about 83%. The long email draft and the open thread composer also fall below 95%. The approved thread-only behavior omits the broadcast checkbox. The pixel comparison counts that difference. Brief also uses the current Slack activity for Inbox rows, keeps the existing Inbox pager and shows real composer readiness. The 95% gate applies separately to every frame and crop. Keep the proposal active while it fails.

| Frame | Full-frame agreement |
| --- | ---: |
| 1 | 93.338% |
| 2a | 92.797% |
| 2b | 90.307% |
| 4a | 93.432% |
| 4b | 93.123% |
| 5 | 93.725% |

## 6. Refine startup and sender hover

- [x] 6.1 Start each desktop launch collapsed. Verify manual expansion, pointer hover, relaunch and compact navigation.
- [x] 6.2 Anchor the Inbox attention card to the visible sender name. Verify the source mark, subject and empty header space select the row and do not open the card.

- [x] 6.3 Verify Apple Mail on macOS with the owned fixture. Exercise Reply, Reply all, Forward, recipient and subject selection, draft restoration, editor growth and shrinkage, 200% zoom and Write for me. Verify that one explicit Send produces one accepted fixture attempt.
