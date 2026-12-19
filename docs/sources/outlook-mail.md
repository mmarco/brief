# Outlook Mail — detail AGENTS.md points to
Brief checks up to 25 held Inbox items per pass, including the newest 10. It requests item IDs,
parent folders and read flags together. Missing flags and folder mismatches leave the saved status
unchanged. The [Inbox window](../inbox.md#unread-state) applies independently of folder reconciliation.


See also: [Microsoft sign-in](microsoft.md),
Outlook Mail validation, the
change `openspec/changes/add-microsoft-outlook-mail/` (design D133–D143).

### Outlook Mail

- `OwaMailSourceConnector` (`src/connectors/outlook-mail/owa-source-connector.ts`)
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
  with its browser session kept, which reads as Paused; Connect returns once
  the sign-in binds the account and the import continues in the background. The one
  `microsoft` lane runs one account at a time, so a second account's first
  import waits (`gstack-shortcut(dec-microsoft-one-lane)`).
- **Reads use the account's signed-in Outlook web app** (add-browser-session-sources
  D5, D5a, D14; `src/connectors/outlook-mail/browser/client.ts`). The client
  loads the web app for the account, observes the app's own service call, and
  calls the app's read actions from inside the page with the page's own
  headers (`app.ts`): `FindFolder`, `FindConversation`, `GetConversationItems`,
  `GetItem`, `GetAttachment` and `FindItem` (`OUTLOOK_READ_ACTIONS`). Each
  request is checked against `OUTLOOK_READ_CALLS` before it starts. The client
  has no write action, so an import never sends, moves, deletes, flags,
  categorizes or marks a message read. It maps each answer into the Graph-shaped
  values of the acquisition seam (`OutlookMailSourceClient`), so the payload,
  the mapper and the repositories do not change. Exchange ids and the REST ids
  of held records differ only in 2 characters (`/` and `+` against `-` and
  `_`). The session opens the plain `/mail/` page. Each load of the
  `login_hint` page starts a silent authorize, and many loads in a short time
  ended the session once, so the `login_hint` page opens only when the plain
  page shows another account.
- **Account state.** A signed-out page or an authentication refusal is
  `BrowserSignInNeededError`, and the account goes to `sign-in-needed`. An
  incompatible mailbox response can pause the affected Outlook reader. The
  browser account enters `needs-update` for a shared identity failure. The scheduler and boot dispatch only accounts whose browser
  state is `connected`.
- **Folders held** (D142). Every mail folder except Junk Email, Deleted Items,
  Sync Issues and the Outbox, with their subfolders (`OUTLOOK_EXCLUDED_ROLES`,
  `src/source/payloads/outlook-mail.ts`). Each run reads the folder tree first
  and `applyOutlookFolderTree` stores it (`outlook_mail_folders`), recomputing
  `held` for each folder and for the messages of every folder whose held state
  changed, in one transaction. `outlook_mail_messages.held` is applied at read
  time, like WhatsApp's `deleted_at`: Inbox, Content, stars and Search read
  only held messages (`OUTLOOK_HELD_SQL`, and a `NOT EXISTS` in
  `sourceEligibleSql`), so a move needs no re-index.
- **Conversation walks** (D143; `owa-source-connector.ts`). The web app gives
  no change list for a folder, so each check walks each held folder's
  conversations from the newest, 25 a page. A first walk goes down to the lower
  bound fixed when the walk started. A later check reads only conversations
  with activity after the folder's catch-up point, the newest conversation of
  the last completed pass, and saves the new point only after every page above
  it commits. The point is kept in `outlook_mail_folders.delta_link` with the
  prefix `owa:`; a link without the prefix, which the earlier path stored, is
  ignored. A lost catch-up point walks the folder again within the window. Each
  check also walks 1 held folder in full, in turn, so changes without new
  conversation activity arrive within as many checks as there are held
  folders. Each page commits with its checkpoint, so an interrupted walk
  resumes after its last committed page.
- **Bodies are the message's full body, never its preview** (D140), asked as
  HTML (`BodyType: 'HTML'`) and normalized to Markdown by `normalizeContent`
  like Gmail's. A body equal to a non-empty preview while
  the content is longer fails the message (`outlook-mail-body-fallback`).
  Full readers show the stored HTML in the original email view
  (native-email-rendering); inline parts show only from held bytes.
  `threadId` is the message's conversation id, so Inbox groups by it. The deep
  link opens the message in the Outlook web app, kept only when it is `https`.
- **Deletion only on proof** (D137). After a full walk of a folder (a first
  walk, a re-walk or the reconciliation walk), each held message of the folder
  that the walk did not find is read again (`GetItem`). Only Microsoft's
  `ErrorItemNotFound` for that item can delete it, and not alone. The ids of
  this path are not immutable: the real app answered the same ids with and
  without `Prefer: IdType="ImmutableId"` (2026-12-07), so a move can give a
  message a new id. So Brief first searches every folder for the message's
  Internet Message-ID (`FindItem`):
  - found once: the message was moved, and its record keeps its key with the
    new id in `outlook_mail_messages.message_id`;
  - found nowhere: Brief keeps the message's acquired content and marks it
    Deleted at source (retain-deleted-source-records);
  - no Internet Message-ID, several matches or a failed search: no verdict, and
    the message is read again later.

  A message that the walk finds under a new id keeps the key of the 1 live
  record with its Internet Message-ID whose id Outlook no longer knows. A
  message in an excluded folder (Deleted Items, Junk) that Brief holds is
  updated and stops being shown, like a trashed Gmail message. Any other
  failure changes nothing, and the id is read again later.
