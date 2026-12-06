# Gmail — detail AGENTS.md points to

See also: Gmail validation.

The existing read-only source lane also walks `users.threads.list` with
`q=is:muted`, at most 500 IDs per page, without message bodies or additional
OAuth scopes. Complete current-generation snapshots replace native-thread mutes;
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
  `google-contacts:<accountId>`, plus one `google:sign-in` slot (one Google
  consent at a time; a second is refused). Each Google app of each account has
  its own queue (`google:<sourceAccountId>`, show-import-progress D6), so
  accounts and apps run side by side. The backfill worker's one gog process
  budget (`gogProcessBudget.ts`) keeps every Gmail run together at
  `GOG_FETCH_CONCURRENCY` processes. Cancel names the account
  (`brief:cancelConnect(id, { accountId })`) and leaves it disabled with its
  credential kept, which reads as paused; there is no `gmail-paused` marker
  (boot removes the old file).
- **Bodies are the real MIME part, never the snippet.** `mime.ts` selects the
  body part (text/html preferred, then text/plain; attachments never count;
  `attachmentId`-only → not downloaded); Google's snippet is only the `preview`.
  If `body === preview` ever comes back, the fetch layer silently fell back to
  metadata. Selected attachment-backed text/HTML hydrates message bodies.
  The stored HTML body is the source of the original email view in full
  readers (native-email-rendering); `normalized_body` stays the sanitized
  text for Search, Ask and MCP, without hidden elements (normalization 2).
- Brief automatically downloads message attachments with a known size below 25 MB. Choose Download for larger files or files with an unknown size. Standalone Drive files stay online.
- **gog is the fetch, MIME-parse and draft-write layer only**; Brief keeps OAuth (below).
  `src/connectors/gmail/gog-client.ts` spawns the pinned `gog` per call with
  `--json`: 401 → refresh once via `auth.ts` → re-invoke; 429/Retry-After backoff
  with a bounded fan-out; a stale `startHistoryId` is `GmailHistoryExpiredError`.
- **The gog access token travels in the child's ENVIRONMENT, never argv**
  (`childEnv()`): any same-user process can read argv (`ps -ww -o args`), not the
  environment. The child gets a minimal env (no `ANTHROPIC_API_KEY`, no client
  secret) and `GOG_HOME` is forced to a Brief-owned dir so gog never touches
  `~/.config/gogcli` or another account's token. Every read-client call
  (`GogGmailClient`, `GLOBAL_FLAGS`) carries `--json --no-input --readonly
  --gmail-no-send --enable-commands-exact=<GOG_ENABLED_COMMANDS>`; the draft
  writer has its own flags (next item). `--wrap-untrusted` is
  deliberately OFF: it would inject markers into the stored raw body. Tests pin
  this in-process and against the stub (which exits 64 if the token is in argv).
