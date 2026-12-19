# Gmail — detail AGENTS.md points to

See also: Gmail validation.

Each Inbox read check reserves up to 10 of its 25 places for the newest messages. The remaining places
advance through earlier mail by timestamp and record ID. Both checks stay inside the last 30 local dates
and the import window. A missing message cannot establish a read.

The existing read-only source lane also reads the muted threads with a search
for `is:muted` in the account's Gmail page (`readMutedThreadPage`), thread ids
only, without message bodies. Complete current-generation snapshots replace native-thread mutes;
failed/partial walks retain positive facts and withdraw complete coverage. Archived
mail alone never proves muted. Local conversation overrides and exact-record stars
remain separate; acquisition changes no Gmail label, unread flag or source payload.
Capability and live evidence.

### Gmail

- `GmailSourceConnector` (`src/connectors/gmail/source-connector.ts`) and
  `src/main/gmailSourceDriver.ts`, migration 013's `gmail_*` tables.
- **Account identity is the verified, trimmed/lowercased mailbox**
  (`gmailMailboxKey`, which IS `googleAccountKey`); plus tags and dots are
  never collapsed. Several mailboxes import side by side: activating one never
  disables another (`activateGmail` over `activateAccount`,
  `src/db/gmail/gmailAccounts.ts`; add-multiple-google-accounts). Each account keeps
  its own import window (`gmail-config.json` v2 `accounts`, `gmailWindowDays`);
  the top-level `backfillDays` is only what the next Connect offers.
- **Run slots are per source account:** `gmail:<accountId>`,
  `gmail:files:<accountId>`, `google-calendar:<accountId>`,
  `google-contacts:<accountId>`, `google-drive:<accountId>`, plus one `google:sign-in` slot (one Google
  sign-in at a time; a second is refused). Each Google app of each account has
  its own queue (`google:<sourceAccountId>`, show-import-progress D6), so
  accounts and apps run side by side. The apps of 1 account take turns on the
  account's 1 page (the page lease, D1). Cancel names the account
  (`brief:cancelConnect(id, { accountId })`) and leaves it disabled with its
  browser session kept, which reads as paused; there is no `gmail-paused` marker
  (boot removes the old file).
- **Bodies are the real MIME part, never the snippet.** `mime.ts` selects the
  body part (text/html preferred, then text/plain; attachments never count;
  `attachmentId`-only → not downloaded); Google's snippet is only the `preview`.
  If `body === preview` ever comes back, the fetch layer silently fell back to
  metadata. Selected attachment-backed text/HTML hydrates message bodies.
  The stored HTML body is the source of the original email view in full
  readers (native-email-rendering); `normalized_body` stays the sanitized
  text for Search, Ask and MCP, without hidden elements (normalization 2).
- Brief automatically downloads message attachments with a known size below the size limit in **Settings → Automatic downloads** (25 MB by default). Choose Download for larger files or files with an unknown size. Standalone Drive files stay online.
- **Reads use the account's signed-in Gmail page** (add-browser-session-sources
  D5, D5a; `src/connectors/gmail/browser/client.ts`). The client loads the Gmail
  web app for the account (`authuser`), observes the app's own sync call, and
  calls the list call (`/i/bv`), the detail call (`/i/fd`) and the raw message
  again from inside the page. The list call has 2 answer forms, and the client
  reads both. The raw RFC 822 message goes through the existing MIME parser and
  mapper. Header values and cookies stay in the page. Each request is checked
  against `GMAIL_READ_CALLS` before it starts. The client never opens a message
  view and never calls the sync call that changes state, so an import never
  marks mail as read. 1 request runs at a time, with the provider's fixed delay
  and backoff (`PACING`, `src/shared/node/browser-session/pacing.ts`).
- **Incremental reads use a date search** (`sourceHistory`): the messages
  received since the last watermark, with a 1-hour overlap. The app's own sync
  cursor is not proven for label changes and deletions, so this read returns no
  deletion and absence deletes nothing (task 15.2). A history id of the earlier
  path is not a time, so the connector walks the window again.
