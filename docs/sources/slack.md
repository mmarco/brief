# Slack — detail AGENTS.md points to

See also: [Slack design](../designs/slack-source-storage.md).

### Slack

- `SlackSourceConnector` (`src/connectors/slack/`), `slackRepository`
  (`src/db/slack/slack.ts`), `src/db/slack{Accounts,Conversations,Files,Inspection}.ts`,
  `src/main/slackSourceDriver.ts`, `src/main/storage/slackFileStore.ts` and
  `src/main/sources/slack/`, migration 055. Design and D115–D122:
  [docs/designs/slack-source-storage.md](../designs/slack-source-storage.md).
- **An account is the signed-in user in one workspace** (`slack:<team>:<user>`,
  from Slack's `auth.test`; `src/db/slack/slackAccounts.ts`), read through a
  Brief-owned store of Brief's slacrawl fork at
  `<userData>/slack/stores/<storeId>/`. Several workspaces run side by side,
  each with its own run slots (`slack:<id>`, `slack:files:<id>`); one
  `slack:sign-in` slot. A message is `message:<conversation>:<ts>`, a profile
  card `profile:<user>`, a party the handle `slack:<team>:<user>`. Sign in
  again reuses `connectConnector('slack', { accountKey, signInId })` and
  refuses another user or workspace (`wrong-account`).
- **D116: the session is the user's own, read in a Brief window and kept only
  through safeStorage.** `signInWindow.ts` opens app.slack.com in an in-memory
  partition (never `persist:`), sandboxed, with no preload; navigation is
  https-only (SSO crosses hosts), popups open as child windows, permissions
  and downloads are refused. The "paste a sign-in link" field loads only an
  `isSlackLink` URL (`signIn.ts`: https on slack.com or a subdomain, no
  credentials or port). At `app.slack.com/client/<team>` main reads the `d`
  cookie and the team's `xoxc` token from `localConfig_v2`; `runSlackSignIn`
  closes the window (its session storage is cleared on close) and only then
  returns them to `module.ts`'s `connect`, which runs the helper's
  `auth-test` and checks team and user before anything is stored. The credential
  (`connector-state/slack-accounts/<sha256(key)>.bin`, async `safeStorage`,
  `credential.ts`) is prepared in a temp file, fenced against a Disconnect
  that began meanwhile (`signInFence`, `module.ts`), committed and the account
  activated in one synchronous turn; boot deletes credential files of no
  enabled workspace (`sweepSlackCredentials`). It reaches the backfill worker
  in the run spec and the helper only as `SLACK_TOKEN`/`SLACK_COOKIE` in its
  environment (the gog rule). Main never sends the `xoxc` token or `d` cookie
  to the renderer (only a pasted session goes the other way, once; below).
  The pasted sign-in link, which may carry a sign-in token, goes
  renderer → main once (`brief:slackSignInLink`) and is never echoed back,
  logged or stored; `onSlackSignIn` carries states and fixed codes only. Slack needs no exception
  to the safeStorage rule (unlike D88). Never install a Slack app or bot,
  decrypt Chrome's cookie store or use remote debugging.
- **A pasted session is a supported sign-in (D116, owner's decision
  2026-10-04)**, for identity providers that refuse every embedded browser
  (Entra Conditional Access error 53003: passkey required). The dialog's
  "Sign in with a session token" part takes the `xoxc` token and `d` cookie
  the user copies from their own browser; Brief never reads another app's
  cookie or credential store. They cross renderer → main exactly once,
  `brief:slackSignInWithSession` (zod: `SLACK_TOKEN_PATTERN`, bounded
  cookie; the shape rules have one owner, `src/shared/web/slack.ts`,
  `normalizeSlackSession`: `d=` and anything from `;` dropped), are never
  echoed, logged or kept in renderer state (uncontrolled password inputs,
  emptied on submit), and reach `connect` as the main-only
  `ConnectOptions.slackSession` through the shared Connect path (retention
  fence, epoch), then take the window path's steps unchanged. The encrypted
  credential records its `origin` (`window` | `pasted`; a payload without
  one reads as `window`). **Dev only:** `SLACK_USER_TOKEN` and
  `SLACK_USER_COOKIE` in `.env` (gitignored; a plaintext dev convenience like
  the API keys, `.env_local_template`) make the dialog offer "Use the Slack
  session from .env (dev)" (`brief:getSlackDevSession` returns only a
  boolean; `brief:slackSignInWithDevSession` has main read them,
  `devSession.ts`, origin `pasted`) only when the main bundle was compiled by
  `electron-vite dev` (`import.meta.env.DEV`, a build-time literal) AND
  `isDevBuild()` holds: BRIEF_DEV_PROJECT_DIR alone, which any launch
  environment can set, is not enough. A packaged build never reads them: its
  build has no development switches, so `isDevBuild()` is false and the two
  names are removed at start (`development-switches` spec). `slack.env` is retired.
