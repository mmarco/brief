# iMessage — detail AGENTS.md points to

See also: [Option C Chat design](../designs/chat-option-c.md), iMessage validation.

### iMessage

- `ImessageSourceConnector` and `src/main/imessageSourceDriver.ts`, migration
  015's `imessage_*` tables, through the [imsg](https://imsg.sh) helper over
  JSON-RPC 2.0 stdio (`src/connectors/imessage/imsg-client.ts`, capability
  `read` only for acquisition; writes are rejected at runtime and in the types).
- An account is the Messages store Brief reads (`messages-store:<canonical chat.db>`;
  the fixture is `fixture:imsg-stub`), never an Apple ID or handle; a message is
  its GUID. The path never reads the Address Book: handles are stored raw plus
  normalized through `src/shared/node/phone.ts`. Every message stores sender and
  recipient roles, with the user as the one `self` party; recipients are the
  chat's members at import, since Messages keeps no per-message list.
- **imsg v0.22.0 facts:** history is newest first, `start` inclusive, `end`
  exclusive; tapbacks ride in `reactions`; an outgoing row's `sender` is never a
  reliable party; Brief stores read observations separately. The client passes
  `rpc --db <probed chat.db>`, gives each request a 60 s deadline
  (`IMSG_REQUEST_TIMEOUT_MS`) and never respawns mid-operation. Paging is
  exhaustive `[lo, hi)`; a full page that cannot move its top fails
  `imessage-page-stalled`. Catch-up reads only the chats active since their
  tip: a chat whose last message time is newer than its newest stored message
  or reaction (a tapback moves that time but is stored inside its target
  message) is re-read from 7 days before its newest stored message
  (`IMESSAGE_CATCHUP_OVERLAP_MS`); a
  chat with nothing stored reads the backfill window, and one with no known
  last message is read. The content walk skips a quiet chat, so a late or changed older
  message in it arrives with the 15-minute full-window reconciliation
  (`IMESSAGE_RECONCILE_STREAM`), not within a check
  (stop-unchanged-source-rewrites D2). Messages leave Brief only by the user's
  deletion.
