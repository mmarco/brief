# Outlook Mail — detail AGENTS.md points to

See also: [Microsoft sign-in](microsoft.md),
Outlook Mail validation, the
change `openspec/changes/add-microsoft-outlook-mail/` (design D133–D143).

### Outlook Mail

- `OutlookMailSourceConnector` (`src/connectors/outlook-mail/source-connector.ts`)
  and `src/main/outlookMailSourceDriver.ts` in the backfill worker; main's
  module is `src/main/sources/microsoft/outlookMail.ts`. Migration 072's
  `outlook_mail_*` tables, through `src/db/outlook-mail/` (`outlookMail.ts`,
  the repository; `outlookMailAccounts.ts`, `outlookMailFolders.ts`,
  `outlookMailFiles.ts`, `outlookMailInspection.ts`). Source kind
  `outlook-mail`, brand `microsoft`, its own `microsoft` sync lane, checked
  about every minute.
- **Gmail and Apple Mail parity, per Microsoft account.** Several accounts
  side by side; a per-account import window of 3, 6, 12 or 24 months
  (`outlook-mail-config.json` v1 `accounts`, `src/connectors/outlook-mail/config.ts`;
  the top-level `backfillDays` is what the next Connect offers); run slots
  `outlook-mail:<accountId>` and `outlook-mail:files:<accountId>` plus the
  shared `microsoft:sign-in`; Cancel names the account and leaves it disabled
  with its credential kept, which reads as Paused; Connect returns once the
  tokens are saved and the import continues in the background. The one
  `microsoft` lane runs one account at a time, so a second account's first
  import waits (`gstack-shortcut(dec-microsoft-one-lane)`).
- **Read-only Graph** (D133). `src/connectors/outlook-mail/graph-client.ts` is
  the only module that imports `@microsoft/microsoft-graph-client` (exact pin).
  Its middleware chain is Brief's own: a guard that refuses any method but GET
  and any URL outside `GRAPH_ROOT` (`https://graph.microsoft.com/v1.0`) and the
  `OPERATIONS` list (`/me`, the folder tree, the well-known folders, a folder's
  message delta, one message, its attachment list, one attachment and its
  `$value`; `isAllowedGraphUrl`, `isAllowedGraphRequest`). The links Microsoft
  returns (`@odata.nextLink`, `@odata.deltaLink`) write a folder as OData's key,
  `me/mailfolders('{id}')/messages/delta?$skiptoken=…`, so the guard accepts the
  folder key as `/{id}` or `('{id}')` (quoted, percent-encoded or bare) and
  matches segment names without regard to case; host, https, `v1.0`, GET only
  and the operation set are unchanged. The fixture returns links in Microsoft's
  form, so every e2e walk follows one. Then the access token, with `Prefer:
  IdType="ImmutableId"` on every request; at most 4 requests in flight, each
  holding its slot until its body is read, honouring `Retry-After` on 429 and
  503 (up to 4 tries and 60 s a wait, then `outlook-mail-rate-limited`); and
  the terminal `fetch`, or the fixture's. Acquisition never sends, moves, flags
  or marks read anything at Microsoft; the only flag Brief writes is a message
  star (below).
- **Folders held** (D142). Every mail folder except Junk Email, Deleted Items,
  Sync Issues and the Outbox, with their subfolders (`OUTLOOK_EXCLUDED_ROLES`,
  `src/source/payloads/outlook-mail.ts`). Each run reads the folder tree first
  and `applyOutlookFolderTree` stores it (`outlook_mail_folders`), recomputing
  `held` for each folder and for the messages of every folder whose held state
  changed, in one transaction. `outlook_mail_messages.held` is applied at read
  time, like WhatsApp's `deleted_at`: Inbox, Content, stars and Search read
  only held messages (`OUTLOOK_HELD_SQL`, and a `NOT EXISTS` in
  `sourceEligibleSql`), so a move needs no re-index.
- **Delta walks** (D143). Each held folder is walked with Graph's message delta
  inside the window (`receivedDateTime ge` the lower bound, 50 a page), in
  folder-id order. A message keeps one identity across moves because every ID
  is immutable. The checkpoint (`OutlookMailCheckpoint`, at most 64 KB) holds
  the phase (`tree`, `walk`, `verify`, `done`), the folder and its next link;
  it never lists folders, so its size does not grow with them. The page that
  finishes a folder carries its new delta link (`saved`), and the driver writes
  it to `outlook_mail_folders.delta_link` only after that page commits (and
  again at its start, recovering a crash between the two), so a folder's link
  is never newer than its records. A folder added mid-walk with a lower id
  waits one check. An expired change point re-walks that folder from scratch
  and then verifies every retained message, like Gmail's expired history. Each
  folder counts its own expiries in a row; a third ends the run
  (`outlook-mail-recovery-exhausted`).