- **Browser sign-in on macOS (D116, slack-sign-in-macos-sheet).** The dialog's
  first option on macOS, "Sign in with your browser", is
  `brief:slackSignInWithBrowser` (`{ signInId, accountKey?, backfillDays? }`,
  refused off macOS by `requireSourceRequest`) → `ConnectOptions.slackBrowser`.
  Main opens macOS's sign-in sheet (`webAuth.ts`, the `brief-mac-web-auth-native`
  addon) on `https://slack.com/ssb/redirect`, sharing the user's browser
  sign-ins, with callback scheme `slack` (nothing registers `slack://`). The
  hand-off `slack://<team>/magic-login/<key>` passes `slackHandoff` or fails
  `handoff-refused`; a hidden sign-in window redeems it with
  `auth.loginMagicBulk` (`slackRedeemUrl`) and then reads `/client/<team>` as
  any window sign-in. The hand-off never leaves main; a missing or failed
  sheet is `browser-unavailable`. Origin `window`: Disconnect signs it out.
- **The helper owns reads, explicit text sends, the user's own reactions and own-session sign-out** (D115, D121): `slacrawl-client.ts` is the one
  spawner, with fixed reviewed shapes in `SLACRAWL_COMMANDS` (`slacrawl brief
  auth-test|auth-signout|erase-message|boot|counts|suggest|sync|files-fetch|threads
  [--until-ts]|replies|sweep|send|send-status|emoji|emoji-fetch|react|reaction-status`; read commands also have private `--yield-file` shapes; `assertAllowed`
  refuses anything else; the fork's `init-store` serves only
  `scripts/capture-slacrawl-schema.mjs`), a minimal env (`HOME` inside the
  store; `HTTPS_PROXY` from `session.defaultSession.resolveProxy`, `proxy.ts`;
  only `SLACRAWL_STUB_*` knobs pass, in fixture mode) and `lines.ts` framing.
  The fork refuses any Slack method outside its compiled allowlist (reads plus
  `auth.signout` for Disconnect, `chat.postMessage` only for one explicit durable dispatch, and
  `reactions.add` or `reactions.remove` only for one explicit reaction, read back with `reactions.get`;
  `internal/brief/transport.go`, tested by
  `TestTransportRefusesMethodsOutsideAllowlist`, in the fork at the pinned
  tag) and names Brief in its User-Agent. Brief's tree checks only the command
  shapes and the binary's sha256, not the methods. Only `store-reader.ts`
  opens `slacrawl.db`, read-only; the client, `schema.ts`, `store-reader.ts`
  and `source-mapper.ts` isolate the store schema and mapping. A helper
  replacement also touches `slackSourceDriver.ts` (command order, walk file,
  pace), `slackFileStore.ts` (the `files-fetch` staging and `.part` output),
  `sources/slack/checks.ts`, `files.ts` and `binary.ts`, the installer and the lock.