- **Account state.** A signed-out page or an authentication refusal is
  `BrowserSignInNeededError`, and the account goes to `sign-in-needed`. An
  incompatible mailbox read can pause Gmail. A shared identity failure can put
  the Google account in `needs-update` ([browser-session sources](../designs/browser-session-sources.md#account-states)).
- **Gmail compose** uses the shared neutral service ([email compose](../validation/email-compose.md)) and a separate main-owned browser writer (`src/connectors/gmail/browser/writer.ts`, built per account in `src/main/sources/google/browserGmail.ts`). Every change goes through Gmail's own compose form, and the web app saves the draft itself. Brief then reads the saved draft back and requires exactly the chosen recipients, subject and files. Discard uses the form's own Discard control. Brief's own requests are reads only, checked against `GMAIL_WRITE_CALLS`. Reply, forward and each write of a reply draft need Gmail's thread view, which marks the thread's unread mail as read. The owner accepted that on 2026-12-08: the write is the user's own action in that thread. An import never marks mail read. A send reads the recipients back from the form, compares them with the draft and uses the form's Send control once (`runWriteStep`); the Sent folder confirms it. A failed check before dispatch is `GmailWriteNotStartedError`. No confirmation in time is `GmailSendOutcomeUnknownError`, and nothing is sent again. Gmail draft create, reply and forward are one-shot on uncertain results; no automatic duplicate create/send follows a lost response. A draft that the earlier Gmail API path saved is found again by its bound message (`currentDraftId`).
- Brief first saves Markdown, revisions, files and attempt state privately under the account. Eligible revisions render supported HTML and plain text and save a provider draft after 2 s idle, one provider save per logical draft in flight. A blank subject can remain local. Provider drafts are opened and updated by exact binding/revision, not subject. An externally changed or missing draft pauses mutation and offers explicit load/separate-copy choices; unknown work receives read-only outcome checks. A fresh check immediately precedes a mutation but cannot eliminate a provider-side race.
- Send starts immediately, consumes one durable authorization and sends at most once. Gmail's draft disappearance alone does not prove delivery; only exact acquired SENT evidence enters ordinary Sent. The send status can also be confirmed by the direct read below, which stores nothing. The D10 Gmail acquisition hold remains account-scoped while compose work is active, so its read client yields before its next request (`gmailReadGate`) and resumes from its checkpoint. Attached files use verified private copies and are rechecked before provider use. The UI labels local and provider save truth separately.
- **Confirmation schedule** (confirm-sends-soon-after-send D1, D2): after Gmail accepts a send, main checks the outcome at about 1, 3, 8, 20 and 60 seconds (`SEND_CONFIRMATION_DELAYS_MS`). Each check first requests acquisition of that account with the manual priority, then runs the outcome check. The outcome check first looks for the acquired exact Sent message. If there is none, it reads the message that the send returned, once, through the compose writer (`readSentMessage`, confirm-gmail-send-by-direct-read, which supersedes D11 for the status only). It confirms only when Gmail returns the same message ID, the `SENT` label and no `DRAFT` label. It does not compare the `Message-ID` header: a sent message can carry another header than its draft. Any other result, including a failed read, is "no proof yet": the attempt stays accepted, never Not sent, and a failed read logs `[gmail-compose] sent read failed:` with the error class only. The read does not go through the acquisition read gate, so a composer that holds the account's acquisition does not delay it, and it starts no acquisition. It stores no source record: the Sent record still comes from acquisition at the next sync. Check again and launch recovery run the same outcome check. The checks stop at confirmation, when the account is disabled or disconnected, and at quit; the composer keeps "Accepted by provider" with Check again until the proof arrives.
- **Quit while sending**. Brief keeps a pending composer open and waits for one dispatch. The quit step allows 40 seconds. After 30 seconds without a dispatch result, Brief records Outcome unknown. It never retries automatically. Check again only reads the outcome. Restart never resumes a pending send. Outlook uses the same rules.
- **Lost send** (D11, BUG-016): an Outcome unknown (or still dispatching) attempt is confirmed only by exactly one live acquired Sent message in the same account and generation that carries the saved draft's RFC Message-ID (`binding.rfcMessageId`), stamped within 24 h either side of the dispatch; subject, thread or body never confirm it, and two matches confirm nothing. An unknown attempt has no message ID, so it gets no direct read. Main requests a Gmail check after an unknown send as it does after an accepted one; Check again stays a read. A frozen unknown session no longer holds Gmail reads, and closing its composer releases its main session. That Gmail keeps the Message-ID through a send is from Gmail's documentation and the fixture, pending a real-account W row.
- **Lossy provider draft** (D5, REV-08): a Gmail draft whose HTML Brief cannot round-trip opens with "Brief can't keep everything in this draft:" and the losses in words (`lib/composeLossLabels.ts`; an unknown code reads "formatting Brief can't edit"). Nothing is written to Gmail while it waits, autosave included, and Send stays unavailable; the waiting choice survives restart. **Convert this draft** (`composeResolveImport`, `convert`) rereads the draft and replaces only that draft once if it is unchanged, or shows the conflict if it changed. **Edit a separate copy** keeps the draft's kind and its reply parent only when the draft's In-Reply-To matches exactly one held message in its own thread; otherwise it says "This copy is a new message. It won't be threaded with the original conversation." **Continue in Gmail** opens the held draft and writes nothing.
- Gmail compose needs no grant of its own: the signed-in session of the account reads and writes. A write runs only while the account's browser state is `connected` (else `reconnect-needed`, and no page is used), in the account's page under its page lease, so it waits while a visible sign-in runs and never runs beside the import. Ask and the Brief MCP server have no compose or write tool.

- **Message stars** (complete-uat-ws03-chat-threads-stars D5–D7) sync to Gmail's
  STARRED label through a third writer, separate from acquisition and from the
  draft writer: `src/connectors/gmail/browser/starWriter.ts`, built per account
  by `buildGmailStarWriter` (`src/main/sources/google/browserGmail.ts`) only for
  the user's Star, Unstar or Retry (`src/main/stars/gmailStars.ts`,
  MessageStarSync); nothing retries, schedules or runs at boot. The writer uses
  Gmail's own star controls, and the web app makes the label change itself. For
  the last message of its thread it uses the star of the thread's row in a
  Message-ID search list, and the thread stays closed. For any other message it
  uses the star of that exact message in the thread view, so a thread with an
  unread message is refused (`refused`). The writer then confirms the label from
  Gmail's own list of that message. It writes once: no confirmation in time is
  `interrupted`, never a second write. A lost session or an account that is not
  `connected` is `consent` (Reconnect), a changed page `refused`, a message
  that is gone `gone`. Star sync needs no grant of its own. Each Gmail check
  passes its start time to the repository (`SourceIngestion`'s
  `checkStartedAt`), which calls `observeProviderStar` with the STARRED label it
  wrote, so a check that started before a confirmed star write never undoes it
  (D6).
- **`BRIEF_GMAIL_FIXTURE=1`** (dev builds only) starts the test Chromium, the
  fixture Google sign-in page and the fixture Gmail web app
  (`src/connectors/gmail/browser/__fixtures__/gmailWeb.ts`) on loopback hosts
  (`src/main/browser-session/fixtureMode.ts`, `src/main/devFixtures.ts`). The
  same switch also serves the fixture Calendar, Contacts and Drive web apps, so a
  Google sign-in connects the 4 Google sources (D13). The visible sign-in window
  has no DevTools endpoint, so a spec plays the user through the dev-only
  `globalThis.__briefBrowserFixture` in main (`e2e/helpers/googleBrowserFixture.ts`):
  it completes the sign-in and closes the window. The fixture keeps the sign-in
  in main's memory, so a relaunch starts with no signed-in session.
  **Mailboxes:** `fixture-user@gmail.com` is the default mailbox. Any other
  signed-in address gets the second mailbox. `/mail/u/<n>/` answers for the
  n-th signed-in account, as Gmail does with several accounts.
  **Hook:** `__briefBrowserFixture.gmail` offers the labels, calls, writes,
  drafts, send calls and Sent messages of the default mailbox; `changeLabels`
  and `ignoreNextLabelChange` for stars; `addDraft`, `reviseDraft` and
  `removeDraft` for external draft changes; `setFailure(status)` (every later
  data call answers that status, until null); `setReadDelay(email, ms)`;
  `setSendOutcome('ok' | 'lost' | 'held')` and `releaseHeldSends()`; and
  `failNextSave()`. `__briefBrowserFixture.addGmailMessage(email, message)`
  adds a message to any mailbox. The filing and media corpora of the earlier
  fixture are e2e helpers now (`e2e/helpers/gmailFixtureMail.ts`,
  `e2e/helpers/gmailMediaCorpus.ts`): a spec adds their messages before the
  sign-in.
  **`BRIEF_GMAIL_FIXTURE_STATE=<absolute file>`**, read only while the fixture
  is on, keeps the fixture mailboxes in that file, so a spec that restarts the
  app finds Gmail as it left it. The sign-in is not kept.
  **`BRIEF_GMAIL_FIXTURE_COMPOSE=check-fail`** (complete-uat-ws08-compose-sending
  D8), read only while the fixture is on (`devFixtures().gmailComposeOutcomes()`;
  forwarded by `scripts/dev-launch.cjs`; other values are ignored), makes
  Check again's Sent-evidence read fail, so the outcome stays unknown even when
  acquisition holds the Sent message. That read is main's local database read,
  so `src/main/emailComposeBindings.ts` (`providerFor`, through the fixture
  port) answers the provider's `checkOutcome` as a failed read does.
  Fixture mode is ignored unless dev.
- **Inbox Drafts, Sent and Starred** (consolidate-inbox-filters, migration
  070). Gmail lists every message except spam and trash, so SENT and DRAFT
  messages are held. Gmail keeps 1 message for each draft, and a save replaces
  it. A held draft message is kept and marked Deleted at source
  (retain-deleted-source-records) only on Brief's own evidence
  (`src/db/email-compose/goneDraftEvidence.ts`): Brief's own read of the same
  draft later showed another message, or Brief's writer deleted the draft and
  Gmail confirmed that it is gone. Earlier draft revisions stay searchable,
  labelled, until Delete from Brief. 070 copies the STARRED, SENT and DRAFT labels onto
  `gmail_messages` (`provider_starred`, `provider_sent`, `provider_draft`,
  kept by 059's recreated label triggers, with partial indexes), so they are
  known from stored labels at once. STARRED is the source star ("Starred in
  Gmail"); a Brief star goes in `inbox_mail_stars`, never to Gmail. DRAFT
  messages appear in Inbox › Drafts; Brief-owned private drafts open directly
  at `/inbox/compose?resume=<logicalId>`. An imported draft without a private
  binding opens through the held record at `/inbox/compose?draft=<recordId>`.
  Exact committed binding suppresses its imported twin; same-subject successors
  remain separate. SENT is acquired into Sent; DRAFT stays outside Inbox
  membership (059).
- Connect returns once the sign-in binds the account; the import continues in the background
  and `brief:cancelConnect` aborts it. Never put a network connector inside
  `bootstrap()`: it freezes launch.


## Read status of retained mail

After the arrival check, Brief fetches fresh labels for up to 25 retained Inbox messages, newest first. A separate cursor rotates
through the account. A failed batch keeps its place. Only an exact message match can change a stored label.
A missing result cannot mark a message read or delete it. A raw request failure distinguishes the fetch,
body and page stages without logging a message identifier or response body. On a message page, one repeated
raw fetch failure can go to the existing retry queue when another message succeeds. A failed page keeps its cursor.

## Safe failures and automatic retry recovery

Terminal acquisition errors retain a closed diagnostic: HTTP status (or 0 when unknown), helper exit code, allowlisted operation and reason, attempt count and provider retry delay. The backfill worker and main validate and reconstruct these fields; provider bodies, message/account identifiers, tokens and local paths are excluded. Logs use `describeSyncError`; Settings keeps friendly fixed messages. HTTP 429/throttling and retryable HTTP 5xx are distinct, so an outage does not claim that Google is limiting requests.

An attempted boot or manual Gmail metadata check settles current-generation refresh health even when it fails. A transient failure replaces an older unavailable block with bounded automatic backoff, preserves last success and held messages, and lets the existing scheduler try again. Credential, permission and unavailable-helper failures remain blocked; cancelled, file-only, disabled and superseded work cannot reopen acquisition. No reconnect, profile reset or schema change is part of recovery. No-retry provider writes still dispatch once.

Regression coverage: `sourceSyncErrors.test.ts`, `backfill-client.test.ts`, `sourceBackfillRecovery.test.ts` and `e2e/gmail-retry-recovery.spec.ts` use owned fixtures/databases. The last test exercises the real worker, stale durable health, visible outage status and subsequent automatic success while checking held account/record identity.

In fixture mode, `__briefBrowserFixture.gmail.setFailure(503)` makes every later data call of the fixture Gmail answer HTTP 503, and `setFailure(null)` restores the mailbox without a restart or a refresh. Packaged builds do not install the dev fixture port.

## Proven on the real app

- An import never marks a message as read. The inbox unread count did not change in any check (record).
- Draft create, update, delete and send, reply, star and unstar are proven (record). Forward is not proven on the real app.
- Specs: `e2e/browser-session-gmail.spec.ts` and `e2e/browser-session-gmail-writes.spec.ts`.

## Set-aside messages

Make-source-imports-resilient group 4 (`source-connector.ts`, `browser/client.ts`, `src/main/gmailSourceDriver.ts`):

- A malformed thread detail is retried with its known thread or message ID. If the second read fails, Gmail sets that thread or message aside and continues with the rest of the page.
- A message is set aside as `gmail-message-unreadable` when its raw download answers HTML, another status or a host that is not Google's, when its raw text is not a message or its MIME tree is too deep, when its receive time is missing, or when its list entry has another form. The other messages of the page are stored, and the page commits.
- A 5xx that outlasts the session retries sets the message aside as `gmail-message-unavailable`. 5 in a row end the run as `gmail-unavailable`.
- Many bad entries in 1 run pause this source as a changed page.
- Gmail retries due set-aside entries by their stored IDs before new work. A message that passes is stored and leaves the list. A message that Gmail no longer gives leaves the list, and the absence rule keeps the held record.