- **Bodies are Graph's full `body`, never `bodyPreview`** (D140), read as HTML
  (`Prefer: outlook.body-content-type="html"`) and normalized to Markdown by
  `normalizeContent` like Gmail's. A body equal to a non-empty preview while
  the content is longer fails the message (`outlook-mail-body-fallback`).
  Full readers show the stored HTML in the original email view
  (native-email-rendering); inline parts show only from held bytes.
  `threadId` is Graph's `conversationId`, so Inbox groups by it. The deep link
  is Graph's `webLink`, kept only when it is `https`.
- **Deletion only on proof** (D137). A delta `@removed` entry, or a retained
  message being verified, first reads the message's folder:
  - `404` with `ErrorItemNotFound` is the proof: Brief keeps the message's
    acquired content, even when no held folder remains, and marks it Deleted
    at source (retain-deleted-source-records); any other `404` is
    `outlook-mail-invalid-response`, never proof;
  - in a held folder, the message is read and updated there;
  - in an excluded folder (Deleted Items, Junk), a message Brief holds is
    updated and stops being shown, like a trashed Gmail message; one Brief
    does not hold is skipped with no body read;
  - any other failure changes nothing, and the id waits for verification.

  A failed read of a removal, a retained message or an addition joins
  `verifyPending` (this run), then `verifyLater` (the next check), at most 500
  each and giving way first near the checkpoint budget. Any drop makes the
  next check re-walk every held folder and verify every retained message, so
  nothing dropped is lost. Token expiry, a rejected token
  (`outlook-mail-token-rejected`), `outlook-mail-rate-limited`,
  `outlook-mail-credential-rejected`, a lost network (`outlook-mail-unavailable`
  with no HTTP status, unlike a server's 5xx, which is that id's verification)
  and Cancel end the run and never queue an id; the page replays from its
  committed checkpoint. A folder's pass always saves its new link, so later changes there are
  still seen.
- **Token yield** (D141). Main renews the access token silently before each
  dispatch and puts only `{ accessToken, expiresAtMs }` in the `outlook-mail`
  `BackfillSpec`; no refresh token leaves main. The worker treats a token
  within 2 minutes of expiry, or a 401 once the token is inside that margin, as
  `OutlookTokenExpiredError`: the run stops after its last committed page and
  yields (`outlook-mail-token-expired`). Scheduled checks re-dispatch through
  the scheduler's yielded path; Connect renews and re-dispatches in main, at
  most 20 times, and renewals that never finish the walk are a failure on the
  row, never a quiet Connected. A 401 on a token that still had time left is
  Microsoft rejecting it, not expiry: the run ends with
  `outlook-mail-token-rejected`, and main (`dispatchMetadata`) renews once with
  a forced refresh (MSAL `forceRefresh`) and dispatches again. A second
  rejection records `outlook-mail-credential-rejected`: the account reads
  Reconnect needed and is never retried automatically. A renewal Microsoft
  refuses moves the account to a consent state ([Microsoft sign-in](microsoft.md))
  and is never retried; the scheduler and boot dispatch only `granted`
  accounts. An interrupted row names the failure in plain words
  (`outlookFailureMessage`, `FAILURE_WORDS`).
- **Inbox, Unread, Starred, Drafts and Sent** (docs/inbox.md). Inbox
  membership is the Inbox folder (`provider_inbox`). Unread is Outlook's read
  flag, overridden by the user's choice in Brief and never written back. The
  Outlook flag is the message's own star ("Flagged in Outlook"; `flagged` is
  starred, `complete` and `notFlagged` are not); a conversation's Brief star
  goes in `inbox_mail_stars` (072 adds `outlook-mail` to its CHECK).
  Brief-owned private drafts open in the shared composer; imported drafts
  require a verified exact Graph binding and current revision. A committed
  private binding suppresses its imported twin. Sent is the Sent Items folder.
  Mark all read is local only. Outlook joins Email only in the
  source menu. It takes per-source Attention rules exactly as Gmail does
  (direct, group, replies, Cc and broadcasts; never mentions): 072 also
  rebuilds `inbox_message_attention` to admit `outlook-mail`, keeping every
  rule. Conversation rules work as for Gmail: the Outlook flag is the message
  star, a Brief star is the local conversation star, Outlook reports no mute,
  and 072 rebuilds 071's `attention_conversation_overrides` to admit
  `outlook-mail`, keeping every choice.