- **The store schema is pinned** (`SLACRAWL_SCHEMA_VERSION = 8`, upstream's
  `user_version`, and `SLACK_EXT_VERSION = 7`, the fork's `brief_ext`; 7 adds the `react` and `reaction-status` commands and no table (`brief-v0.2.9`), 6 adds `brief_emoji` (the custom emoji list, `brief-v0.2.8`), 5 adds `brief_erasures` (Delete from Brief's local erase), 4 the durable `brief_send_ledger`, 2
  added the followed-threads view and the thread-reply sweep, 3
  `client.counts`' threads section, `brief-v0.2.1`); any
  other version is `slack-schema-drift` and nothing is read. One exception: the
  reader also opens a store at extension 5 (`SLACK_EXT_MIN_VERSION`), because the
  Windows helper is a separate pinned source build that can lag the macOS
  release. Such a store has no `brief_emoji`; every other read works, and only
  `emoji()` is refused. A store below extension 7 (`SLACK_REACTIONS_EXT_VERSION`)
  cannot take reactions: React is unavailable, and reading and text sending do
  not change. Upgrading the
  fork: tag `brief-vX.Y.Z` in the fork, bump `slacrawl.lock.json` (`version`,
  `url`, `githubRelease`, `sha256` together), `npm run install:slacrawl`,
  `node scripts/capture-slacrawl-schema.mjs`, update both versions and
  `schema.test.ts`, `npm run probe:slack -- --store <owned store>`.
- **Catalog progress (fork `brief-v0.2.7`, show-import-progress D7):** `boot`
  emits `progress {phase:"catalog",channels,direct_messages}`, `counts`
  `progress {phase:"counts",conversations,unread}`, and `suggest`
  `progress {phase:"suggest",reached_ts}` then `{phase:"suggest",suggested}`:
  counts and a reached time only. `SlacrawlClient` parses them
  (`onCatalogProgress`); main forwards them on the sign-in's `reading-catalog`
  events, and the dialog shows the steps with *Choose conversations* as its one
  Primary. An older helper sends none, and the steps then move on the sign-in's
  own events with no counts.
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
  (`reconnect-needed`, "Sign in again"; records stay). A credential file
  macOS secure storage will not decrypt (`slack-session-unreadable`, a
  re-signed bundle) reads the same to the user: the check is blocked
  `reconnect-required` and the row says secure storage refused it, not
  Slack; main remembers it in memory only (never `session_lost_at`) and asks
  secure storage again only after Sign in again or a relaunch. The schedule's
  `reconnect-required` block for that code is lifted (`clearSourceSyncBlock`,
  `src/db/source/sourceSyncSchedule.ts`, that error code only) as soon as a later
  launch decrypts the session or Sign in again writes a fresh one, even if
  that check is then offline. A pause shows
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
  arrives within 30 seconds, else every 5 minutes (durable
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
  `recordReadState.ts`), not the Messages/WhatsApp unread start; Brief's read choice still
  wins and is never written to Slack.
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
    `react`. On a fresh mirror it reads the one message from the helper store,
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
  - **Disclosure:** the sign-in dialog says that Brief adds or removes the
    user's own reaction only when the user chooses it. Workspaces that are
    already signed in are not asked to sign in again (design D8).
  - **Limits:**
    - A reaction on a message that the helper store does not hold, for example
      the user's own message just sent from Brief, is sent and settles, but
      shows in Brief only after that conversation is read again. A
      conversation that is held but not selected for import, and possibly a
      thread reply, is not read again by itself (TODOS.md).
    - An interrupted reaction shows as not confirmed, with Dismiss, and is
      never sent again automatically.
    - Windows has no reactions until its helper is rebuilt: its store stays
      below extension 7 (TODOS.md, `add-windows-parity`).
    - The picker has no skin tone choice. A skin-toned chip that Slack stored
      can still be joined or removed from its details.
    - Reactions are for Slack and WhatsApp only. iMessage gets no reaction
      control, only the composer's Emoji control (the change's
      proposal).