- **Inbox, Unread, Starred, Drafts and Sent** (docs/inbox.md). Inbox
  membership is the Inbox folder (`provider_inbox`). Unread is Outlook's read
  flag, overridden by the user's choice in Brief and never written back. The
  Outlook flag is the message's own star ("Flagged in Outlook"; `flagged` is
  starred, `complete` and `notFlagged` are not); a conversation's Brief star
  goes in `inbox_mail_stars` (072 adds `outlook-mail` to its CHECK).
  Brief-owned private drafts open in the shared composer; imported drafts
  require a verified exact provider binding and current revision. A committed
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
  `outlook_mail_file_cleanup`). During the mail check, eligible attachments download as
  private copies one at a time through the web app's `GetAttachment`. Brief downloads files with a known size below the size limit in **Settings → Automatic downloads** (25 MB by default) automatically. Choose Download for larger files or files with an unknown size. Brief copies the original MIME when Outlook supplies it.
  If Outlook returns only a structured message or calendar item, Brief can save a local text preview. A cloud link (`referenceAttachment`) is never
  downloaded: it keeps its name and its `https` link only. Main's Content
  actions follow Gmail's: Reveal, Save a copy, Retry, Cancel and media viewing
  for copies (`src/main/ipc/content.ts`, `liveDetailFiles.ts`,
  `src/db/contentMedia.ts`), and Open only for a cloud link with an `https`
  address. File downloads drain only while the account is enabled and its
  browser state is `connected`.
  A `GetAttachment` HTTP 400 or 404, item refusal, or changed response fails only that file.
  A lost session or provider cooldown stops the pass and leaves its file pending.
  Brief stores a distinct reason for an HTTP rejection, a changed response, or
  missing bytes. Other eligible files continue in the same pass. An unavailable item waits for a manual retry. A transient failure
  can get 3 automatic retries after its first try, then needs Retry. Retry
  starts one more try for that item. A cancelled transfer or lost session does
  not consume an item try. The development app writes allowlisted diagnostics
  to its `npm run dev` terminal with the prefix `[outlook-mail-attachment]`.
  The diagnostic includes only the stage, HTTP status, response category,
  attachment class, and expected-field presence. It contains no message or
  attachment IDs, names, URLs, or bytes. Each client logs at most 80 diagnostic
  lines. On the tested account, Outlook rejected an explicit MIME shape with
  HTTP 400. Its default response for an affected attached message returned
  HTTP 200 with an item but no MIME or file content. For a matching item,
  Brief converts the supplied body to inert text. The local file name starts
  with `Outlook preview - ` and ends in `.txt`. Brief keeps the source metadata.
  A clipped body, missing text, unsupported type or nested attachment prevents the export.
  Open the original in Outlook for formatting and embedded content.
  Choose **Retry** on a previously failed item to check for a usable body.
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
  main-owned neutral draft service and a separate account-scoped browser writer
  (`src/connectors/outlook-mail/browser/writer.ts`). Draft create, native reply,
  reply-all and forward, update, attachments and discard call the web app's own
  service actions from inside the page. Each saved draft is read back from
  Drafts. A discarded draft moves to Deleted Items and must no longer be in
  Drafts. Every request is checked against `OUTLOOK_WRITE_ACTIONS`, and every
  change must act on one of the user's own drafts only. Supported Markdown is
  rendered into HTML and text before a draft write. A send reads the draft back
  just before it sends and compares its recipients with the attempt
  (`runWriteStep`). A mismatch, an extra recipient, a draft with no recipient, a
  lost session or a changed page stops before the send
  (`OutlookWriteNotStartedError`). The send is 1 `UpdateItem` call with
  `SendAndSaveCopy`, never repeated, and Sent Items confirms it. A reply sends
  the original's change key. Uncertainty never automatically creates or
  dispatches a second message. After Outlook accepts a send, main checks the
  outcome at about 1, 3, 8, 20 and 60 seconds (confirm-sends-soon-after-send
  D1). Each check reads that one message: the send is confirmed when the
  message is not a draft and has a sent time. The checks stop at confirmation,
  when the account is disabled or disconnected, and at quit; Check again and
  launch recovery stay as before. Compose needs no grant of its own.
