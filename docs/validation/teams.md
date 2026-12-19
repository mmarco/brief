# Teams browser validation

The production worker reads Teams history in 2 passes: the browser storage of the Teams client, then the history pass of `import-full-teams-history` (cold clear, self-chat step, page read through `backwardLink`). The native adapter checks each selected chat, channel and reply target. The check uses an isolated profile. It reports counts and booleans only.

Get permission for the test account and conversations before using a real provider. Keep accounts, message IDs, private links and test results outside the repository.

## Verify chat read positions

1. Use the signed-in isolated profile from the identity check below. Leave the test chat closed in Brief.
2. Run `npx tsx scripts/browser-session-check.ts --profile "<test-profile>" --source teams-positions --diagnose`.
3. Check the stable sample count. The diagnostic checks the member before and after each sample. It opens no chat and rejects marker writes.
4. Choose a quiet chat with an incoming last message and no local choice. Keep a second chat unchanged.
5. In native Teams, mark the first chat unread. Compare the exact target, position and bookmark across 2 stable observations. Confirm the Inbox badge and Unread count.
6. Read the chat in Teams. Verify the same ID after the next healthy sync and after restart. Repeat the cycle. If a new message arrives, discard the trial.
7. If the message menu offers Mark as unread, test an earlier incoming message separately. Verify the affected range before accepting that form.
8. Test channel posts and replies only with an authorized channel. Compare 2 independent threads. Restore initial states. Record only redacted results.

The command reports an aggregate. Use the separate live comparison and the Inbox to confirm an individual transition.

## Run the identity check

1. Choose an empty test directory outside the Brief data folders.
2. Run `npx tsx scripts/browser-session-check.ts --profile <dir> --sign-in microsoft:1`.
3. Sign in to the work account. Close the sign-in window.
4. Run `npx tsx scripts/browser-session-check.ts --profile <dir> --source teams-identity --diagnose`.

The check compares the signed-in Outlook user and tenant with one Teams work membership and the visible Teams profile address. Reject a missing or ambiguous membership, a guest or an identity mismatch. Use `BRIEF_TEAMS_SELF_CHECK=1` with `--diagnose` only for an authorized self-chat test. This option searches for the Outlook address and opens the unique result marked You. It accepts only history for `48:notes` from the verified user.

## Verify storage with a real self-chat

Use the isolated profile from the identity check. Close the sign-in browser first. Use a self-chat that contains a deleted test message. In PowerShell, run these commands in a dedicated shell.

```powershell
$env:BRIEF_TEAMS_TEST_PROFILE = '<dir>'
$env:BRIEF_TEAMS_SELF_CHECK = '1'
npx vitest run tests/teamsSelfRead.test.ts
```

The test reads the conversation twice. It passes only deletion records through the connector into an in-memory database. The test uses local checkpoints. It does not test provider pagination.

For an authorized lifecycle check, choose eight random uppercase hexadecimal digits. Set `BRIEF_TEAMS_LIFECYCLE` to those digits before the test. In a separate Teams window, send `Brief Teams check XXXXXXXX` to yourself. Replace the eight X characters with the digits. Run the same test. After stage 1, append ` revised` to the message. After stage 2, delete that message. Each change has a 35-second window. If the test fails, delete only the labeled test message. The test does not send, edit or delete messages.

## Controlled checks for saved content

The Electron check opens Conversation details, sets and resets a conversation rule and checks focus return. It stars one reply, opens it from Starred and removes the star. Database tests cover Contact ambiguity, hidden Contacts, team account isolation, direct and mention rules, and suppression of stale search matches. The Teams backfill runner uses a controlled read port. It exercises interruption, resumption and old-root replies without activating a production source. The priority evidence reader checks consent locally. The controlled matcher tests cover stored Teams decisions and invalidation. They do not prove live scoring.

## Outbox recovery

Run `npx vitest run src/main/ipc/teams.test.ts src/main/sources/microsoft/teamsActions.test.ts src/db/teams/teamsDrafts.test.ts`. The isolated database test closes and reopens the database after dispatch fails. An unresolved attempt locks the matching draft. The test checks that another submission cannot dispatch. Confirmation and cleanup of the matching draft occur in one transaction. A failure before dispatch leaves the draft editable. Sent uses only held own messages and removes deleted messages. These tests do not establish native send permissions.

## Release blockers

Verify that background reads preserve sender receipts. Check this with a controlled sender. The unread-position proof of the history pass covers only the user's own unread position (`import-full-teams-history` decision 4), so this check stays open. Verify paging, older threads and access loss with read-only channel checks. Use fixtures for channel posts and replies until a test channel has explicit authorization. Never create, rename or delete a channel. Do not infer complete coverage from startup responses or a self-chat read. Complete coverage comes only from the saved position of each selected conversation.

The automated connector, storage and action regression tests use local fixtures. They do not establish provider support for those operations. The Microsoft settings row shows separate Teams controls for work accounts. Teams starts off. Select individual conversations or import the available catalog. The backfill worker rejects a read without a verified history adapter. The native adapter checks chat controls before dispatch. Local retention, search and Ask citations use the saved records.

The action boundary rejects requests without an authorized main process adapter. A controlled adapter verified the account generation before and after authorization. After a restart, reconcile a pending attempt only against one matching provider observation. A send requires a provider correlation. Missing or conflicting evidence leaves the attempt pending. Never repeat an uncertain action automatically. File upload still requires a main process grant and provider evidence.

## Check the saved conversation flow

Run `npm run test:e2e -- e2e/chat-navigation.spec.ts --grep "Teams saved" --workers=1`. The test uses an isolated profile and fixture data. Check the channel and thread screenshots in the Playwright output. This test covers source selection, route selection, the private channel label, wide and compact thread views, focus return, Favorites, an empty chat, search links to replies and separate drafts. The test switches to a retained iMessage conversation and checks that the rail starts a new trail. It returns to Teams and checks the reply draft. Back returns to the search results. Forward restores the exact reply and draft. In the shared thread pane, the test checks Unfollow and Follow. In Inbox, it opens the reply draft from Drafts and discards it. It checks the Threads card, the Sent row in the shared reader, the Brief star and the Starred row. It checks that Teams posts join the one Standard list. A Teams row opens in the shared reader, and Close reader returns to the Inbox list with the row in view. The test does not check a return to page 2 of Threads with a reply draft. No Electron scenario checks that step for Teams in the shared Threads feed. The test does not establish provider access.

Run `npm run test:e2e -- e2e/inbox-conversations.spec.ts --grep "Teams rows join" --workers=1` for the shared Inbox list (unify-teams-shared-surfaces). The test uses an isolated profile and fixture data. It checks that Teams rows join the one Inbox list, that the list keeps its height after the Teams rows load, and that a Teams row opens in the shared reader.