- **Gmail compose** uses the shared neutral service ([email compose](../validation/email-compose.md)) and a separate main-owned `GogGmailWriter` (`src/connectors/gmail/gog-writer.ts`). The writer's exact `GOG_WRITER_COMMANDS` draft allowlist is separate from the read client's `--readonly --gmail-no-send` commands. The writer's one read outside the drafts, `readSentMessage`, runs on its own runner: `gmail raw <id> --format metadata` with `SENT_READ_FLAGS` (`--json --no-input --readonly --gmail-no-send --enable-commands-exact=gmail.raw`). The body goes on stdin and the token in the child's environment. Gmail draft create, reply and forward are one-shot on uncertain results; no automatic duplicate create/send follows a lost response.
- Brief first saves Markdown, revisions, files and attempt state privately under the account. Eligible revisions render supported HTML and plain text and save a provider draft after 2 s idle, one provider save per logical draft in flight. A blank subject can remain local. Provider drafts are opened and updated by exact binding/revision, not subject. An externally changed or missing draft pauses mutation and offers explicit load/separate-copy choices; unknown work receives read-only outcome checks. A fresh check immediately precedes a mutation but cannot eliminate a provider-side race.
- Send waits five seconds for Undo, consumes one durable authorization and sends at most once. Gmail's draft disappearance alone does not prove delivery; only exact acquired SENT evidence enters ordinary Sent. The send status can also be confirmed by the direct read below, which stores nothing. The D10 Gmail acquisition hold remains account-scoped while compose work is active, so its read client yields at the next spawn and resumes from its checkpoint. Attached files use verified private copies and are rechecked before provider use. The UI labels local and provider save truth separately.
- **Confirmation schedule** (confirm-sends-soon-after-send D1, D2): after Gmail accepts a send, main checks the outcome at about 1, 3, 8, 20 and 60 seconds (`SEND_CONFIRMATION_DELAYS_MS`). Each check first requests acquisition of that account with the manual priority, then runs the outcome check. The outcome check first looks for the acquired exact Sent message. If there is none, it reads the message that `drafts.send` returned, once, through the compose writer (`readSentMessage`, confirm-gmail-send-by-direct-read, which supersedes D11 for the status only). It confirms only when Gmail returns the same message ID, the `SENT` label and no `DRAFT` label. It does not compare the `Message-ID` header: a sent message can carry another header than its draft. Any other result, including a failed read, is "no proof yet": the attempt stays accepted, never Not sent, and a failed read logs `[gmail-compose] sent read failed:` with the error class only. The read does not go through the acquisition read gate, so a composer that holds the account's acquisition does not delay it, and it starts no acquisition. It stores no source record: the Sent record still comes from acquisition at the next sync. Check again and launch recovery run the same outcome check. The checks stop at confirmation, when the account is disabled or disconnected, and at quit; the composer keeps "Accepted by provider" with Check again until the proof arrives.
- **Quit during Undo** (complete-uat-ws08-compose-sending D4, REV-32): a normal Quit (Command-Q or the app menu) closes every composer except one in Undo, Sending or Accepted, which stays open with Undo and "Brief will quit after this message is sent." Its countdown runs out and the send dispatches once, through the ordinary path, in its own quit step (`src/main/quitSequence.ts`, bounded by `QUIT_COMPOSE_BOUND_MS`, 45 s); Undo still cancels during that wait. A send still dispatching after `QUIT_SEND_SETTLE_MS` (30 s) is aborted; once its authorization was consumed it is recorded Outcome unknown, never retried; relaunch offers only Check again. A second Command-Q during the drain is ignored. Crash and force-quit never reach the quit step and never send; an account Disconnect still cancels a pending send. The same rule covers Outlook Mail.
- **Lost send** (D11, BUG-016): an Outcome unknown (or still dispatching) attempt is confirmed only by exactly one live acquired Sent message in the same account and generation that carries the saved draft's RFC Message-ID (`binding.rfcMessageId`), stamped within 24 h either side of the dispatch; subject, thread or body never confirm it, and two matches confirm nothing. An unknown attempt has no message ID, so it gets no direct read. Main requests a Gmail check after an unknown send as it does after an accepted one; Check again stays a read. A frozen unknown session no longer holds Gmail reads, and closing its composer releases its main session. That Gmail keeps the Message-ID through `drafts.send` is from Gmail's documentation and the fixture, pending a real-account W row.
- **Lossy provider draft** (D5, REV-08): a Gmail draft whose HTML Brief cannot round-trip opens with "Brief can't keep everything in this draft:" and the losses in words (`lib/composeLossLabels.ts`; an unknown code reads "formatting Brief can't edit"). Nothing is written to Gmail while it waits, autosave included, and Send stays unavailable; the waiting choice survives restart. **Convert this draft** (`composeResolveImport`, `convert`) rereads the draft and replaces only that draft once if it is unchanged, or shows the conflict if it changed. **Edit a separate copy** keeps the draft's kind and its reply parent only when the draft's In-Reply-To matches exactly one held message in its own thread; otherwise it says "This copy is a new message. It won't be threaded with the original conversation." **Continue in Gmail** opens the held draft and writes nothing.
- Gmail reading retains `gmail.readonly`; writing requires an independent `gmail.compose` grant. Settings and the composer offer **Enable sending** for an account without it, and main rechecks the grant before writes. The OAuth screen must list that scope. Ask and the Brief MCP server have no compose or write tool.