- **Message stars** (complete-uat-ws03-chat-threads-stars D5–D7). A message's
  Star sets its Outlook flag only after the user's Star, Unstar or Retry. Main's
  `MessageStarSync` sends it through the browser star writer
  (`src/connectors/outlook-mail/browser/starWriter.ts`, through
  `src/main/stars/outlookStars.ts`), separate from the read client and the
  compose writer. A star sets the flag of 1 exact message to Flagged and an
  unstar to NotFlagged, with the web app's own `UpdateItem` service action. The
  request carries 1 flag update and nothing more (`OUTLOOK_STAR_ACTIONS`:
  `UpdateItem` and `GetItem`). The writer then confirms the flag from Outlook's
  own record of that message. It writes once: a missing confirmation is
  `interrupted`, never a second write. A lost session is `consent` (Reconnect),
  a changed page `refused`, a message that is gone `gone`, and a server failure
  or no confirmation `interrupted`. Nothing retries by itself. The driver
  hands its start time to ingestion (`checkStartedAt`), and
  `outlookMailRepository.write` observes the flag with it
  (`observeProviderStar`): a check that started before a confirmed write never
  undoes it, and a later one makes Outlook's flag the truth again.
- **Disconnect** is per Microsoft account; see [Microsoft sign-in](microsoft.md).
- **Fixture** (D139): `BRIEF_OUTLOOK_MAIL_FIXTURE=1` (dev builds only) starts
  the test Chromium, the fixture sign-in page and the fixture Outlook web app
  (`src/connectors/outlook-mail/browser/__fixtures__/owaWeb.ts`) on loopback
  hosts (`src/main/browser-session/fixtureMode.ts`, `src/main/devFixtures.ts`).
  The visible sign-in window has no DevTools endpoint, so a spec plays the user
  through the dev-only `globalThis.__briefBrowserFixture` in main
  (`e2e/helpers/outlookBrowserFixture.ts`). Two accounts:
  `fixture-user@outlook.com` (personal) and `fixture-work@contoso.example`
  (work). The fixture keeps every mailbox in main's memory, so a relaunch
  starts from the default mailboxes and with no signed-in session.
  `__briefBrowserFixture.outlook` offers the service call ledger (`calls`,
  `actionsOf`), the writes, send calls and Sent messages, `stateChanges`,
  `flagOf` and `isRead`; `add` and `setFlag` for external changes;
  `setMalformed` for a changed page; `setFlagOutcome` and `setSentVisible` for
  write outcomes; and `hold`, `held` and `release`, which make the service calls
  (of 1 action, when given) wait. Specs: `e2e/outlook-mail.spec.ts`
  (in-process and worker-mode tests), `e2e/outlook-mail-signin.spec.ts`,
  `e2e/outlook-mail-stars.spec.ts` and `e2e/browser-session-outlook.spec.ts`.
  Unit tests use the in-memory `testing/fakeOwa.ts`.
- **Real-account check:** `npx tsx scripts/browser-session-check.ts --profile
  <dir> --source outlook-mail` on a test profile outside the real Brief data
  folders. It prints counts only. `--write <approved recipients file>` also
  runs the write proof (record).
- **No macOS permission.** The source needs no TCC category, Info.plist key,
  helper binary or native binding, so the dev bundle is not re-signed.

## Proven on the real app

- An import never marks a message as read. The unread counts did not change in any check (record).
- Draft save and discard, send, reply, flag and unflag are proven (record). Forward, reply-all and a second Microsoft account are not proven on the real app.

### Failure messages of a row (2026-12-08, changed by make-source-imports-resilient group 8)

- The row reads its failure from the sync status: the outcome that the last run recorded on the schedule row. A
  failure shows only while no page was committed after it (`last_committed_at` is not after `failed_at`). Main keeps
  no failure text in memory.
- The text comes from the 1 catalog of failure texts (`src/shared/web/sourceFailureCopy.ts`, `outlookFailureMessage`).
  A failure of the whole connection reads "Importing Outlook Mail stopped: <cause>. Brief tries again at the next
  check." Example cause: "Outlook did not answer" (`outlook-mail-unavailable`).
- A part of the mail that Outlook cannot give does not stop the run (make-source-imports-resilient D3, D8):
  - The client gives what Outlook answered for each conversation of a batch. The connector's item guard asks again
    alone for a refused conversation. A second refusal sets it aside as 1 `thread`
    (`outlook-mail-conversation-unavailable`), the page commits, and the walk goes on. The log has Outlook's own code
    (`[outlook-mail] Outlook refused 1 conversation: <code>`).
  - A message of another form is set aside as 1 `message` (`outlook-mail-message-unreadable`). A folder whose list
    Outlook refuses twice is set aside as 1 `folder` (`outlook-mail-folder-unavailable`), and the walk goes to the
    next folder without the folder's catch-up point.
  - Many bad items in a run pause this source as a changed page. 5 refusals in a row end the run as
    `outlook-mail-unavailable`.
- Each run first reads up to 20 due set-aside items again: a conversation and a message by id, a folder by its first
  page. A message that Outlook no longer gives leaves the list and goes to the checkpoint's verification list, which
  deletes only on Outlook's proof (D137).

## Automatic body recovery

When a conversation omits the body or reports truncation, Brief checks the full item. The item ID, folder and change key must agree. A preview cannot replace a body. If the answer remains ambiguous, Brief keeps reliable text and defers the item.

Each folder tree check also examines up to five held messages with empty or partial normalized text in the import window. A matching full item can correct the body while retaining the stored files, flags and participants. Folder reconciliation handles moves and changes. A meeting response can legitimately have no text.