- **Files:** Brief queues eligible attachments below 25 MB across imported messages. Larger files and files with unknown sizes wait for Download. Slack transfers files through `files-fetch` into a staging folder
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
- **Delete from Brief erases the message from the workspace's store while it
  stays connected** (erase-helper-cached-records, fork `brief-v0.2.6`, extension
  5): the purge's `helper-store:slack` receipt names the message (team,
  conversation, ts), main asks the backfill worker (`slack-erase-message`,
  `src/main/workers/helperErase.ts`), and the worker runs `slacrawl brief
  erase-message --db --team --conversation --ts` in the workspace's helper turn
  (D119) with no session or proxy in its environment. Offline, in one
  `BEGIN IMMEDIATE` with secure delete (and FTS5 `secure-delete`), the helper
  removes the message, its edit history, file and mention rows, search rows,
  thread keys, sweep hits and channel preview, clears `raw_message` of its send
  receipt (receipt kept), records `brief_erasures(channel_id, ts)` so no later
  sync, replies or sweep stores it again, re-checks every holder and reports
  nothing left; only then is the receipt done and the job complete. A failure
  keeps `helper-cache-retained` and is retried (same-session backoff, then
  the next launch); Disconnect's quiesce ends and awaits an in-flight erase first. A profile card is not erased (slacrawl re-reads profiles from Slack on
  every check): its receipt waits for Disconnect, and the window says so
  (`gstack-shortcut(dec-slack-profile-helper-cache)`, TODOS.md).