- **Message stars** (complete-uat-ws03-chat-threads-stars D5–D7) sync to Gmail's
  STARRED label through a third gog runner, `GogStarWriter`
  (`src/connectors/gmail/gog-star-writer.ts`), separate from acquisition and
  from the draft writer: `--enable-commands-exact=gmail.messages.modify`, argv
  exactly `gmail messages modify <id> --add|--remove STARRED --json --no-input`
  (the id is checked so it cannot read as a flag, and any other label or command
  is refused before spawning), the token in `GOG_ACCESS_TOKEN` only. Success
  needs Gmail's answer to name that message with STARRED as chosen; exits 4/6
  and a revoked grant are `consent`, 5 `gone`, 8, rate limits and an
  unreachable network `network`, anything else `refused`. Main builds one per
  account (`buildGmailStarWriter`) only for the user's Star, Unstar or Retry
  (`src/main/stars/gmailStars.ts`, MessageStarSync); nothing retries, schedules
  or runs at boot. The grant is the account's own `gmail.modify`, a restricted
  scope requested with every Google account consent (`googleConsentScopes`).
  Settings' shared **Grant access to all** covers it; there is no separate Google
  star grant button. A Not synced star offers **Review Google permissions** to
  open Google Settings focused on the stored owning account and an explicit **Retry star sync**. Retry rechecks the
  account's grant; neither upgrade nor consent retries a pending star. A consent
  that withholds only stars is saved, leaving later writes Not synced while read
  and compose access continues. Existing credentials require one bundled review,
  recorded independently of token refresh; see [Google sign-in](google.md). Each
  Gmail check passes its start time to the repository
  (`SourceIngestion`'s `checkStartedAt`), which calls `observeProviderStar` with
  the STARRED label it wrote, so a check that started before a confirmed star
  write never undoes it (D6). The OAuth consent screen must list
  `gmail.modify` (TODOS.md).
- **gog must never own consent or token storage**: `gog auth add` escalates to
  `gmail.modify` and parks tokens in its own keyring. Don't "simplify" that.
  Brief asks for `gmail.modify` itself with the account's permissions, and hands gog
  an access token per call.
- **Fan-out stays small:** `GOG_FETCH_CONCURRENCY = 10` gog processes. The real
  API rate-limited 29 of 51 parts at 50 ("Too many concurrent requests for
  user"), a per-user concurrency cap. Verify with `npm run probe:gmail` before
  raising it.
- **`BRIEF_GMAIL_FIXTURE=1` uses TWO fakes.** In the running app main and every
  worker walk are handed the in-process fakes from `test-fixtures.ts` (the
  token endpoint and the gog `spawnFn`, through `src/main/devFixtures.ts`), so
  no gog process runs. `seeds/gog-fixture/gog-stub.sh` is the binary
  `resolveGogBinaryPath` names when no fake is injected, and the parity tests
  (`src/connectors/gmail/gog-fixture-integration.test.ts`) spawn it for real
  beside the in-process fake. Both must answer the same, or an assertion passes
  against one and fails against the other. The stub
  derives `internalDate` from the clock at invocation.
  `BRIEF_GMAIL_FIXTURE=oauth-pending` makes sign-in hang (pair with
  `BRIEF_GMAIL_OAUTH_TIMEOUT_MS`). The fixture's fake sign-in grants
  `gmail.readonly`, `gmail.compose` and the star-sync `gmail.modify` only
  (`fixtureTokens` plus `FIXTURE_STAR_SCOPE`,
  `src/connectors/gmail/test-fixtures.ts`), so under it Google Calendar and
  Google Contacts show "Add …" per account; `BRIEF_GMAIL_FIXTURE=oauth-no-compose`
  grants `gmail.readonly` alone on the first consent and read and compose on
  the next (Enable sending), and `BRIEF_GMAIL_FIXTURE=oauth-no-star` leaves
  `gmail.modify` out of the first consent only (Allow star sync).
  Message stars (complete-uat-ws03-chat-threads-stars D11): both fakes answer
  `gmail messages modify <id> --add|--remove <labels>`, changing the message's
  labels at the mailbox's next history id, so the next check (history as
  `labelsAdded`/`labelsRemoved`, then `gmail raw`) reads it; the in-process
  fake keeps the change with its draft model in the gog home, and the stub
  runs it only with `GOG_STUB_ALLOW_WRITES=1`. `BRIEF_GMAIL_FIXTURE_STARS=fail|offline|gone|hang`
  (the stub's knob is `GOG_STUB_STARS` in `knobs.sh`) makes every star write
  exit 1, exit 8 (gog's retryable), exit 5 (not found) or wait until it is
  killed. The dev-only `globalThis.__briefGmailFixture` (main, while the Gmail
  fixture is on) offers `setStarred(id, on)` for an external change,
  `labelIds(id)` and `starWrites()` (the modify calls main's fake answered). Both fakes answer the `gmail drafts` commands from one
  draft model (a sent draft becomes a SENT message in the next history page):
  the in-process fixture shares its state between main and the backfill worker
  through `<userData>/gog-home/gmail-fixture-drafts.json`, and the stub keeps
  its own under `GOG_HOME` and refuses every `gmail drafts` command unless
  `GOG_STUB_ALLOW_WRITES=1` is in `$GOG_HOME/knobs.sh`, which Brief writes only
  in fixture mode.
  **Quota contention (D10):** `BRIEF_GMAIL_FIXTURE_CONTENTION=1` makes both
  in-process fakes refuse a draft write with 429 within a second of a read for
  the same mailbox (read times in `gog-home/gmail-fixture-read-<address>`;
  `createGmailFixture({ quotaContention: true })`; the stub's knob is
  `GOG_STUB_QUOTA_CONTENTION=1`), and `BRIEF_GMAIL_FIXTURE_SLOW_WALK=1` gives
  the walk 400 more messages and 250 ms per read, so an import stays busy
  while `e2e/gmail-compose.spec.ts` composes.
  **Compose outcomes (complete-uat-ws08-compose-sending D8):**
  `BRIEF_GMAIL_FIXTURE_COMPOSE`, a comma list read only while
  `BRIEF_GMAIL_FIXTURE` is on (`devFixtures().gmailComposeOutcomes()`; forwarded
  by `scripts/dev-launch.cjs`; unknown values are ignored), makes main's
  in-process fake answer the compose provider's own gog calls that way:
  `save-fail` (drafts create/update/reply/forward exit 1 before writing),
  `send-lost` (drafts send sends, so the message is in fixture Sent, then exits 8
  as a lost reply), `send-lost-unsent` (exits 8; nothing is sent and the draft is
  kept), `send-lost-gone` (exits 8; the draft is gone and nothing is in Sent),
  `send-hang` (drafts send never answers until aborted), `lossy-draft` (the first
  mailbox holds one more draft, `r900001`, whose HTML has a remote image and a
  layout table, seeded once into `gmail-fixture-drafts.json`) and
  `lossy-changed` (that draft gets a new revision right after its first
  `drafts get`). When several send values are set, one applies, in this
  order: `send-hang`, then `send-lost-unsent`, `send-lost-gone`, `send-lost`.
  `check-fail` makes Check again's Sent-evidence read fail, so the outcome stays
  unknown even when acquisition holds the Sent message: that read is main's
  local database read, not a gog call, so `src/main/emailComposeBindings.ts`
  (`providerFor`, through the fixture port) answers the provider's `checkOutcome`
  as a failed read does. The stub (`gog-stub.sh`) has no equivalent.
  Every `drafts send` that reaches the fake is counted in
  `gmail-fixture-drafts.json` (`seq.sendCalls`, read by `fixtureSendCalls`),
  whether or not its draft still exists, so a re-dispatch after a lost send is
  visible. A sent draft's message gets a new API id but keeps the draft
  message's RFC Message-ID, which is how a lost send is matched to its acquired
  Sent message (BUG-016; Gmail documents the new id, the kept header is pending a
  real-account W row).
  **Filing corpus (UAT, complete-uat-ws02-inbox-unread-attention D9):**
  `BRIEF_GMAIL_FIXTURE_CORPUS=filing`, read only while `BRIEF_GMAIL_FIXTURE` is
  on (`devFixtures().gmailCorpus()`), makes both in-process fakes add
  `filingFixtureMessages` (`test-fixtures.ts`) after the default six in
  `fixture-user@gmail.com`: two UNREAD+INBOX (`fxfl0001`, `fxfl0002`), one
  archived unread (`fxfl0003`, UNREAD without INBOX), one DRAFT (`fxfl0004`), one
  SENT (`fxfl0005`), one STARRED+INBOX from an Unknown sender (`fxfl0006`) and 30
  more UNREAD+INBOX (`fxfl0101`–`fxfl0130`), so Mark all read shows progress.
  The shell stub has no filing corpus (only the in-process fakes run in the
  app), and the default corpus is unchanged. `e2e/inbox-filters.spec.ts`
  ("filing corpus") drives it.
  **Two fixture mailboxes:** `fixture-user@gmail.com` and
  `fixture-work@example.com` (one message, copying the first); a
  `fixture-work-` token answers from the second in BOTH fakes. The fake
  consent grants the hinted account, or for Add Google account the first
  mailbox and then the second (`devFixtures().gmailTokens(loginHint)`).
  Fixture mode is ignored unless dev.
- **Inbox Drafts, Sent and Starred** (consolidate-inbox-filters, migration
  070). Gmail lists every message except spam and trash, so SENT and DRAFT
  messages are held; a replaced draft revision's old id 404s and, like any
  retained message Gmail proves deleted, is kept and marked Deleted at source
  (retain-deleted-source-records), so earlier draft revisions stay searchable,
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
- Connect returns once tokens are saved; the import continues in the background
  and `brief:cancelConnect` aborts it. Never put a network connector inside
  `bootstrap()`: it freezes launch.


## Safe failures and automatic retry recovery

Terminal acquisition errors retain a closed diagnostic: HTTP status (or 0 when unknown), helper exit code, allowlisted operation and reason, attempt count and provider retry delay. The backfill worker and main validate and reconstruct these fields; provider bodies, message/account identifiers, tokens and local paths are excluded. Logs use `describeSyncError`; Settings keeps friendly fixed messages. HTTP 429/throttling and retryable HTTP 5xx are distinct, so an outage does not claim that Google is limiting requests.

An attempted boot or manual Gmail metadata check settles current-generation refresh health even when it fails. A transient failure replaces an older unavailable block with bounded automatic backoff, preserves last success and held messages, and lets the existing scheduler try again. Credential, permission and unavailable-helper failures remain blocked; cancelled, file-only, disabled and superseded work cannot reopen acquisition. No reconnect, profile reset or schema change is part of recovery. No-retry provider writes still dispatch once.

Regression coverage: `gog-process.test.ts`, `sourceSyncErrors.test.ts`, `backfill-client.test.ts`, `sourceBackfillRecovery.test.ts` and `e2e/gmail-retry-recovery.spec.ts` use owned fixtures/databases. The last test exercises the real worker, stale durable health, visible outage status and subsequent automatic success while checking held account/record identity.

The dev-only Gmail fixture accepts `BRIEF_GMAIL_FIXTURE_READ_FAILURE_FILE` while fixture mode is on: read calls answer HTTP 503 while that owned test file exists. Removing the file restores the deterministic mailbox without restarting or invoking refresh. Packaged builds do not install the dev fixture port.