- **Files** (`src/main/storage/outlookMailFileStore.ts` over the shared
  `publishSourceFiles`, `outlook_mail_attachment_downloads` and
  `outlook_mail_file_cleanup`). After the walk, file attachments download as
  private copies one at a time through `/$value`. Brief downloads files with a known size below 25 MB automatically. Choose Download for larger files or files with an unknown size. An attached email is copied
  as its MIME and not parsed. A cloud link (`referenceAttachment`) is never
  downloaded: it keeps its name and its `https` link only. Main's Content
  actions follow Gmail's: Reveal, Save a copy, Retry, Cancel and media viewing
  for copies (`src/main/ipc/content.ts`, `liveDetailFiles.ts`,
  `src/db/contentMedia.ts`), and Open only for a cloud link with an `https`
  address. A file download that meets an expired or rejected token yields like
  the walk, returning its job to the queue.
- **Content** (`OutlookMailDetailView` in
  `components/content-detail/MailDetail.tsx`). Outlook's own detail shows the
  folder, flag, categories and cloud links beside mail's shared parts, the
  message's Star, shared Reply, Reply all and Forward actions (no
  management menu), "Status in Outlook" and Open in Outlook. A record from a
  keep-disconnected account says "Retained from a disconnected account. Brief
  imports nothing more for it." Main sets that `retained` marker through the
  optional `SourceModule.contentDetail` hook (`src/main/sources/module.ts`),
  which `src/main/ipc/compose.ts` runs on every Content and Inbox detail:
  Outlook's sets it when the account is disabled and its sign-in is gone, so
  an account Cancel only paused does not read as retained. Coverage reports the held folders: a count and
  up to 20 names (`heldFolders`). A message no longer in a held folder has no
  detail. Every link a reader offers leaves Brief only when it is `https`
  (`httpsLink`, `src/renderer/src/lib/externalLink.ts`).
- **Contacts, Search and Ask.** Participants join Contacts through the mail
  identity rules, and every Microsoft address is an own address. Outlook Mail
  is in the Search page's Mail tab. Ask's tools name it as a mail source
  (`list_threads` covers all six thread sources; `get_record` adds a
  `Folder:` line), and an Outlook citation opens the held thread beside Ask;
  a message that is no longer held does not open. Ask's attachment facts
  (`src/db/source/sourceAttachments.ts`) read a held message's attachment
  rows on Gmail's terms: files and attached emails by MIME type, a cloud link
  as an unavailable `other` attachment with no MIME type and no link, and the
  `mediaKind` filter never matches a cloud link as an image or document. A
  message no longer in a held folder reports unsupported coverage.
- **Compose** ([validation](../validation/email-compose.md)) uses the
  main-owned neutral draft service and a separate account-scoped Graph writer.
  Read consent is independent of incremental Mail.Send consent, including
  tenant admin approval; lacking a send grant leaves the read source usable.
  Supported Markdown is rendered into HTML and text before Graph draft writes.
  An exact draft/version check precedes mutation, and uncertainty never
  automatically creates or dispatches a second message. Graph acceptance is
  not an acquired Sent record or recipient delivery. After Graph accepts a
  send, main checks the outcome at about 1, 3, 8, 20 and 60 seconds
  (confirm-sends-soon-after-send D1). Each check is the existing read of that
  one message: the send is confirmed when the message is not a draft and has a
  sent time. The checks stop at confirmation, when the account is disabled or
  disconnected, and at quit; Check again and launch recovery stay as before.
