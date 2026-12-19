# Slack — detail AGENTS.md points to

See also: [Slack design](../designs/slack-source-storage.md).

### Slack

- `SlackSourceConnector` (`src/connectors/slack/`), `slackRepository`
  (`src/db/slack/slack.ts`), `src/db/slack{Accounts,Conversations,Files,Inspection}.ts`,
  `src/main/slackSourceDriver.ts`, `src/main/storage/slackFileStore.ts` and
  `src/main/sources/slack/`, migration 055. Design and D115–D122:
  [docs/designs/slack-source-storage.md](../designs/slack-source-storage.md).
- **An account is the signed-in user in one workspace** (`slack:<team>:<user>`,
  from what the page reports; `src/db/slack/slackAccounts.ts`). Several
  workspaces run side by side, each with its own run slots (`slack:<id>`,
  `slack:files:<id>`); one `slack:sign-in` slot. A message is
  `message:<conversation>:<ts>`, a profile card `profile:<user>`, a party the
  handle `slack:<team>:<user>`. Sign in again reuses
  `connectConnector('slack', { accountKey })` and refuses another user or
  workspace (`wrong-account`).
- **The browser session is the only path** (add-browser-session-sources,
  tasks 17.5 and 17.6). The user signs in to Slack in Brief's own Chrome
  profile ([browser-session sources](../designs/browser-session-sources.md)).
  Brief keeps no Slack token or cookie: the session stays in that Chrome
  profile. `src/main/sources/slack/connection.ts` runs the sign-in, checks the
  team and user, and activates the account. The sign-in window, the pasted
  session, the `.env` development session, the macOS sign-in sheet
  (`brief-mac-web-auth-native`) and the `slacrawl` helper are removed.
- **Reads and writes go through the page source.** `SlackWorkspaceSource`
  (`src/connectors/slack/workspace-source.ts`) is the seam. Its one
  implementation, `src/connectors/slack/browser/`, calls the reviewed Slack web
  API methods with the page's own token: `workspaceSource.ts` reads,
  `writeClient.ts` posts and reacts. What a read brings is held in the
  worker's memory (`SlackHeldWorkspace`, `held-workspace.ts`) and mapped by
  `source-mapper.ts`. The account's work folder
  `<userData>/slack/stores/<accountId>/` holds only the read's yield marker.
  Errors are `SlackError` (`src/connectors/slack/errors.ts`).
- The bullets below keep the names of the steps of the former helper
  (`boot`, `counts`, `suggest`, `sync`, `threads`, `replies`, `sweep`,
  `files-fetch`, `emoji`, `react`). The page source runs each step with the
  same rules.
- **Pace (D119):** `SLACK_PACE` (`slackSourceDriver.ts`), one request in
  flight: first import history 40/min and files 20; steady 20 and 10; search
  10 and metadata 30 in both. `counts` every 30 s
  (`sourceSyncCadence.ts`) decides which selected conversations changed;
  `boot` at sign-in and when the catalog is 6 h old; `suggest` only while the
  picker needs it. Two 429s in a row exit `rate-paused`: the driver stores
  `paused_until = now + 15 min`, and the scheduled check returns
  **`deferred { notBefore }`**, never a failure: the next check is planned at
  the pause's end, with no failure count and no `last_success_at` change
  (`sourceSyncScheduler.ts`, `sourceSyncRuntime.ts`, outcome `deferred` in
  `src/db/source/sourceSyncSchedule.ts`). `invalid-auth` marks the session lost
  (`reconnect-needed`, "Sign in again"; records stay). A workspace whose page
  is not connected is blocked `reconnect-required` (`slack-session-missing`)
  and Slack is asked nothing. A pause shows
  as `interrupted`. Wording in code and docs is about load and courtesy, never
  about avoiding notice: the use is sanctioned by the user's employer.