- **Read status.** Brief reads the incoming `is_read` flag from history. On catch-up it also calls
  `messages.after` for up to four ranges of 125 row IDs. The first range checks recent incoming messages.
  The remaining ranges resume the earlier scan. Only the last 30 local dates qualify for read status.
  Only a matching GUID in the same store can change the observation. A missing flag leaves the last known
  status in place. If no flag is available, Brief uses the account's original unread start.
  A choice in Brief takes precedence. Brief sends no read receipt. See [Inbox](../inbox.md#unread-state).
- **Shared development bundle.** If the embedded helper lacks `messages.after`, content sync continues
  and retains the previous observations. To test the current pin without replacing the bundle, use
  `BRIEF_IMSG_BINARY="$PWD/resources/imsg/imsg" npm run dev`. See [Worktrees](../WORKTREES.md).
- **`chats.list` returns 20 chats unless you pass a `limit`.** For months the
  import covered only the 20 most recent conversations with no error anywhere.
  The walk passes `CHATS_LIST_LIMIT` (100,000; `source-connector.ts`), which
  `src/main/imessageSourceDriver.test.ts` pins; only the liveness probe in
  `initialize()` asks for `limit: 1`. The shared fake (`fixture-core.mjs`)
  defaults to 20 like imsg, so a walk that drops the limit loses chats in tests
  too. Assume every imsg list method is capped by default.
- **Never frame a helper's JSON stdout with `node:readline`.** readline treats
  U+2028 and U+2029 as line terminators, JSON leaves them unescaped, and one
  message containing either hung Connect. `ImsgClient` splits on `'\n'` only via
  `onLines` (StringDecoder across chunks); any line-delimited helper protocol
  needs the same splitter. The LLM provider adapters follow the same rule.
- **The RPC schema is pinned to v0.22.0** (`imsg.lock.json`; types in
  `source-connector.ts`, the stub in `seeds/imsg-fixture/`). Bumping the lock
  requires re-verifying the schema; `e2e/increment-9.spec.ts` reporting
  `SCHEMA_DRIFT_BUT_TCC_OK` instead of `INHERITANCE_VERIFIED` means schema sync
  is required.
- Connect returns after the message walk. Brief copies local message attachments with a known size below the size limit in **Settings → Automatic downloads** (25 MB by default) automatically. Choose Download for larger files or files with an unknown size. The worker copies one file at a time
  as a separate worker request (`step: 'files'`), reading originals only inside
  `~/Library/Messages/Attachments` (no symlinks, `O_NOFOLLOW`, stat before and
  after; `src/main/storage/imessageFileStore.ts`). Absent originals are `unavailable`.
- **Fixture:** `BRIEF_IMESSAGE_FIXTURE=1` runs `seeds/imsg-fixture/imsg-stub.sh`
  in the real backfill worker. The stub runs `imsg-stub.mjs` under node, or the
  repo's Electron as node when a LaunchServices launch has no node on PATH; it
  and the in-process fake (`src/connectors/imessage/test-fixtures.ts`) answer
  from ONE corpus, `src/connectors/imessage/fixture-core.mjs`. Knobs:
  `IMSG_STUB_SCENARIO` (default, stall, malformed, wrong-chat, exit, slow,
  shared-landline, later-arrival, and the send outcomes),
  `IMSG_STUB_ATTACHMENTS_ROOT`, `IMSG_STUB_NOW` (the corpus anchor, default today
  00:00 UTC), `IMSG_STUB_LOG`. `later-arrival` (complete-uat-ws02 D9) adds one
  incoming chat-1 message from Anna, `FX-LATE-0001`, at the anchor, absent from
  the default corpus: relaunch with it to bring a message that arrives after
  Mark all read started. `npm run dev` forwards `IMSG_STUB_SCENARIO`,
  `IMSG_STUB_NOW`, `IMSG_STUB_SEND_SEQUENCE` and `IMSG_STUB_SEND_STATE`
  (`FORWARD` in `scripts/dev-launch.cjs`).
- **Send controls** (complete-uat-ws08-compose-sending D8, dev and test only):
  - The send scenarios apply to every part: `send-before-dispatch-fail`
    (refused, nothing sent), `send-automation-denied` (refused before anything
    is sent, Messages denying Brief's Automation: the exact reply imsg v0.8.1
    gives, recorded under "Automation denial" below and shaped only by
    `AUTOMATION_DENIED` in `fixture-core.mjs`; Brief settles it Not sent),
    `send-post-native-exit` (sent, then the helper dies), `send-post-native-hold`
    (sent, then the helper never answers), `send-malformed-reply` (sent, then an
    unparseable reply) and `send-missing-guid` (accepted with no native ID; a
    file part always is).
  - `IMSG_STUB_SEND_STATE`: the private file the stub keeps its synthetic sends
    in across helper restarts; e2e specs count its `sends`.
  - `IMSG_STUB_SEND_SEQUENCE`: a comma list giving each send call its own
    outcome, in order, the last one repeating, e.g. `accept,post-native-exit`
    (the first part accepted, every later one sent then lost). Names are
    `accept` and the send scenarios above, with the `send-` prefix optional; an
    unknown name stops the stub. It overrides a send scenario. Its position is
    a call count kept in `IMSG_STUB_SEND_STATE`, so it survives a helper per
    part and a relaunch; without that file it restarts with each helper. Brief
    spawns one helper per part, so always set both, under `npm run dev` too,
    with the state file inside the owned profile's folder, e.g.
    `IMSG_STUB_SEND_SEQUENCE=accept,post-native-exit
    IMSG_STUB_SEND_STATE=<profile>/native-history.json`.
  - Messages handoffs: while `BRIEF_IMESSAGE_FIXTURE=1`, Reply in Messages, a
    new group and Open Messages on a batch never open Messages. Main uses
    `messagesLauncher` from the dev fixtures (`src/main/devFixtures.ts`, through
    `devFixturePort`), which appends one `{"kind":"reply"|"group"|"batch","at":<ms>}`
    line per handoff to `<userData>/fixture-messages-handoffs.jsonl`, never a
    recipient, draft or record.
  - `e2e/imessage-sending-recovery.spec.ts` drives them: a mixed batch's Send
    remaining (M02-a) and the two handoffs.
- **imsg path resolution** (`resolveImsgBinaryPath`, `src/main/sources/imessage/module.ts`):
  `BRIEF_IMSG_BINARY` → `BRIEF_IMESSAGE_FIXTURE=1` (the stub) → packaged
  (`<resourcesPath>/imsg/imsg`) → dev (`<repoRoot>/resources/imsg/imsg`). PATH
  lookup is intentionally unsupported: a Homebrew imsg has another TCC identity.

### Explicit sending

The composer uses the same pinned v0.22.0 binary through a separate send-only
adapter. Every part forces `transport: applescript`; no private bridge, SIP
change or Accessibility scripting is used. Production sends require the canonical
live `~/Library/Messages/chat.db`, matching account generation and store identity.
A custom/copied store remains readable but cannot authorize a send. Development
fixture sends can reach only the fixture stub.

An explicit Send freezes the saved draft revision, normalized destination,
service, text and verified private files. Existing direct/group conversations
keep their acquired GUID and service; a new direct phone/email is approved with
an explicit iMessage or SMS/MMS service (email is iMessage only). There is no
automatic service fallback or sending-number selection. Text is one native
message, followed by one message per file, at most 20 files of 100 MiB each.

Migration 077 stores private batches, parts, one-use dispatch authorizations and
file leases. These survive draft discard and never enter Content, Search, MCP or
Ask. Only ordinary acquired native messages become source evidence. `accepted`
means the helper accepted a part; `observed` means an exact native identity is
present in acquired history. Neither claims delivery to the recipient. Missing
or malformed responses remain uncertain. After Messages accepts the parts of a
send, Brief runs the exact native identity check of Check by itself at about 1,
3, 8, 20 and 60 seconds (`SEND_CONFIRMATION_DELAYS_MS`). The schedule stops when
every part with a native identity is observed, when the account is disabled or
disconnected, and at quit; it does not use the launch recovery limit. A part
without a native identity stays accepted. Check is read-only; retry, remaining
parts and duplicate-risk repeat require explicit actions. A repeat of uncertain
work carries `duplicateRiskApproved: true`, which the renderer sets only from the
duplicate-risk confirmation; the IPC schema requires it and main refuses its
absence itself (`imessage-send-risk-unapproved`) before any read or write
(complete-uat-ws08-compose-sending D7). Relaunch, permission changes and
reconnect never send again. The draft page, send status and retained status name
the held conversation as the composer header does (`chatDestinationLabel`),
not its GUID (shown only where nothing else identifies the conversation); the preview says "Service unknown" when the service is unknown.

Actual Send may trigger macOS Messages Automation permission, separately from
read access/FDA. No dummy send probes permission. Keep/Delete and quit wait for
owned helper descendants; Delete removes account-owned private state after the
barrier and never removes native Messages data. Private attempt files remain
verified and leased independently of the draft.

#### Automation denial

When macOS refuses the helper's Apple event to Messages
(`errAEEventNotPermitted`, -1743), Messages never ran the request, so the part
is **Not sent** (`failed-before-dispatch`, code `imessage-automation-denied`),
not Delivery uncertain (complete-uat-ws08-compose-sending D6). Later parts stay
unsent; granting access afterwards sends nothing until the user chooses Send
remaining, which picks up the denied part again. The send status says "Messages
didn't allow Brief to send." and, while the batch is actionable, tells the user to
allow the running app (named from its bundle path, e.g. Brief-Dev; "Brief" when
the path names no app) under System Settings › Privacy & Security › Automation ›
Messages, with **Open System Settings** (an allowlisted
`x-apple.systempreferences:` link; a failed open is reported). A denied part
offers no duplicate-risk action.

How the original imsg v0.8.1 reported it (read from its public source at the
`v0.8.1` tag, `Sources/IMsgCore/MessageSender.swift`, `Errors.swift` and
`Sources/imsg/RPCServer.swift`; no denial was triggered to find out):

1. `MessageSender.runAppleScript` runs the send script in process through
   `NSAppleScript`. Its first Apple event to Messages (`chat id …` or `first
   service whose …`) comes before any `send`. When the error number is -1743,
   or the message contains "not authorized"/"not authorised", or has no
   message, imsg does not report it: it reruns the same script through
   `/usr/bin/osascript -l AppleScript -` (`shouldFallbackToOsascript`, the
   changelog's "fall back to osascript when AppleEvents permission is
   missing"). An in-process -1743 therefore never reaches Brief.
2. A refused osascript run exits non-zero; imsg throws
   `IMsgError.appleScriptFailure(<osascript stderr, trimmed>)`, described as
   `AppleScript failed: <stderr>`.
3. The RPC server maps that error to a JSON-RPC internal error with the
   description in `data`. The one reply line is:

   ```json
   {"jsonrpc":"2.0","id":N,"error":{"code":-32603,"message":"Internal error","data":"AppleScript failed: 18:68: execution error: Not authorized to send Apple events to Messages. (-1743)"}}
   ```

   osascript's stderr form, `<start>:<end>: execution error: <message>
   (<number>)`, was confirmed locally with a script that only raises
   `error … number -1743` and sends no Apple event. The `<start>:<end>` range
   depends on the script and the message text on the system language; the
   final number does not.

Why a -1743 from the osascript retry proves the part was never sent: the
in-process run reached its fallback because its first Apple event to Messages
was refused (or failed without a message), and that event comes before the
script's one `send`, so the in-process run sent nothing. The retry then runs the
same script, whose first event to Messages is again before its `send`; a -1743
there means that event was refused too, so the retry sent nothing either. The
argument rests on an **assumption**: imsg's in-process `NSAppleScript` run and
its `/usr/bin/osascript` child share one macOS TCC Automation decision for
Brief's app (TCC attributes both to the same responsible process, the Brief or
Brief-Dev bundle that launched imsg), so the retry cannot be allowed where the
first run was refused, or the reverse, within one send. If they could differ,
an in-process run refused after its `send` would be indistinguishable, and the
part would have to stay Delivery uncertain.

**Re-check on every imsg upgrade** (change `version` and `sha256` in
`imsg.lock.json` only together with this read), at the new tag's
`MessageSender.swift`, `Errors.swift` and `RPCServer.swift`:

- the send script still targets only Messages, and its first Apple event to
  Messages still comes before its one `send`, with no other `send` in the
  script;
- the osascript fallback still reruns the same script, still only on -1743,
  "not authorized"/"not authorised" or a missing message, and still from the
  imsg process (no launcher, XPC service or helper app that could carry another
  TCC identity);
- a refused osascript run still surfaces as `AppleScript failed: <stderr>` in a
  `-32603` reply's `data`, ending with `(-1743)`.

If any of these changed, treat the denial classifier as unproven and keep a
denied part Delivery uncertain until it is re-read and the tests in
`send-client.test.ts` are updated.

`ImsgClient` keeps a JSON-RPC error's `code` and `data` on `ImsgRpcError`
(`rpcCode`, and a non-enumerable `rpcData` that no message, log or inspection
shows). `classifySendFailure` in `src/connectors/imessage/send-client.ts` calls a
failure `automation-denied` only for code -32603 with single-line `data` of at
most 1024 characters matching `AppleScript failed: [<range>: ]execution error:
<anything> (-1743)` at its end. Everything else after handoff (another error
number, denial wording without -1743, a timeout, a helper exit, a malformed
reply) stays uncertain. Limits: this is source evidence, not a captured real
denial; a future imsg that reports the refusal differently stays uncertain
until it is re-read on upgrade; real denial evidence needs the user to change
Automation access themselves. Evidence is fixture, unit and e2e only (computer
UAT not run): see acceptance.

**Reply in Messages** and **Create group in Messages** validate held IDs then
launch the fixed Messages bundle. The public dictionary has no exact-message
selection command, so Brief instructs the user to choose the conversation and
message there. No unsent text/files are transferred. Legacy threaded drafts stay
editable and require explicit **Send to conversation instead** conversion before
ordinary sending. See acceptance and limits.

### Set-aside messages and chats

Make-source-imports-resilient 15.3 and 15.4 (`src/connectors/imessage/source-connector.ts`, `source-mapper.ts`):

- iMessage sets aside 1 `message` or 1 `chat`. The container kind is `chat`.
- The connector reads each row of a history page on its own. A row of another form is a set-aside message, and the other rows of its page are stored. The next page starts at the oldest readable row, so the cursor never passes a row that was not read. A page whose rows come in another order sets its chat aside.
- A chat that the helper does not answer for on 2 tries, while the helper still answers a chat list, is a set-aside chat (`imessage-chat-unavailable`). The walk goes on. 5 silent chats in a row end the run as `imessage-unavailable`, and none of them is set aside.
- A bad entry in the chat list sets that chat aside. A chat list of another form is a failure of the source.
- Retry units: a due message is read again from the readable row before it. A due chat is read again over its whole window.
- The Messages row and the chat notice read a current failure from the sync status with the catalog's words. Only a lost permission stays a state of the row.

## Import recovery

A malformed chat list pauses the Messages reader for that store. A malformed history response for one known chat uses the chat retry and set-aside rules. A valid chat list, including an empty list, can clear the list warning.