- **Message stars** (complete-uat-ws03-chat-threads-stars D5–D7). A message's
  Star writes its Outlook flag only after the user's Star, Unstar or Retry on
  an account that allows star sync ([Microsoft sign-in](microsoft.md), Allow
  star sync, `Mail.ReadWrite`); until then the star is kept in Brief as Not
  synced with "Allow star sync in Outlook". Main's `MessageStarSync` sends it
  through `GraphStarWriter` (`src/connectors/outlook-mail/graph-star-writer.ts`,
  built per write by `buildOutlookStarWriter` over a star-write token of the
  account's own credential), separate from the read client and the compose
  writer: its guard (`isAllowedGraphStarWrite`) admits only `PATCH
  https://graph.microsoft.com/v1.0/me/messages/{id}` with no query and the
  body exactly `{"flag":{"flagStatus":"flagged"|"notFlagged"}}`. Success needs
  the answer to name the message with that flag; a 404 is "Message no longer in
  Outlook", 401 (after one token renewal) and 403 are the consent reason,
  429, 5xx and a lost network are "Couldn't reach Outlook", anything else Not
  synced. Nothing retries by itself. The driver hands its start time to
  ingestion (`checkStartedAt`), and `outlookMailRepository.write` observes the
  flag with it (`observeProviderStar`): a check that started before a
  confirmed write never undoes it, and a later one makes Outlook's flag the
  truth again.
- **Disconnect** is per Microsoft account; see [Microsoft sign-in](microsoft.md).
- **Fixture** (D139): `BRIEF_OUTLOOK_MAIL_FIXTURE=1|oauth-pending|admin-approval`,
  owned by `src/main/devFixtures.ts` through `devFixturePort.ts`
  (`outlookMailMode`, `microsoftAuth`, `outlookGraphFetch`) and ignored unless
  dev. One corpus, `src/connectors/outlook-mail/test-fixtures.ts`, serves unit
  tests and e2e: a fake MSAL sign-in (`src/main/microsoft/testing/fixtureAuth.ts`)
  and a fake Graph at the SDK's terminal middleware. Two accounts:
  `fixture-user@outlook.com` (personal) and `fixture-work@contoso.example`
  (work); Add Microsoft account grants the personal one first, then the work
  one. `oauth-pending` makes sign-in hang until it is cancelled;
  `admin-approval` refuses the work account's `Mail.Read` as its tenant would
  (`AADSTS90094`). The fixture uses a plain cipher. Specs read
  the dev-only `globalThis.__briefOutlookFixture` hook (the Graph call ledger,
  per-account calls, sign-in count, and a hold on Graph replies). Message
  stars (complete-uat-ws03-chat-threads-stars D11): the fake Graph answers the
  star writer's `PATCH /me/messages/{id}` whose body is exactly the flag on any
  held message (any other PATCH of a received message stays refused), setting
  the flag with a new change key and a change the folder's next delta reports,
  so the next check in the same process reads it. The hook adds `starWrites()`
  (`"<flagStatus> <id>"`, each attempt in order), `setFlag(id, status)` (an
  external change, no write) and `flagOf(id)`.
  `BRIEF_OUTLOOK_MAIL_FIXTURE_STARS=fail|offline|gone|hang` (forwarded by
  `scripts/dev-launch.cjs`) makes every star write a 400 refusal, an unreachable
  network, a 404 or a request that never answers until aborted; the flag stays
  as it was. `BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE` (complete-uat-ws08-compose-sending
  D8), a comma list read only while the Outlook fixture is on
  (`devFixtures().outlookComposeOutcomes()`; forwarded by
  `scripts/dev-launch.cjs`; unknown values are ignored), takes the send values of
  `BRIEF_GMAIL_FIXTURE_COMPOSE`: `save-fail` (a draft create, native
  reply/forward or update is a 500 before writing), `send-lost` (`POST
  /me/messages/{id}/send` sends, then the reply is lost as a network failure),
  `send-lost-unsent` (lost; the draft stays unsent), `send-lost-gone` (lost; the
  draft is gone and nothing is in Sent Items) and `send-hang` (no reply until
  aborted), with the same precedence (`send-hang`, `send-lost-unsent`,
  `send-lost-gone`, `send-lost`), plus `check-fail` (Check again's message read
  fails, so the outcome stays unknown; applied in
  `src/main/emailComposeBindings.ts` like Gmail's). Each attempt the fake answers
  this way is still in the hook's call ledger. The corpus lives in each process's memory, so a star write main
  makes is seen by a check only when the walk runs in main too
  (`BRIEF_BACKFILL_IN_PROCESS=1`), and a relaunch starts from the default
  flags. Specs:
  `e2e/outlook-mail.spec.ts` (in-process and worker-mode tests),
  `e2e/outlook-mail-admin-approval.spec.ts` and `e2e/outlook-mail-signin.spec.ts`.
  Unit tests also use the in-memory `testing/fakeGraph.ts`.
- **Probe:** `npm run probe:outlook-mail -- --yes-real-account`
  (`scripts/probe-outlook-mail.ts`). It needs `BRIEF_MICROSOFT_CLIENT_ID`,
  signs in through Brief's own MSAL port into an in-memory cache, reads
  through the guarded Graph client (Inbox delta pages of at most 5 messages,
  following Microsoft's own nextLinks up to 20 pages, one message and its
  attachments) and writes redacted shapes only to
  `src/connectors/outlook-mail/__fixtures__/probe-shapes.json`. It also prints,
  as booleans only (`linksAllowed`), whether each real `@odata.nextLink` and
  `@odata.deltaLink` passed the guard, and a `linkCheck` summary per link kind
  (`allowed`, `refused` or `not-seen`); both must read `allowed` before the
  real-account check. Run it, with the user's go-ahead, before changing a
  Graph type.
- **Real-account check:** `BRIEF_OUTLOOK_MAIL_QA=1 npx playwright test
  e2e/qa-real-outlook-mail.spec.ts`, with `BRIEF_MICROSOFT_CLIENT_ID` in `.env`
  (or the shell, which wins, as in the app). A person completes the sign-in. It imports 3 months on
  an isolated profile, logs aggregates only, and checks through
  `BRIEF_QA_REQUEST_LOG` that Graph saw only GET. It is pending Brief's Entra
  app registration (evidence).
- **No macOS permission.** The source is network-only: no TCC category,
  Info.plist key, helper binary or native binding, so the dev bundle is not
  re-signed.