- **What is walked.** No message history is read until the picker is saved
  (`setSlackSelection`; refused while the catalog is unavailable, and an empty
  selection is allowed). Sign-in does contact Slack before that (`auth-test`,
  then the catalog step: `boot`, `counts`, `suggest`), and so do the picker's
  retries; a scheduled check before the save contacts nothing. DMs and group DMs are selected by default, channels
  only by the user (ranked by the user's own messages and mentions, Slack's
  priority and recency; starred ones pre-checked). A check walks up to 20
  changed conversations (`SLACK_CONVERSATIONS_PER_CHECK`), in the first import
  and after it and per Connect or picker save, unread first (unread DMs, group
  DMs and mentions, then other unread, then the rest with DMs first; muted
  counts only with a mention, D118); the per-minute pace, not that number,
  bounds the load. A walk's marks come only from what the walk itself
  fetched, read from the helper's store right after `sync` (rows it
  inserted, by rowid; the message count of its first history page) and
  saved in their own statement before Brief's import (`markSlackWalkProgress`,
  migration 060), never from what Brief holds or imported, which late-reply
  reads of thread parents also change. Each is walked from the window start until
  it reaches it once (a walk cut short continues below its own oldest
  point, `walked_oldest`: `until` in the walk file; a walk that reached the
  window start but whose import yielded is only imported by the next check,
  `import_since`; reached once that import ends; a failed check still
  imports the conversations the helper finished and the pages it
  committed), then from `walked_newest` (the newest top-level message a walk
  that read Slack's newest messages reached) less 48 hours
  (`SLACK_CATCHUP_OVERLAP_MS`), and again only when Slack's `latest` passes
  `walked_latest`, the `latest` such a walk ran against (a walk below
  `until`, or a catch-up cut short, records neither). A conversation the
  helper found unavailable is walked again when the user rejoins it, selects
  it in the picker, or a week later (`SLACK_UNAVAILABLE_RETRY_MS`).
  **A conversation Slack refuses** (its own request answered
  `restricted_action`, `team_access_not_granted`, `ekm_access_denied` or any
  other Slack code that is not run-level; fork `brief-v0.2.3`'s
  `conversation_error`) fails nothing: the helper goes on with the next one,
  the check succeeds, the pages it committed first are imported as a walk cut
  short, and the refusal is kept on the conversation (`failed_at`,
  `failure_code`, `failure_count`, migration 061,
  `markSlackConversationRefused`). It then waits out a backoff of 1 hour,
  doubling to at most 24 (`slackRefusalBackoffMs`, the same rule in SQL as
  `slackRefusalOverSql`), taking no place in a check's 20 meanwhile; a walk
  that finishes clears it. Refused fewer than `SLACK_REFUSED_SET_ASIDE` (3)
  times in a row it still holds the first import open; three times in a row,
  it no longer does (`slackFirstImportDone`) and keeps being tried at its
  backoff. Content's coverage names every selected conversation Slack
  refuses, from its first refusal, with Slack's code in plain words
  (`slackRefusedConversations`, `slackRefusedLine`,
  `src/shared/web/slack.ts`). While it waits, a
  conversation whose earlier walk committed pages Brief has not imported
  (`import_since`) is still imported without a walk (`slackRefusalWaiting`,
  `planSlackWalk`). A thread Slack refuses in `replies`, or (fork
  `brief-v0.2.4`) inside `sync`'s walk, where the walk of its conversation
  goes on (`thread_error`; with 0.2.3 a refused thread still ends its
  conversation as a `conversation_error`), is set aside the same way on
  `slack_threads` (`markSlackThreadsRefused`, `slackThreadRefusals`): its
  `latest_reply` and `fetched_through` stay, and its own row brings it back
  once its backoff passes (`slackRefusedThreadsToRetry`: from the newest
  reply a successful read covered, `fetched_through`, else its parent, never
  from a broadcast reply a walk stored; at most a quarter of a check's 20
  thread reads, below
  unread followed threads; `planSlackThreadReads`), whatever the view or the
  sweep says. A swept thread holds its conversation's sweep mark until
  refused three times in a row, then the mark moves and the row carries the
  retry; a conversation held only by refused threads is recorded as swept
  with its point kept (`holdSlackSweep`), so it is not searched again before
  `SLACK_SWEEP_EVERY_MS`; and a mark moves only after the swept threads this
  check reads are imported. Refusals a `replies` run reported before it
  failed run-level are kept. Sign in again (the same store or a new one)
  forgets every refusal of the account, and picking a conversation again in
  the picker (it was not selected) forgets its own and its threads'
  (`resetSlackRefusals`); a thread's refusal is reset to due at once
  (`SLACK_REFUSAL_RESET_AT`), never removed, since its row may be its only
  retry. Run-level errors (a lost session, a rate pause, offline, a store or
  helper failure) behave exactly as before. The fork decides which is which (`BRIEF.md`,
  "Refused conversations and threads"). A late reply to a thread whose parent is older than the
  overlap comes two other ways (D122, `src/db/slack/slackThreads.ts`, migration
  057), with the conversation's walk marks untouched: the followed-threads
  view (`threads --until-ts`) on the check whose counts show unread
  followed-thread replies in a selected conversation
  (`slackFollowedThreadsUnread`, ext 3's thread counts), so an unread one
  arrives within 30 seconds. Recent followed threads also qualify on quiet checks. Otherwise the cadence is 5 minutes (durable
  `threads_checked_at`), and `replies` for followed threads of selected
  conversations that moved past what Brief holds; and a per-conversation
  `is:thread` search (`sweep`, 5 conversations a check, each every 15
  minutes, from `swept_through`; `unsupported` waits for the next catalog
  read) and `replies` for swept replies Brief does not hold. At most 20
  threads a check. The catalog, selection, thread follow state and VIPs
  (`slack_conversations`, `slack_threads`, `slack_vip_users`) are not record
  fields: they never make a revision and survive a keep-Disconnect. The
  picker read runs in main (`getSlackPicker`, `refreshSlackPicker`).
- **D122: no deletion evidence.** Slack's history omits deleted messages, so
  no Slack record is ever deleted or marked from a walk (`SLACK_DELETIONS_NOTE`,
  `src/shared/web/slack.ts`, said in Settings and Content). An edit older than
  48 hours is missed until Reimport. Every Slack record is `work`
  (`gstack-shortcut(dec-slack-work-context)`).
- **Inbox (D118):** `INBOX_WHERE.slack` (`inboxMembership.ts`) admits
  incoming, non-system messages in DMs, group DMs and starred conversations,
  direct mentions of the user anywhere (`@here`/`@channel` are not), and,
  unless the conversation is muted, VIP messages and replies in followed
  threads; a star outranks a mute. Unread is Slack's own `last_read` of the
  thread, else the conversation (`SLACK_PROVIDER_UNREAD_SQL`,
  `recordReadState.ts`). Brief checks recent followed threads even if the reply time stays the same.
  A missing point preserves the previous one. Brief never writes your local choices to Slack.
- **Custom emoji (add-slack-custom-emoji-images):** a workspace's custom emoji
  show as saved images in message bodies and on reaction chips. The reasons are
  in the change's design.
  - **Commands (fork `brief-v0.2.8`):** `emoji` makes one `emoji.list` request
    and replaces the store's `brief_emoji` rows. `emoji-fetch` downloads the
    images of named emoji into a staging folder. It takes names, never
    addresses, asks only `emoji.slack-edge.com`, and gets the proxy and no
    session (`childEnv`). `emoji.list` is the one workspace-wide listing Brief
    makes; channels and members keep the rule "no full list".
  - **Runs:** `slackSourceDriver.ts` has two steps on the `slack-emoji` lane
    (slot `slack:emoji:<id>`), started after each check and at boot by
    `sources/slack/emoji.ts`. `emoji` reads the list after the first catalog
    read and then at most every 24 hours (`slack_accounts.emoji_checked_at`), on
    the `meta` pace. `emoji-files` downloads batches of 50 names, the names
    that imported messages use first, with request starts 500 ms apart. It gives way to the workspace's other work (`slackWorkQueue.ts`, `background` and `waitingKind`). A send goes first: a run does not start while a send waits, and stops after the image in flight when one starts to wait. A waiting sync or file download waits for a slice of 10 images (`SLACK_EMOJI_SLICE`), so emoji download between the checks of a long import (interleave-slack-emoji-downloads).
  - **Failures:** a failed image is tried again after 1 hour, at most 5 times
    for one address. A try that could not reach the host is not counted, so a
    day offline fails no image. A failure of either command is one log line,
    `[slack-emoji] <code>`. It is never a failure of the import and changes no
    account state in Settings. Neither command runs in a rate pause or after
    the session is lost.
  - **Storage:** `slack_emoji` (migration 093, `src/db/slack/slackEmoji.ts`)
    is the lasting record, and the files are under
    `<userData>/slack-emoji/<account id>/` (`slackEmojiStore.ts`). A file is
    kept only when it is 1 byte to 2 MiB and its leading bytes are PNG, GIF,
    JPEG or WebP.
  - **Lifetime:** an emoji that Slack removes keeps its image. Disconnect with
    the data kept keeps the rows and files. Disconnect with the data deleted,
    and account deletion, delete both (`disconnect.ts`, `cleanupFiles`). Boot
    removes a file that no row names.
  - **Display:** each read of a Slack record returns a small map of that
    record's own custom emoji, as opaque image ids. The renderer loads an image
    through `brief-emoji:` (see [reader media](../designs/reader-media.md)).
    Stored text, search, Ask and the MCP tools are unchanged.
  - **Proved on a real workspace (2026-11-18):** `emoji.list` answered the owner's
    browser session: 5,373 names, of which 64 are aliases. 5,308 image addresses
    are on `emoji.slack-edge.com` and 1 is on `a.slack-edge.com`. The helper
    refuses the second host, so that emoji stays as typed.
- **Reactions (add-emoji-reactions-and-picker):** the user adds or removes
  their own emoji reaction on a live Slack message. The reasons are in the
  change's design,
  D1 to D5. This is the second Slack write after `chat.postMessage`, and it
  reverses D115's "no react operation".
  - **Commands (fork `brief-v0.2.9`, `brief_ext` 7):** `brief react --db {db}
    --request-stdin` and `brief reaction-status --db {db} --request-stdin`.
    The stdin request names the team, the user's own id, the conversation, the
    message ts, the emoji name, the action (`add` or `remove`), the request id
    and the authorization id. The emoji never goes in argv or a log. `react`
    makes one `reactions.add` or `reactions.remove` and, after a confirmed
    write, one `reactions.get`, and writes the result into `raw_json.reactions`
    of the message's mirror row. `reaction-status` makes only the read and the
    mirror write. The last `done` event carries the result: `react` is
    `confirmed` with `mirror` `fresh`, `absent` or `stale`, `rejected` with a
    code, or `uncertain`; `reaction_status` is `read` with `mirror`, or
    `unavailable`. The fork's `BRIEF.md` has the full shapes.
  - **Flow:** the IPC handler (`src/main/ipc/messageReactions.ts`) accepts the
    request in `message_reaction_requests` (migration 095,
    `src/db/reactions/reactionRequests.ts`) and hands it to the writer
    (`src/main/sources/slack/reacting.ts`). The writer checks the account and the
    target as a send does, then queues the work through `runSlackWork` with the
    `send` kind, so reactions keep the account's pace and order. The worker
    (`src/main/workers/slackReactionWorker.ts`) claims the request and runs
    `react`. On a fresh mirror it reads the one message from the worker's held workspace,
    maps it with the existing mapper and ingests it through `SourceIngestion`.
    No code writes `reactions_json` directly.
  - **Names:** a standard emoji goes by its Slack name (`slackNameOf`), a
    custom emoji by its own name, which the account must list in `slack_emoji`.
    A request from an existing chip sends the name that Slack stored for that
    chip, skin-tone forms included.
  - **Outcomes:** `already_reacted` on add and `no_reaction` on remove are
    confirmed. A limit, an unknown name, a missing message or conversation, an
    archived conversation, no membership and a rate limit fail with their own
    reason (`slackReactionReason`). A lost answer or a stale mirror is not
    confirmed: the writer runs `reaction-status` one time, and again after the
    account's next successful Slack work and at launch. Only the read repeats.
    A request claimed before a relaunch is not confirmed. A request that was
    never claimed fails as not sent.
  - **Disclosure:** Brief adds or removes the user's own reaction only when
    the user chooses it (design D8).
  - **Limits:**
    - A reaction on a message that the worker's held workspace does not hold, for example
      the user's own message just sent from Brief, is sent and settles, but
      shows in Brief only after that conversation is read again. A
      conversation that is held but not selected for import, and possibly a
      thread reply, is not read again by itself (TODOS.md).
    - An interrupted reaction shows as not confirmed, with Dismiss, and is
      never sent again automatically.
    - The picker has no skin tone choice. A skin-toned chip that Slack stored
      can still be joined or removed from its details.
    - Reactions are for Slack and WhatsApp only. iMessage gets no reaction
      control, only the composer's Emoji control (the change's
      proposal).
- **Files:** Brief queues eligible attachments below the size limit in **Settings → Automatic downloads** (25 MB by default) across imported messages. Larger files and files with unknown sizes wait for Download. Slack transfers files through `files-fetch` into a staging folder
  (`sweepTransferStaging`, `sourceFileStore.ts`, shared with WhatsApp) and
  `publishSourceFiles`, on the `slack-files` lane. **Free up space** (Settings,
  after confirmation, suggested at 100 MB): downloaded copies of messages
  older than 3 months not opened for 30 days are deleted through the journaled
  cleanup and set back to `on-demand`; through the worker
  (`free-slack-files`), or in main for a keep-Disconnected workspace. It is
  Slack only and concerns source copies, not the database reclaim that stays
  automatic (owner's decision 2026-10-02, "Profile and migrations").
- **A body shows as Slack shows it** (preserve-source-formatting,
  design D6
  and D7). The stored text does not change. Each reader converts it at
  display time through `src/shared/web/sourceBody/`: `bodyDialect` names the
  `slack` dialect, and `slack.ts` converts the text. Content, Inbox, Chat and
  a Contact's history show the same lists, quotes, code blocks and emoji.
  `slackText` stores a user mention as `**@Name**`. A message imported before
  this change keeps the plain name, because Brief cannot map a stored message
  again. A reaction shows its emoji (`reactionLabel`, `SlackDetail.tsx`), from
  the same table as the body (`slackEmojiData.ts`). A custom or unknown emoji
  code stays as typed, in a body and in a reaction.
- **Delete from Brief needs no erase at Slack's side.** Brief holds no
  helper store for Slack. The purge removes the record from Brief, and a
  legacy `helper-store:slack` receipt settles as done
  (`src/db/source/sourceRecordPurge.ts`).
- **D121: Disconnect, in both modes,** ends nothing at Slack and removes the
  account's work folder. Boot replays it, then removes work folders no account
  holds (`afterReplay`). Several workspaces share the `slack.com` site data,
  so Disconnect of 1 workspace keeps that data while another stays connected.
- **Profile cards (D117) are cards by record, not by kind:**
  `src/db/cardRecords.ts` is the ONE owner (`slackProfileSql`,
  `cardRecordSql`, `unaskedCardsSql`). Content and Inbox read `slack_messages`
  only; Search and Ask fold a Slack card into its Contact; Search tab counts
  leave cards out; Ask's record reads return Slack cards only when a card
  source is named, an unscoped `people: false` search over-fetches its KNN by
  at most `SLACK_CARD_KNN_EXTRA_MAX` (500, `src/db/rag/search.ts`), and
  `brief_context` counts Slack messages only. A card's identities are the
  handle, email and phone (`toE164`); only people seen in imported
  conversations have one (the fork calls `users.info`, never `users.list`).
  An Apple or Google card name outranks a Slack one (`contactClustering.ts`),
  a bot or app is a service (`contactEntityKind.ts`), and the user's own
  profile email is an own address whose domain is a work domain
  (`ownSlackAddresses`, `ownAddresses.ts`). The user's own profile is always
  imported (`usersSeen` adds `selfId`; the fork's `sync` fetches it), even when
  they wrote nothing in an imported conversation.
- **Profile repair runs only when naming evidence can have changed**
  (stop-unchanged-source-rewrites D5). `importSlackCatalog` marks DM and
  group DM profiles due (`markSlackProfilesDue`, which never moves an existing
  due time) in two modes. `'all'` marks every held DM and group DM: on a
  catalog read (Connect, the picker's catalog step, a check whose catalog is
  6 h old) and on a check where the workspace source's newest profile update
  (`SlackWorkspaceView.profilesUpdatedAt`) moved, or
  the store's epoch changed, since the last profile pass. Otherwise `'new'`
  marks only conversations new to the catalog or whose counterpart or members
  changed (`slackDmNamingEvidence`). The last stamp is kept per account in the
  backfill worker's memory and stored after the catalog import and after a
  profile pass that did not yield, so the first check after the worker starts
  always repairs every DM (the zero-message repair) and a check whose own walk
  rewrote profiles leaves the next one quiet. After such a pass the stamp is
  stored only when every profile the helper updated since the held stamp was
  among those the pass delivered; otherwise it stays, and the next check
  repairs every DM. A walk delivers the people of
  the conversations it covers (due, imported or targeted), never every
  catalog counterpart, so a quiet check re-delivers no profile. A rename the
  helper writes without moving `updated_at` waits for the 6-hour catalog
  refresh.
- **Fixture:** `BRIEF_SLACK_FIXTURE=1` (development builds only) serves
  the fixture Slack web client
  (`src/connectors/slack/browser/__fixtures__/slackWeb.ts`) to the browser
  path. It has 2 workspaces: Acme (`T0001`, user `U0001`: `#general`
  starred, `#random` not joined, a DM with Ana Costa and a Slackbot DM) and
  Other (`T0002`, user `U0009`: `#ops`). Its state lives in main's memory and
  is reset on relaunch. e2e specs control it through
  `e2e/helpers/slackBrowserFixture.ts` (sign-in, sign-out, posts, reactions
  and the outcome of the next post).

## Browser-session path

The browser path is the only Slack path since tasks 17.5 and 17.6 of `add-browser-session-sources`. Reference: [browser-session sources](../designs/browser-session-sources.md).

- A Slack workspace signs in in Chrome. Several workspaces share the `slack.com` site data, so Disconnect of 1 workspace keeps that data while another stays connected.
- The channel picker opens before any history read.
- Reads call the reviewed Slack web API methods with the page's own token (`src/connectors/slack/browser/`). Sends and reactions run in the backfill worker and read the conversation back before each post.
- The checks measured no change of Slack's unread state. The owner accepted that loading the Slack client can show the user as online; that effect is not measured (record).
- Disconnect ends nothing at Slack. Settings links to Slack's account settings.

## Set-aside messages and conversations

Make-source-imports-resilient group 9 (`src/connectors/slack/browser/workspaceSource.ts`, `src/main/slackSourceDriver.ts`, `src/db/slack/slackSetAside.ts`):

- Slack sets aside 1 `message` in the shared table, and a `conversation` in its own columns. The container kind is `conversation`. A refused thread stays in its own columns too.
- A history or replies page is checked message by message. A message of another form (`slack-message-unreadable`) is set aside as 1 message, and the walk goes on.
- A conversation whose history repeats its cursor (`slack-conversation-unreadable`), or answers 5xx after the session retries (`slack-conversation-unavailable`), is a failure of that conversation. It goes into Slack's own refusal columns with its item code and its own backoff, and the walk goes on with the next conversation. Slack keeps its own threshold of 3 refusals (`SLACK_REFUSED_SET_ASIDE`).
- 5 such failures in a row end the run as `slack-offline`. Many messages of another form pause this source as a changed page. Then nothing is set aside.
- `importWalk` saves the walk's marks and imports the conversations that it finished before it rethrows any other error.
- Retry units: a message is read again at its own timestamp, at most 20 for each check. A message that Slack no longer gives leaves the list, and nothing is deleted. A conversation or a thread comes back by its own backoff in its own columns.
- Settings counts and lists the refused conversations and threads with the shared set-aside items, through the Slack adapter (`slackSetAside.ts`). The reason of a refusal that Slack names is `slack-forbidden`.
- Files: a file read with no answer in time, or with 2 server failures, fails that file only (`slack-file-read-failed`). 5 in a row stop the download pass as `slack-offline`.

## Automatic body recovery

Brief uses the primary Slack text once. If it is blank, Brief checks supported sections and rich text, then message attachment text or fallback. It skips actions and link previews. An unsupported structure cannot replace a reliable body.

After the first import, due retries take priority. With no eligible retries, Brief checks up to five earlier empty messages in selected conversations. It checks ordinary messages without files first. It reads replies under their parent and preserves the ordinary conversation position. An absent repair target stays eligible for retry. A file can have no caption.

An exact timestamp read can omit directory information. At the same edit, Brief retains the current message metadata and applies the text and mention result. If a previous empty import lost its sender during a targeted read, Brief checks the current sender and message again. It can restore sender and participant details from the immediately preceding version for the same sender, thread and edit. It never uses historical text for that correction.