- **D121: Disconnect, in both modes,** runs `auth-signout` (best effort,
  25 s; only Brief's own session), deletes the credential and removes the
  whole helper store; boot replays it, then removes store directories no
  account holds (`afterReplay`). An unconfirmed sign-out says the session may
  still be listed in Slack (`SLACK_SIGNOUT_UNCONFIRMED`); one whose credential
  secure storage would not open never asked Slack, and the row says so
  (`SLACK_SIGNOUT_UNREADABLE`). A browser sign-in is Brief's own session
  (origin `window`) and is signed out like one. A pasted session
  (origin `pasted`) is never signed out: it is the user's browser session and
  signing it out would end their browser's Slack. Its credential and store
  are deleted all the same, and the row says it was left signed in
  (`SLACK_SESSION_LEFT_SIGNED_IN`).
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
  6 h old) and on a check where the helper store's newest profile update
  (`max(users.updated_at)`, `SlackStoreReader.profilesUpdatedAt`) moved, or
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
- **Fixture:** `BRIEF_SLACK_FIXTURE=1` (dev builds only; with
  `BRIEF_SLACRAWL_BINARY` and the plaintext fixture cipher it is honored only
  by `slackDevSwitches()` in `binary.ts`: unpackaged Electron, as e2e runs, or
  a main bundle compiled by `electron-vite dev` with `isDevBuild()`, so a
  packaged Brief ignores all three whatever its environment): the fake sign-in
  `slackSession()` in `src/main/devFixtures.ts` (through `devFixturePort.ts`)
  skips the window, and `binary.ts` (reading the flag directly) runs
  `seeds/slacrawl-fixture/slacrawl-stub.sh`; the stub and the in-process fake
  share `runSlacrawlFixture` (`src/connectors/slack/fixture-core.mjs`). Knobs:
  `SLACRAWL_STUB_SCENARIO` (default, invalid-auth, rate-paused, schema-drift,
  ext-drift, malformed, stall, offline, file-gone, wrong-user, long-channel,
  long-channel-stall, and the test-only corpora below),
  `SLACRAWL_STUB_ACCOUNT=second`, `SLACRAWL_STUB_NOW`, and
  `SLACRAWL_STUB_REFUSE=<ids>` / `SLACRAWL_STUB_REFUSE_THREADS=<ids>` /
  `SLACRAWL_STUB_REFUSE_AFTER_PAGE=<ids>` /
  `SLACRAWL_STUB_REFUSE_WALK_THREADS=<ids>` / `SLACRAWL_STUB_REFUSE_CODE`
  (Slack refuses those conversations, only their threads in `replies`, a
  conversation after its first history page, or its threads inside `sync`'s
  walk as fork 0.2.4 does: `conversation_error`, `thread_error`). Sending
  (`src/connectors/slack/fixture-send.mjs`; every post adds one to `posts` in
  the store's `.fixture-state.json`, the dispatch counter tests assert):
  `SLACRAWL_STUB_SEND_STOP=before-dispatch` exits after claiming the ledger row
  and before posting (Brief cannot tell, so it reports Delivery uncertain),
  `after-acceptance` posts and exits with the reply lost (the ledger keeps the
  native message, so a check confirms it only when its ts, stamped from
  `SLACRAWL_STUB_NOW`, lies within -60 s/+300 s of Brief's dispatch time), and
  `after-receipt` posts, records the receipt and exits before reporting it (a
  local check or Keep mirrors it); `SLACRAWL_STUB_SEND_RESULT=accepted`
  (default), `rejected` (Not sent, `rate-paused`, retry-after the stub clock
  plus 2 s) or `uncertain` (an ambiguous `server-unknown` error after posting).
  Both apply to every send of the process; `e2e/slack-send-crash.spec.ts`
  uses them. Reactions (`runSlackReactionFixture`; Slack's side lives in the
  fixture-only `fixture_reactions` table, apart from the mirror row):
  `SLACRAWL_STUB_REACT=<slack code>` refuses with that code (`ratelimited` adds
  `retry_after: 30`), `=lost` reaches Slack and exits with no `done`, `=stale`
  confirms without the mirror write, and `SLACRAWL_STUB_REACTION_STATUS=unavailable`
  makes the read fail. `.fixture-state.json` counts `reacts` (writes that
  reached Slack) and `reactionReads`. `npm run dev`
  forwards `SLACRAWL_STUB_SCENARIO`, `_ACCOUNT`, `_NOW`, `_REFUSE`,
  `_REFUSE_THREADS`, `_REFUSE_CODE`, `_SEND_STOP` and `_SEND_RESULT` (`FORWARD`
  in `scripts/dev-launch.cjs`); the other knobs reach only tests that spawn the
  helper themselves. The fixture's Anna is
  the iMessage fixture's Anna (+14155551234) and the Gmail fixture's
  anna@example.com; `e2e/slack.spec.ts`.
- **Test-only corpora** (each adds to the default corpus; dev builds only, the
  default corpus is unchanged without them):
  - `chat-threads`: 125 paged #design discussions by Anna with Dev's replies
    (the first has 122 replies, the others 3; each first reply carries
    @channel, @here or @everyone in turn), plus 10 unrelated subscribed
    discussions with no mention; `e2e/chat-threads.spec.ts`.
  - `catalog-naming`: 55 group DMs (`GCATALOG1…55`, the first starred), a
    direct message with a profile-only partner and group DMs with partial,
    missing, unknown and custom names; `e2e/slack-catalog-naming.spec.ts`.
  - `recent-rail`: 20 named DMs and 60 catalog channels for sidebar
    acceptance; from the second walk on, a new message promotes an older DM;
    `e2e/left-nav-recent.spec.ts`.
  - `inbox-conversations`: #design originals with 2, 2 and 3 replies, a
    120-reply original and 55 DMs from Anna (more than 50 Inbox groups);
    `e2e/inbox-conversations.spec.ts`.
  - `ws03-threads` (WS-03 Threads membership, `FIXTURE_WS03` in
    `fixture-core.mjs`): #design-ws03 (`C5WS03`) holds R1, the user's own
    original nobody answered; R2, the user's original Anna answered without a
    mention; R3, Dev's discussion with two replies from Priya and no mention
    (the Follow target); and R4, Anna's original mentioning the user with
    Dev's reply (the Unfollow target, the channel's newest original). From the
    second walk on (the corpus's `syncs` counter, as
    `FIXTURE_ARRIVED_DURING_WALK` uses it) Anna replies in R4 mentioning the
    user, so Unfollow can be checked against new relevance. With
    `SLACRAWL_STUB_ACCOUNT=second` the channel and timestamps are the same,
    authored by and mentioning that workspace's own user (`U0ME2`).
- **Two fixture workspaces in one profile** only work where the environment
  can change between helper runs (the module harness, as
  `src/main/sources/slack/module.test.ts` does): the stub picks its workspace
  from `SLACRAWL_STUB_ACCOUNT` per process, so one Brief launch answers every
  account's checks as the same workspace. A UAT row needing two Slack accounts
  checking side by side in one launch stays blocked on that.
