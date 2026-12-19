# Browser-session sources

This is the canonical reference for the browser-session path of Brief's sources. The OpenSpec change is `add-browser-session-sources`. Its design holds decisions D1 to D18 and their reasons. Its spec deltas hold the requirements. The WA-JS design supersedes the rendered-page WhatsApp read and dispatch details. This page describes the path as it is built, links each decision, and states the limits that the real-account checks found.

## Status

Browser-session status on 2026-12-08, with the 2026-12-15 WhatsApp replacement noted below:

- The browser path is built for 11 sources: Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar and Apple Notes. iMessage and Obsidian do not move.
- The browser path is the only path of the 11 sources. Group 17 of the change removed the earlier paths: Google OAuth and the `gog` helper, MSAL and Microsoft Graph, `slacrawl`, `wacli`, the local Apple readers and their permission prompts, the development switch `BRIEF_BROWSER_SESSION` and the retired account states.
- D9 uses `107_browser_session` and `108_browser_session_cleanup`. See [Migration history](../migrations.md) for upgrades from earlier builds.
- The owner released group 17 without the 14-day session soak of task 16.1 (2026-12-07). The soak has not run.
- The real-account proofs are in `docs/validation/browser-session-sources.md`. Some proofs are still open. Until a proof passes, the source keeps its conservative rule: absence deletes nothing.
- The 2026-12-15 WA-JS change replaces the WhatsApp rendered-page reader and composer automation in the existing Chrome session. Its real-page acceptance is tracked separately from the earlier proofs.

## Decisions

| Decision | Summary |
| --- | --- |
| D1 | Main starts and stops 1 Chrome. Each process that owns a write attaches for that write. A page lease for each account gives 1 request at a time, and the sources of 1 account take turns on its page. |
| D2 | 1 Brief-owned Chrome profile holds every account. At most 1 WhatsApp number and 1 Apple Account. |
| D3 | Chrome is visible only for a sign-in, with no DevTools endpoint. Brief reads who signed in after the window closes. |
| D4 | Restore-on-startup keeps session cookies. Brief closes every restored page. |
| D5, D5a | Most reads reuse the web app's own calls in the context that sent them; WhatsApp uses WA-JS. The context is the page, or a dedicated worker that the page started (2026-12-14, see [Observe then reuse](#observe-then-reuse)). Teams history reads in the page after a cold load and the self-chat step (2026-12-15). The source-sync guarantees win: deletion only from verified evidence. |
| D6 | A write checks the exact provider target before dispatch and is confirmed from provider state. WhatsApp dispatches through WA-JS. An uncertain write never retries. |
| D7 | "Sign-in needed" and "Brief needs an update" are 2 states. Check again reads the page again. |
| D8 | 1 page for each account, a fixed delay, backoff on throttling, Chrome background services off. |
| D9 | 2 migrations. Accounts connected before the change sign in again. Earlier local Apple data is removed after a notice. |
| D10 | Fixture pages and fakes for every build test. Real-account checks are opt-in and report counts only. |
| D11 | Disconnect removes the provider's site data when no other account of that provider stays connected. |
| D12 | 1 Apple Account sign-in connects the 4 Apple sources. |
| D13 | 1 Google sign-in connects Gmail, Calendar, Contacts and Drive. The Drive disclosure shows before the sign-in. |
| D14 | Each driver has a narrow seam to its browser client. |
| D15 | Drive calls outside acquisition and the attachment downloads of compose also run in the page. |
| D16 | Code placement and the `playwright-core` import guard. |
| D17 | Repair sign-ins: 1 visible session with 1 tab for each account that needs sign-in. |
| D18 | Brief does not create WhatsApp groups on the browser path. |

## How the path works

### Runtime

- Brief uses the installed Google Chrome (`findChrome`, `src/main/browser-session/chromeDiscovery.ts`). Brief has no bundled browser. If Chrome is not installed, Connect opens no window, and the connect block states the outcome `browser-missing`, for example "Not connected. Google Chrome is necessary to connect Google."
- 1 Brief-owned profile is at `<userData>/browser-profile/`, with mode 0700 (`src/main/browser-session/profile.ts`). Brief never reads the user's own Chrome profile, cookie store or keychain.
- Main starts Chrome hidden (`--headless=new`) with a DevTools endpoint on `127.0.0.1` and a random port (`runtime.ts`, `chromeArgs.ts`). Chrome also gets `--remote-debugging-pipe`: main keeps its ends of the pipe open, and Chrome quits when Brief's process ends. Update, sync, metrics and component downloads are off.
- Main passes the endpoint to the backfill worker in the run spec (`BrowserSessionSpec`). The endpoint never reaches the renderer.
- Main creates a hidden page per enabled group of account operations and a separate page for each identity check. Close the check page when the check finishes or stops. Actions share one page within a service. For example, Outlook uses one page for drafts, sends and stars. Teams uses a different page for sends, edits and deletes. History, mail sync and downloads use distinct pages. Slack suggestions share discovery, and emoji files share downloads. The browser worker requests the feature by name. Main validates the provider and grants the target only for that operation. Keep sync and action pages open between grants. Replace a file page after ten file grants or after a cancelled grant releases the page. Gmail and Outlook can reuse the same verified page for consecutive downloads. Check the account again before each reuse. Each job keeps its own request controls. Source disablement, disconnect and account replacement retire the affected targets.
- Main gives paced requests for one identity a turn at a time across processes. A provider delay applies across all of its affected tabs. Work on the same feature retains its fair slice. A waiting WhatsApp write asks the acquisition owner to yield at its next safe boundary. The store and explicit action owners still protect writes. A lost target cannot replay a send.
- Exclusive sign-in and repair wait for protected operations and stop hidden Chrome. The broker restores eligible tabs after the window closes. Teams cold loads wait for active Teams actions. They leave Outlook tabs alone. Chrome can stop when no eligible tab or operation remains. At start, Brief stops an orphan Chrome that an earlier run left on the Brief profile (`orphan.ts`). Brief stops a process only when it runs now, its command line names this profile exactly, and it has a debugging switch, so a reused process id and the visible sign-in window are never stopped.

### Sign-in, Repair sign-ins and limits

When an import opens a provider page, Brief allows up to 75 seconds for startup. Navigation can use up to 45 seconds of that time. The initial provider signal uses the remaining time. A shorter caller limit still applies. This window covers the shared browser reader, Gmail, Teams, iCloud and a new WhatsApp page. It does not extend service requests, repeat a send or replace the separate connection checks.

At browser readiness, main gives verification the first turn for up to 10 seconds. Startup and manual checks share 6 slots. Give each provider a turn before another account uses a free slot. Only independent Slack workspace pages can overlap within a provider. Teams shares the Microsoft identity check but keeps its own membership evidence. Local grants use no browser slots. The ordinary idle timer dispatches 1 check at a time.

**Check all connections** and **Check now** join active checks. They preserve import checkpoints and provider cooldowns. Show the last sync and any service delay separately. A check blocked by an exclusive hold retries after 15 seconds. Transient sync retries start near 30 seconds and double to 30 minutes, subject to longer provider delays.

Brief verifies each enabled browser identity at startup and after 30 minutes without an authenticated read. Services on the same identity share a check. Background verification uses a separate tab from imports and writes. It yields to manual sign-in. On wake or network restoration, Brief checks unresolved and stale identities. A timeout or a page showing a different account leaves the identity unresolved. Brief retries after about 1 minute, then 5 minutes, then at 15-minute intervals. Only an exact identity match can clear an older sync sign-in warning. Verification leaves import checkpoints and pending writes alone.

- Connect and Reconnect open Chrome visibly on the provider's sign-in page (`signIn.ts`, `visibility.ts`). The visible Chrome has no DevTools endpoint, because Google refuses a sign-in in a Chrome that has one.
- Brief types nothing and reads no sign-in field. The user signs in and closes the window. Then Brief starts Chrome hidden and reads the signed-in identities of the provider (`signedInIdentities.ts`, `identity.ts`).
- Connect, Reconnect and Repair use a record of the signed-in identities from before the window. If Brief has no Chrome profile, it uses an empty list. If the profile exists and the provider has no usable record, Brief reads that provider's pages before the window opens. See Open the sign-in window at once.
- Brief marks the record unusable when the window opens. A complete hidden read after the window closes, or during Choose, updates the record. Cancel leaves the record unusable. Site-data removal empties the provider's record, and profile deletion removes all records.
- While the window is visible, the hidden work of every account waits. Pending writes wait and do not fail. 1 visible session runs at a time. Cancel, a timeout of 30 minutes and quit end the visible Chrome.
- A wrong identity is refused. After the window of a Connect closes, Brief decides by what the hidden read finds, not by the window closing (owner decision of 2026-12-08, design D3). A new identity binds first. If no identity is new and exactly 1 signed-in session of the provider is not a connected account, the Connect binds it at once. If 2 or more are not connected accounts, Settings lists them for every provider, and the user's click binds the chosen one with no window (`signedInChoices.ts`). Nothing binds without a Connect.
- Repair sign-ins (`repair.ts`, `repairIpc.ts`) opens 1 visible session with 1 tab for each account in "Sign-in needed" or "Sign in again". The Inbox Sources popover shows this action and the account count. Settings keeps the individual sign-in buttons. Brief never opens the window unasked.
- The connect block (`ConnectBlock.tsx`, from `clarify-source-connection-settings`) replaces the earlier sign-in notice (`BrowserSignInNotice`, removed). Settings, Setup and Repair sign-ins use it. The block shows the steps of a sign-in and states its result. See [Connect block and sign-in progress](#connect-block-and-sign-in-progress).
- The sign-in facts, the read and presence effect for Slack and WhatsApp, and the limits of the source are behind 1 action: "What to know" opens them in a Popover (`browserConnectWhatToKnow`). The Google block shows the Drive disclosure (`BROWSER_DRIVE_DISCLOSURE`) at once, before the sign-in.
- `accountLimit` (`limits.ts`) refuses a second WhatsApp number and a second Apple Account before a window opens.

### Connect block and sign-in progress

Main owns the progress of each sign-in. The renderer only shows it.

- `runBrowserSignIn` (`signIn.ts`) reports the phase `opening` as its first act, before the account-limit read. `BrowserVisibility.open` (`visibility.ts`) reports `open` when the visible Chrome started and `checking` when its process ended. `runBrowserSignIn` reports `done` with the result in a `finally`, also when the sign-in throws.
- The visible session also says how it ended: `closed`, `cancelled` or `timeout`. A Cancel while Chrome opens starts no visible Chrome.
- `src/main/browser-session/signInProgress.ts` keeps the current progress of each provider in memory. Each report replaces the progress of that provider. The result of `done` stays until the next sign-in of that provider starts. A restart of Brief forgets the progress.
- The IPC read `browserSignInProgress` (`src/main/ipc/browserSession.ts`) gives the progress of every provider. The event `onBrowserSignInProgress` fires on each change. The renderer hook `useBrowserSignInProgress` reads the value on mount and on focus, and follows the event.
- A repair session reports 1 progress with the mode `repair` to each provider of the session, and 1 result for each account. All providers of the same repair share an attempt ID.

The connect block shows a title, 1 state line, 1 action and 4 steps: Chrome opens, You sign in, You close the window, Brief checks. WhatsApp says "You scan the code" for the second step, and "linked" where the other providers say "connected". Each step is waiting, current, done or failed.

Brief shows a full-window takeover as soon as the user starts a visible sign-in from Settings, Setup or Inbox. It keeps the original screen mounted and prevents interaction while Chrome opens, while the user signs in and while Brief checks the result. The takeover tells the user how to sign in and when to close Chrome. Choose a signed-in identity without opening the browser to continue on the original screen. See [Settings sign-in states](../../openspec/specs/settings-brand-accounts/spec.md).

Select **Cancel** while Chrome opens or while the Chrome window is open. Brief uses `browserSignInCancel` with the active attempt ID. Main accepts the request until it starts to check the sign-in. The takeover closes when the sign-in ends. The original screen shows the result and restores focus when possible.

| Phase | Heading or state line (Google) | Action |
| --- | --- | --- |
| Before a sign-in | "Not connected. Connects Gmail, Calendar, Contacts and Drive." | Connect |
| `opening` | "Browser is loading…" | Cancel |
| `open` | "Finish signing in" | Cancel |
| `checking` | "Checking your sign-in…" | None |
| `done` | The text of the outcome | Try again, or none |

The takeover text is in `BrowserSignInTakeover.tsx`. The connect block gets its text from `src/shared/web/browserSession.ts`. A sign-in ends with one of the outcomes in `BROWSER_SIGN_IN_OUTCOMES`. `browserSignInOutcomeText` supplies the result for each outcome and provider. `browserSignInFailedStep` identifies the failed step. The block offers Try again for `nobody-signed-in`, `wrong-account`, `busy`, `timeout` and `failed`. `limit` names the connected account. `several-signed-in` shows a list of accounts. `connected` and `cancelled` return the block to its first state.

### Account states

| State | Meaning | Actions |
| --- | --- | --- |
| `connected` | The session works. | Import, Disconnect |
| `sign-in-needed` | The provider ended the session. | Reconnect, Repair sign-ins |
| `sign-in-again` | The account was connected before the browser path (D9). | Reconnect, Repair sign-ins |
| `needs-update` | The shared account check could not recognize the provider identity page (see [Failed items and the stop rule](#failed-items-and-the-stop-rule)). Held records, checkpoints and deletion authority do not change. | Check again, Disconnect |

Brief checks an account in `needs-update` again about 30 s after start, every 6 hours, and when the user selects Check again (`updateCheck.ts`). The check has 2 steps:

1. The identity read of the account's page. A signed-out page moves the account to `sign-in-needed`. Any other result than the account's identity keeps `needs-update`.
2. For a stop recorded by an earlier version, replay each source that recorded the stop. A confirmed source-reader failure moves to that source's sync health. When every cause has resolved or has been reclassified, release the other eligible sources. Independent failures retain their own state. During a legacy Gmail check, Brief can process due items and validate a mailbox page within two committed batches. A valid page releases sibling imports while Gmail continues from its checkpoint.

A changed source response pauses the affected import. Settings provides **Check again** on its source row. Automatic checks use scheduler backoff. The recovery read is read-only and uses the current source binding.

### Failed items and the stop rule

Since `make-source-imports-resilient`, 1 failed item no longer stops an account. A changed source page pauses its reader. The item rule is the same for all 13 sources. iMessage and Obsidian have no browser account, so a page or a list of another form is a failure of the source there, not `needs-update`. The contract is in [the source contract](new-model-source-contract.md#failed-items-and-containers-make-source-imports-resilient).

- A client checks a list answer in 2 steps (`parseItems`, `shape.ts`). It checks the frame of the answer first: the list and its paging fields. A frame of another form is `needs-update`. It then checks each element on its own. A bad element is a failed item, and the other elements are read.
- A client reads items one by one through `readEach` (`src/connectors/shared/itemGuard.ts`). An item that fails with a `SourceItemError` gets 1 more read after the pacer. A second failure sets the item aside, and the page commits with the other items. A container (a calendar, a shared drive, a mail folder, a Slack conversation, a WhatsApp chat) that fails as a whole is set aside, and the walk goes to the next container.
- 1 `ItemFaultTally` counts the items of the whole run:
  - **Changed page:** more than 3 items of 1 kind, and more than a quarter of the items of that kind that the run read, fail with a form fault. The tally throws `BrowserNeedsUpdateError`. The affected import pauses, nothing of that read is stored, and nothing is set aside.
  - **Outage:** 5 item reads in a row fail with a transport fault (no answer, or a 5xx after the retries). The tally ends the run with the source's outage code, for example `gmail-unavailable`. The run backs off as a failure of the source, and none of those 5 items is set aside.
  - Counting for the run, and not for the page, makes the rule hold for small pages and for reads of 1 item at a time.
- WhatsApp: the WA-JS client validates each chat and message independently. An unsupported item is set aside. A bad
  list frame or an incompatible WA-JS capability pauses the source. An unread chat remains eligible without a chat
  activation. Bounded history gaps remain unresolved and retry; absence from a partial page is not deletion evidence.
- A lost sign-in, a request to slow down, a cancellation and any error that is not a `SourceItemError` end the run as before.
- Each run first reads up to 20 due set-aside items again, before new work. The retry unit of each source is in its page under [`docs/sources/`](../sources/README.md).

The rows of the Second review pass below that say "needs-update" for 1 item (an iCloud note with no content field, a Slack conversation with a repeated cursor and a WhatsApp row with no key time) describe the rule of that date. Today such an item is set aside, and the account stops only by the tally.

### Reads and writes

Each source has a browser client in `src/connectors/<source>/browser/` behind the seam of its driver (D14). Shared code is in `src/shared/node/browser-session/`: attach, observe-then-reuse, shape validation, pacing, the write step and the provider origins. WhatsApp uses its pinned local WA-JS entry in the same leased page. Its entry is not a second session or a remote script.

- Most clients load the web app, observe 1 real request of the kind they need, and call it again in the same context with a changed query (`observe.ts`). See [Observe then reuse](#observe-then-reuse). WhatsApp uses WA-JS. Header values, cookies and tokens stay in that context.
- A client validates the shape of each answer before it emits an envelope (`shape.ts`). A list answer is checked in 2 steps (`parseItems`): the frame, then each element. A short, empty or malformed answer never counts as deletion evidence.
- Most writes run through `runWriteStep` (`writeStep.ts`): session check, read-back of the provider's form, 1 dispatch, and confirmation from provider state. WhatsApp keeps the same durable attempt owners and dispatches once through WA-JS.

| Source | Read method | Deletion evidence | Writes |
| --- | --- | --- | --- |
| Gmail | The app's list (`/i/bv`) and detail (`/i/fd`) calls, the raw message for MIME | Date search only. Absence deletes nothing. | Draft create, update, delete and send, reply, star, through Gmail's compose form |
| Google Calendar | Calendar API v3 in the page with the app's computed headers | Cancelled events from `showDeleted`. Absence deletes nothing. | None |
| Google Contacts | The app's own list call (`batchexecute`) | None. The app gives no sync token and no tombstone. | None |
| Google Drive | Drive API v3 in the page; Doc export and file download through CDP `Fetch` | The change list with its removals | None |
| Outlook Mail | `FindConversation`, `GetConversationItems`, `GetItem`, `GetAttachment` | The verify phase reads again each held message that the walk did not find. | Draft save and discard, send, reply, flag |
| Slack | Slack web API methods with the page's token | Absence deletes nothing, as on the earlier path. | Post, thread reply, reaction add and remove |
| WhatsApp | WA-JS 4.8.6 in the authenticated leased page: eligible chats, loaded messages, bounded keyed history, events and media. See [WhatsApp recovery](../sources/whatsapp.md). A gap stays unresolved. | A validated deletion marker only | Text, quote, reaction, file through the existing composer and attempt owners |
| Apple Mail (iCloud) | `mailws2` list and get with "do not mark as read", the raw message for attachments | `* VANISHED` events after the change point | Draft save and discard, send, reply |
| Apple Contacts (iCloud) | `addressbook` read: the cards, and the contact groups of `co/startup` | The change set's deletes only, for cards and for contact groups | None |
| Apple Calendar (iCloud) | The range call in 30-day slices | The existing keep-and-mark pass | None |
| Apple Notes (iCloud) | CloudKit zone sync with body decoding | Zone tombstones and Recently Deleted | None |
| Microsoft Teams | The cache pass reads the client's browser storage. The history pass clears the Teams client stores, loads the page cold, opens the self-chat, observes the page's `GET …/users/ME/properties` and repeats it in the page as a messages read, then through each `_metadata.backwardLink` | None. An access-denied answer reports access loss and deletes nothing. | Through the native Teams interface ([Teams](../sources/teams.md#check-message-actions)) |

#### Observe then reuse

A source observes 1 real request of the web client in the client's own execution context. That context is the client's page, or a dedicated worker that the page started on the provider's origin. The source then sends the request again in that same context. Only the path and the query of the request can change.

The Teams history read uses the page (2026-12-15, `import-full-teams-history` decision 8). A warm Teams page sends no request to the Teams message service, and a cold page sends one only after the self-chat opens. So the Teams history client does these steps in the leased page:

1. Go to `about:blank`, then clear the IndexedDB, the Cache Storage and the service worker of the Teams origin in Brief's browser profile (`clearTeamsClientStores`). Cookies and local storage stay, so the sign-in stays.
2. Arm the page observer with a retention for `GET …/users/ME/properties` before the Teams document loads.
3. Load the Teams member page, check the member identity, then open the self-chat through the people search (`openSelfChat`). Click the "(You)" result only when exactly 1 shows and the page is on the Teams origin.
4. Observe the page-sent properties request. If none comes in time, stop with "no observed request" and send nothing.
5. Repeat it in the page with the messages path of a selected conversation and the history query, then with the path and query of each `backwardLink`. A link must name the same conversation, origin, root and region.

Cost: each history pass makes the Teams client in Brief's browser profile sync again, about a minute on the measured account. The self-chat step clicks in the Teams interface of Brief's profile and can mark the user's own notes-to-self chat as read. No other conversation opens, and Brief's own requests are GET reads only. The worker read below stays for the diagnosis only.

- No header value, cookie or token leaves that context. Brief returns nothing that holds one to Node, and logs and stores nothing that holds one.
- Node gets the address, the method and the header names of an observed request. Node gets the status and the body of an answer. A worker observation also names the worker that sent the request.
- The page functions are `observeRequest` and `callInPage` (`observe.ts`). The worker functions are `observeWorkerRequest` and `callInWorker` (`observeWorker.ts`).

A worker read has these limits:

- The worker has the same origin as the verified page. A request to another origin is refused.
- Only a dedicated worker can do the read. Shared workers and service workers cannot, unless a later decision adds them.
- A read is a GET request. A change of the method, the origin, a header or the body is refused.
- The worker belongs to the verified page whose identity Brief checked. The read stops when that page closes or navigates.
- The observer must be in the worker before the worker sends the request. If Brief cannot put it there, the source stops with a named error and uses its earlier method.
- If the worker that sent the request has ended, Brief observes the request again a limited number of times. Brief never sends a worker's request from the page.

How Brief puts the observer in the worker (`observeWorker.ts`):

1. A page script wraps the page's `Worker` constructor. A same-origin worker URL gets a marker query parameter.
2. A browser-context route answers the marked URL with Brief's own bootstrap script. The bootstrap installs the observer, then loads the original script unchanged (`importScripts` for a classic worker, `import()` for a module worker). Brief does not read or change the provider's script.
3. If the route does not answer, the provider serves its own script for the marked URL. The worker then starts without the observer.
4. Brief also installs the observer in each dedicated worker when Playwright reports it. This is too late for a worker that keeps its own reference to `fetch`.
5. Brief compares the browser's network events with the observers. If the browser sent a matching request and no observer recorded it, the observation stops with `WorkerRequestNotObservableError`.
6. The observer also wraps the `Worker` constructor in each worker that it is in. A worker that a worker starts gets the marker and the bootstrap too.
7. `workerArming` counts why each worker was not armed at start, which context started it, and how many requests of each worker's own resource timeline its observer did not record. It reports counts only.

Why (2026-12-14): the Teams web client sends its history requests from dedicated workers, never from the page. A census on a real work account counted 20 history GET requests in 1 load, all from dedicated workers. The page observer recorded 45 page calls, and none of them was a history request. The page started 7 dedicated workers in the census window, and 2 were alive at the end. Worker scripts load from `https://teams.cloud.microsoft/v2/worker/<hashed>.js`. A later run on the same account (2026-12-14) showed that a warm client sends no history request on load. The observed request can therefore be another GET of the same chat-service root, such as the client's direct-conversation lookup. The repeat still changes only the path and the query. On 2026-12-15 the worker read did not work on the real Teams client: Trusted Types refused the marked worker address, and the workers kept their own reference to `fetch`. A cold load then showed that the page itself sends `GET …/users/ME/properties`, and a cold load without the self-chat step showed that the page sends it only after the self-chat opens. The page read after a cold load is therefore the Teams method, and the worker read is for the diagnosis only. See `import-full-teams-history`.

WhatsApp mutes and stars (owner decision 2026-12-07; earlier rendered-page evidence is historical):

- **Mutes.** WA-JS supplies a chat's validated mute state without a chat activation. The driver stores it in
  `whatsapp_chats` (`publishWhatsappChatPreferences`). A chat whose mute the page does not supply keeps its stored
  state. Brief never stores "not muted" for a mute it could not read.
- **Stars.** WA-JS supplies validated message stars from eligible loaded messages and history pages. The driver
  stores known values in `whatsapp_starred_messages` (`observeWhatsappStars`). A message that no read reached keeps
  its stored star. Stars remain unknown until a read supplies a value. The earlier page held only a few loaded
  messages per chat (historical record); WA-JS history remains bounded.
- Brief writes no WhatsApp star. A star that the user sets in Brief on a WhatsApp message stays in Brief only, as on the helper path.

### Disconnect and the upgrade

- Disconnect stops the account's sources. If no other account of that provider stays connected, Brief removes the provider's cookies and site storage from the profile through a durable journal (`siteData.ts`, `disconnect.ts`). Brief deletes the profile when no account of any provider stays connected.
- Disconnect ends nothing at the provider. Settings links to the provider's own page to remove Brief's session or linked device.
- The upgrade pass (`upgrade.ts`) sets each earlier Google, Microsoft, Slack and WhatsApp account to "Sign in again" and deletes the earlier credential files. Records stay. Sign in again of an earlier WhatsApp number makes a new binding and a new generation (D9 step 4). A Gmail draft that the earlier path saved is found again by its message. The own addresses (aliases) that the earlier Outlook path stored stay.
- For the 4 Apple sources, the Apple upgrade (`appleUpgrade.ts`) shows a notice first, then removes the earlier local Apple records through the existing source-scoped deletion. Brief never changes the Mac apps or anything at Apple.

## Tests and checks

- Fixture mode: each existing `BRIEF_*_FIXTURE` switch also selects the test Chromium and the fixture page server on loopback hosts (`src/main/devFixtures.ts`, `src/main/browser-session/fixtureMode.ts`). Google Calendar, Google Contacts, Google Drive and Apple Calendar have no switch and are tested in Vitest.
- Electron specs: `e2e/browser-session-*.spec.ts` and the browser-session test of `e2e/setup.spec.ts`.
- Real-account check runner: `npx tsx scripts/browser-session-check.ts --profile <dir> --source <kind>`. The runner refuses a profile inside a real Brief data folder and prints counts only. Writes run only with `--write <approved recipients file>`. See the validation record.

## Known limits

These limits come from the checks on real accounts. Each record is linked.

- **WhatsApp media.** WA-JS reads eligible bytes under the existing download and size policy. Missing or expired
  bytes remain unavailable. The earlier rendered-page path could not download documents
  (historical record); WA-JS document coverage needs
  separate proof.
- **WhatsApp history.** Brief reads bounded history without opening chats. A provider gap can remain unresolved and
  retry later; a healthy sign-in does not prove complete history. The earlier rendered-page walk opened 241 chats
  in about 70 minutes (historical record).
- **WhatsApp mutes and stars.** WA-JS values still need real-page coverage checks. An older star that the bounded
  read cannot reach stays unknown or keeps its stored value.
- **WhatsApp groups.** Brief does not create WhatsApp groups (D18). Sends to existing groups work. Mentions and a file with a caption or a quote are not proven on the real page.
- **iCloud Mail attachments.** The attachments of an unread message stay "not downloaded" until a walk finds the message read. (record)
- **iCloud Mail compose.** Compose offers new messages, replies and reply-all. It offers no forward and no in-place edit of an imported draft.
- **iCloud data.** Brief reads iCloud data only. Mail accounts of the Mail app that are not iCloud do not appear. With Advanced Data Protection on, the Apple sources stop.
- **Contacts removals.** Removals are not proven for Google Contacts or iCloud Contacts. Brief deletes no card on absence. An iCloud contact group goes only when the change set names it deleted (`deletes.groupIds`). A group that a complete read does not list stays, as a card does.
- **iCloud contact group members.** The test account has 4 contact groups, and each lists no member. The member list of a real group (`contactIds`) is not proven.
- **Check after a real page change.** Check again runs the read of the source that stopped the account before the account leaves `needs-update` (D7). Limits:
  - The check runs the source's scheduled run. If an explicit import (a first walk of older history) met the changed page and the scheduled run does not read that page, the check passes and the import stops the account again. This repeats at most once for each check.
  - A stop that came from a read outside a source run (a Google Drive file read or an Outlook read in main) records no source. Then the identity read is the whole check, as before.
  - An Apple Mail or Apple Notes run names no account in its spec. Since task 17.13 a failed run of these 2 sources reports each enabled account of the source, so a changed iCloud page moves the Apple Account to `needs-update` and records the stop, as for the other sources.
- **Google Drive.** Drive has no history window. Brief reads the metadata of every file that the account can access. A file whose owner turned off downloads gives `permission-denied`. Sheets export is not proven on a real account.
- **iCloud Notes.** A note with a table or a drawing decodes in part. Its text is stored.
- **Read receipts and presence.** WA-JS acquisition avoids chat activation and read actions. Loading WhatsApp Web can still show the user as online. The earlier rendered-page checks measured no change of the WhatsApp unread count, but did not measure remote receipts or presence. The Slack client can send read receipts and show the user as online.
- **Mail read state.** An import never marks a Gmail, Outlook or iCloud message as read. A Gmail reply or forward in a thread with unread mail is accepted, and Gmail's thread view then marks that thread read (owner decision of 2026-12-08: the reply is the user's own action in that thread). Until then such a write was refused with `thread-unread`. A star that needs the thread view of an unread thread is still refused. In the re-run of 2026-12-07 the Gmail inbox unread count of 1 account went down by 1 over 2.6 hours with no thread view opened. The owner confirmed on 2026-12-08 that this was a read of the owner, and also the WhatsApp count that went down by 1.
- **Forward.** Gmail forward and Outlook forward and reply-all are not proven on the real apps.
- **Several accounts.** 2 Google accounts are proven side by side. A second Microsoft account is not proven.
- **Session lifetime.** The 14-day soak has not run.
- **Windows.** The browser path is not validated on Windows.
- **Teams history.** The cold page read is proven on the isolated test profile (2026-12-15). A production import on the real account has not run. Each history pass clears the Teams client stores in Brief's profile and opens the self-chat. A message that only the history read knows has no mentions, files or reactions.
- **Worker reads.** The worker read is for the Teams diagnosis only. It is proven on fixture pages only (2026-12-14), and it did not work on the real Teams client (2026-12-15): Trusted Types refused the marked worker address, and the workers kept their own reference to `fetch`. A bootstrapped worker runs without the Content-Security-Policy header of the provider's worker script, and its `location` has the marker query parameter. While the worker observer is armed, the route on the browser context makes Playwright intercept each request of that context, and Chrome does not use its HTTP cache for them.

## Second review pass (2026-12-07)

This pass reviewed the areas that the branch review of task 14.1 did not cover: the Slack browser import, the Google Drive and Google Contacts browser clients, the iCloud Notes, Contacts and Calendar connectors, the Settings and Setup code of this change and the check runner. The real app re-run of the same day found 3 more defects; they are in this table too. Each fix has a focused test that failed before the fix. Commits are on `claude/source-ingestion-reliability-ffdd12`.

| Severity | Area | Finding | Disposition |
| --- | --- | --- | --- |
| High | Google Contacts | A page with no recognised label list read as 0 labels: a failed page read, a changed init data form, or 1 label with no member count. The driver then published a complete snapshot of 0 labels, which removed every imported label of the account. | Fixed (00858bef9). A label with no count is read. No list or more than 1 list is needs-update. A failed page read is an error of the run. |
| Medium | Settings (real re-run) | After finding 10 of task 14.1, a Slack workspace, a WhatsApp number or an Apple Account that was signed in before the window could not connect: only Google and Microsoft had the signed-in chooser. For WhatsApp the user had to link the device again. | Fixed (ccef51d68). The chooser offers the sessions of every provider. The user's click binds the session with no window. design.md D3 and the spec delta changed. |
| Medium | WhatsApp (real re-run) | A browser Connect waited for the whole first walk of due chats (about 70 minutes), so the Connect call did not return. | Fixed (d0cfb56a3). Connect returns when the number is bound and its first import runs. History and media start after that import. |
| Medium | iCloud Calendar (real re-run) | The range rule of the second pass (16a5b05df) refused a range answer that names no list. A real empty slice has that form, so the Apple Account went to needs-update at its first empty slice. | Fixed (8a613d4cd). A range answer with no list is an empty slice again. |
| Medium | Shared web app session (real re-run) | Any load of an app page that did not finish (a failed navigation, the app's call not seen in time, no account shown yet) was a changed app. After 34 minutes of import Google account 0 went to needs-update at `gdrive.app`, and its 4 apps stopped. The runner read the same app at once with no fault. | Fixed (a4b9058e5). The session loads the page once more before it gives needs-update. |
| Medium | WhatsApp (owner scope) | The first walk opened every chat of the list, also chats with no message in the window (241 chats, about 70 minutes on the real account). | Fixed (e56a15bed). After 4 opened chats in a row with no message in the window, the walk opens no chat below them: the list is ordered by last activity, with at most 3 pinned chats first. Not run on the real page yet. |
| Low | Settings (owner question) | The app row showed how far back an import reached only after it caught up. | Fixed (d74885f30). The importing line adds "back to <date>" for a source with an import window. Only iCloud Calendar reports a date span for the reach bar of the import entry; the other sources do not. Open: a span from the other walks. |
| Medium | Google Drive | Every 403 of a Drive API read was `permission-denied`. Drive also answers 403 for its per-user rate limit. On a removal change the connector reads `permission-denied` as access lost, so a file that still exists could become "Deleted at source". | Fixed (6d9c3ccb3). A quota reason gives `rate-limited`, as on the REST path. |
| Medium | Slack | The thread-reply sweep read 1 search page of 100 hits and always reported `ok`, so the sweep point moved past replies that it did not read. | Fixed (458d7c8a6). The sweep reads up to 10 pages. If more pages remain, it reports an error and keeps its point. |
| Medium | Slack | The walk mark of a history page moved before the page's threads were read. A rate pause in the replies left the threads of that page unread for good. | Fixed (5f58344cf). A page counts as walked after its thread loop. |
| Medium | Slack | `prepareImport` swallows a refusal (for example `not_in_channel`) and reports the import as done, so `import_since` is cleared and owed pages are not imported. | Fixed (679d62a89). A refused conversation is not imported and keeps `import_since`, waits out the walk's backoff with no Slack request, and becomes unavailable for `channel_not_found` or `is_archived` as in a walk. |
| Medium | Shared in-page calls | An in-page call (`callInPage`, Slack `fetchFile` and `postOnce`, the Drive thumbnail read) has no timeout and does not see the abort signal. A request that never completes keeps the account's page lease until the worker's progress deadline. | Fixed (4712729c3). An in-page call or byte read ends after 60 s or at the run's abort and the page aborts its fetch, so a read gives the source's retryable error and a write gives uncertain after 1 dispatch. |
| Medium | Shared in-page calls (iCloud) | The in-page call of the iCloud session (`icloud.ts`) has the same gap: no time limit and no abort signal. | Fixed (bdfe104a8). Each iCloud call, byte read and asset read ends after 60 s or at the run's abort, and the page aborts its fetch. A read gives the retryable `icloud-unavailable` error. A write gives uncertain after 1 request. |
| Medium | iCloud Notes | A `Note` record with no fields, or with renamed fields, was stored as a note with no title and no body over the held note. | Fixed (51d437860). A note needs a known content field of the expected type, else needs-update. |
| Medium | iCloud Notes | A zone page with no record, the same sync token and `moreComing: true` looped for ever and committed empty pages. | Fixed (3d3e145cb). That page is needs-update. |
| Medium | iCloud Contacts | Renamed card fields read as empty cards, and every run wrote all cards again. | Fixed (f61b55f3b). A read whose cards have no known field is needs-update. |
| Medium | iCloud Calendar | A detail answer with no event of the occurrence stored it with no notes, place or invitees. A range answer of another form reads as an empty slice, and the walk's pass marks the slice's held occurrences. | Detail: fixed (16a5b05df). Range: open, see the row above. The pass only marks occurrences and keeps them, and a later walk that finds them clears the mark. |
| Low | iCloud Notes | A live record with no `recordType` was skipped while the sync token moved past it. | Fixed (b6b782afd). |
| Low | iCloud Notes | A folder that the lookup did not return wrote an empty name over the held folder name. | Fixed (daec37fc8). The held name stays. |
| Low | Slack | No guard against a repeated `next_cursor`. | Fixed (013e4a69f). A repeated cursor is needs-update. |
| Low | Slack | A history answer with `next_cursor` and no `has_more` ended the walk, and the driver marked it complete. | Fixed (1a5653d46). A non-empty cursor continues the walk unless `has_more` is false. |
| Low | Check runner | The Gmail proof did not give the approved recipients to `sendDraft`, so the form was compared with the draft and not with the attempt. | Fixed (7dd8dd561), with the new `reply-quoted` proof. No failing test: the fixture's draft holds the same recipients. |
| Low | iCloud Contacts | The change set is read before the cards, and its token is dropped: a card removed between the 2 calls stays held. Any 400, 410 or 412 of the change set reads as an expired token. | Open. No wrong data: a removal is missed. |
| Low | iCloud | A normal edit during a walk (an event removed between the list and the detail call, a card added during the paged read) moves the Apple Account to needs-update. | Contacts: fixed (2026-12-08). Pages that hold more or fewer cards than the startup listed read `co/startup` again. A new sync token is the retryable `icloud-unavailable` result; the same token stays needs-update. Calendar: open. The real detail answer of a removed event is not recorded. |
| High | iCloud Contacts (owner rule, 2026-12-08) | The iCloud run ignored the contact groups of `co/startup`. The removed local reader imported them, so the user's Apple contact groups were missing. | Fixed (2026-12-08). The client reads `groups` (`groupId`, `name`, `contactIds`) and `deletes.groupIds` through `parseShape`. No group list, a group of another form, or groups of which none has a member list is needs-update. The driver merges the read into the held groups and publishes them whole before the terminal page moves the tokens. A malformed group lowers the coverage and keeps the held facts, as on the local path. Spec: `browser-session-icloud-contact-groups.spec.ts`. |
| Medium | Electron specs (Apple) | After Check again the Apple Account stayed on needs-update for 120 s in 3 of 6 runs of `qa-increment-12.spec.ts`. Cause: `holdAppleCalendarBack` held the Calendar check by its due time only. Check again lifts every needs-update block of the account and makes those sources due at once, so the Calendar check ran again, found no fixture page, and stopped the account again. The 5 s poll saw `connected` only when it fell inside that run. | Fixed in the specs (2026-12-08; `qa-increment-12.spec.ts` then kept the account connected in 4 of 4 checked runs). The helper holds Calendar with a block of its own code, which Check again does not lift. The product behaves as D7 says. Since 2026-12-08 Check again runs the read of the stopping source before the account leaves needs-update; see the known limit "Check after a real page change". |
| Low | Slack | The in-page form change keeps every field of the first observed call of the Slack client. The real first call was not recorded. If it holds `latest` or `cursor`, a walk can stop early. | Open, uncertain. Record the real first call, or send only the token field and Brief's fields. |
| Low | Slack | `fetchFile` reads a file with no byte bound. Held user profiles are not read again during the life of a worker. | Open. |
| Low | Google Drive | A file list answer with no `files` ends the scan as complete. | Open. No deletion follows. The REST path parses the same way. |
| Low | Setup | The connect step of Setup shows no signed-in chooser. A session from before the window gives the `several-signed-in` text there; Settings lists it. | Open, for 2 or more sessions only. Since the owner decision on D3 of 2026-12-08, 1 session from before the window binds at the Connect. At first-run Setup the Brief-owned profile has no session from before. |
| Low | WhatsApp | A WhatsApp Connect that found only a session from before the window shows the general "failed" pairing text. The chooser below it offers the number. | Fixed by the owner decision on D3 of 2026-12-08: the Connect binds the 1 linked number at once. The text shows only for 2 or more linked sessions. |
| Low | Check runner | The refusal of real data folders on Linux did not include the development folder `~/.config/brief`. | Fixed (7e7b1e2c4). macOS and Windows compare folders without case and were safe. |
| Low | Check runner | `--observe` and `--diagnose` print Slack workspace hosts unmasked. | Open. A workspace host can name the organization. |

Checked and found correct: the Drive account binding (`authuser` and the account chip), the Drive download allowlist and redirect hosts, the Drive change tokens, the Google Contacts rpc allowlist and page-token cycle check, the Slack identity check before every call and its method allowlist (no mark-read method), the Notes tombstone and Recently Deleted rules, the Contacts change-set deletes of held keys only, the bounded loops of Contacts, the Apple import and the runner, the runner's write guard (recipients file, the check before each dispatch, 1 account, no write without `--write`) and its output schema (numbers and booleans only). No SQL is outside `src/db` in the reviewed folders.

### Fixtures and real page shapes

| Shape | Seen on a real page | What a difference gives |
| --- | --- | --- |
| WhatsApp empty chat list (`[role="grid"][aria-rowcount="0"]`) | No: no real account without chats was available. | Needs-update only. |
| WhatsApp `data-pre-plain-text` date order (US) | No. The client took the time from the text label when the message key had no time. | Wrong data was possible: in a day-month locale, a day up to 12 swaps with the month. Fixed (21a4efe05): the import takes the time from the key only, and a row with no key time is needs-update. The send port's read-back still uses the label as a fallback; it stores no record. |
| WhatsApp mention list | No: the own chat has no members. | A mention send is not proven. |
| WhatsApp chat mute (`muteExpiration` and `mute.expiration` of the row's chat model, numbers), message star (`msg.star`, a boolean) and the chat model's loaded messages (`msgs`, each with its key and `star`) | Yes, on 2026-12-07 (probe `whatsappProbe.ts`, hidden, read-only): the client read the mute of 295 chats (11 muted always), the star of 14 read messages and the star of 333 loaded messages in 283 chat models. No message was starred and no mute had an end time, so `star: true` and a timed mute are proven on the fixture pages only. | A chat keeps its stored mute, and stars stay unknown. No needs-update. |
| Slack answer fields other than `ok` and `error` | Partly: the imports of the real workspace read the fields. | Needs-update for a required field. `has_more` is now optional. |
| Gmail empty `top` list page | No: the rule is conservative. | Needs-update for any other answer of that form. |
| iCloud Notes field type `ENCRYPTED_BYTES` (rule of 51d437860) | Yes: the real re-run imported 488 notes with the rule and no needs-update. | Needs-update only. |
| iCloud Calendar detail with the occurrence or its series (rule of 16a5b05df) | Yes: the real re-run imported 25 events (each with its detail) with the rule and no needs-update. | Needs-update only. |
| iCloud Calendar empty slice | Yes: no list (8a613d4cd). | Reads as an empty slice. |
| Google Contacts label list | Yes: 5 and 2 labels. The fixture now shows 1 system label. | Needs-update only. |
| iCloud Contacts `groups` of `co/startup` (2026-12-08) | Partly: 4 groups, each with `groupId`, `name`, `etag`, `contactIds` (an array), `whitelisted` and `isGuardianApproved`. Every `contactIds` list was empty. No card field names a group. | No list, or a group without `groupId` or `name`, is needs-update. Groups of which none has a member list are needs-update while the book has cards. |
| Drive quota 403 body (`errors[].reason`) | No: from the REST path. | A quota 403 without that reason stays `permission-denied`. |

## Removal review (task 17.13, 2026-12-08)

This review covered the removal range of group 17 (`101ab154f..d27ea37e`) and the integration with main v1.107.0.1 (merge 035893f2). It had 3 parts: repowise `get_change_risk` on 7 sub-ranges of fewer than 300 files, an independent review by a fresh reviewer, and the open items of the group 17 notes. Each fix has a focused test that failed before the fix.

repowise `get_change_risk` reported complexity findings only (for example `connect` of the Google sign-in, `createWhatsappConnection` and `probeWhatsappInPage` of the check runner). They are not defects and stay.

| Severity | Area | Finding | Disposition |
| --- | --- | --- | --- |
| Medium | Account state (Apple) | An Apple Mail or Apple Notes run names no account in its spec, so a failed run never reached `onRunFailure`. A changed iCloud page left the Apple Account `connected` while the source was blocked `unavailable`: the update check never ran, and Check again was not offered. | Fixed (42763f85). A failed run of these 2 sources reports each enabled account of the source. |
| Medium | Upgrade (WhatsApp) | The upgrade gives an earlier number the state `sign-in-again`. Connect counted every number with a browser state as bound to the browser, so Sign in again kept the helper-era epoch, generation and walk coverage, against D9 step 4. | Fixed (a715a2c2). A number in `sign-in-again` rebinds. |
| Medium | Upgrade (Gmail compose) | A draft that the Gmail API path saved is bound by its API draft id. The browser writer parses only its own sync-id form, so every read, save, send and discard of that draft failed as needs-update for good. | Fixed (534bbd42). The writer finds such a draft again by its bound message (`currentDraftId`). A draft whose message changed at Gmail after the upgrade reads as gone; the local text stays. |
| Medium | Upgrade (Outlook) | The removed MSAL path stored the account's aliases as own addresses. The browser sign-in upserted the account with no alias, which deleted them: mail from an alias then read as another person's. | Fixed (f585225b). An upsert adds to the held addresses. The browser page gives no alias list, so an alias added at Microsoft after the upgrade is not learned (TODOS.md). |
| Medium | Writes (leases) | A waiting write waited the 30 s fair slice before the account's import was asked to yield. | Fixed (b82a8e59). A waiter that cannot yield asks the held run at once. A WhatsApp write waited for an older-history turn in its number's lane (`whatsappWork.ts`). Owner decision of 2026-12-08: a waiting write may end a history or media turn early. Fixed (f8c3bb40). While a due write waits for an acquisition turn, the lane asks the number's held lease to yield (`urgeYield`). A history turn asks no next chat, imports what it brought and yields. A media turn ends after its 1 file. The turn that 2 writes in a row gave to page work is not asked. |
| Low | Settings | After a Disconnect of the last account of a provider, main still offered the signed-in chooser's sessions, whose site data was gone. The text for 1 session read "1 Google accounts". | Fixed (73c4bda0). `qa-increment-12.spec.ts` saw the chooser after a new sign-in in fixture mode. Owner decision of 2026-12-08 on D3: "test to see if connected and show the appropriate status, don't just go by the window closing." Fixed: after the window of a Connect closes, 1 unconnected session from before the window binds at once, with no chooser. The chooser shows only for 2 or more. This reverses finding 10 of task 14.1 for 1 session. Open: whether the fixture keeps its Google session through the site-data removal (TODOS.md). |
| Low | WhatsApp mutes | On the real page the probe's mute icon disagreed with the stored mute on 1 of 16 rows. | Decision: the stored value is right. The client takes the mute from the chat model whose id is the row's chat id (`chatModelOf`). The probe takes the last `expiration` field of any of 20 parent components without an id check, and counts any `mute` icon in the row, also one in the message preview. No change. |
| Low | Compose | A second mail Send on the same account shows no Undo until the account's page is free after an unconfirmed send. | Fixed (2026-12-08, owner decision: yes). A Send of a draft that the provider holds starts its Undo at once. The dispatch waits for the page and reads the provider draft again before it sends. A draft with an edit that is not saved to the provider yet waits for that save first (TODOS.md). |
| Low | Gmail compose | A refused Gmail draft save shows "Saving to provider…" until the read-back gives up (more than 20 s). | Stays. The writer cannot see Gmail's refusal on the page; the save ends as "Saved locally · Not saved to Gmail". |
| Low | Inbox | The Favorites pager stayed on page 1 after Next in 1 of 4 runs of `inbox-filters.spec.ts`. | Stays, not reproduced. The pager returns to page 1 when its key changes; the trigger is not found (TODOS.md). |
| Low | Dead code | Nothing produces the Google Calendar phase `access-not-granted`, the OAuth-era stop texts and `revokeUrl` branch of `DisconnectDialog`, or a denied compose or star-sync grant. The renderer still has their branches, `ComposeGrantDialog`, `StarSyncGrantDialog` and their IPC channels. A Gmail 403 still maps to `compose-not-allowed` in `composeErrorCode`, but no compose path calls that function now, so the Allow dialog cannot show. | Fixed (2026-12-08, owner decision: remove the OAuth-era dialogs and the Microsoft and Google revoke links). f9cd0d54: `DisconnectDialog` gets the provider from the source and says only the browser copy with the provider page link; the `microsoftAccountType` and `revokeUrl` props, the `revoke-microsoft-access` link, `microsoftRevoke`, the Google revoke texts and the Google and Microsoft `revokeUrl` values are removed. The `revoke-<id>` row link stays for iMessage and Obsidian (macOS Full Disk Access). 5aed0f7e: the `access-not-granted` phase. 9f9795c3, 80524c69: `ComposeGrantDialog`, the `enableMailSending` channel, `mailWriteGranted`, `compose-not-allowed` and the Gmail 403 branch. Stays: `StarSyncGrantDialog` and `allowStarSync`. An Outlook star whose sync fails with `consent` (no browser session) still opens it (TODOS.md). |
| Low | Docs | This page described the switch and the Chrome runtime of an earlier state. 2 code comments named migration 105. | Fixed in this review. |

Checked and found correct by the reviewer: migrations 105 and 106 keep every column and row, and the renumbered prechecks refuse a profile of the old numbers; the upgrade deletes the credential paths that the removed code wrote and sets the states first; the orphan stop needs 3 checks, so a reused process id and the visible window are never stopped; a write dispatches once, and an uncertain write never retries; a check lease gives no page to other sources or writes; site-data removal keeps the session of a remaining account.

## What group 17 changes

When group 17 makes the browser path the default for a source, update these documents:

- [`docs/CONNECTORS.md`](../CONNECTORS.md): the source table, the tier table and the fixtures section.
- The source's page in [`docs/sources/`](../sources/README.md).
- [`docs/BUILD.md`](../BUILD.md): the helper pins, the Google OAuth client and the permission grants of the removed paths.
- [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md) and [`docs/agent-reference/environment.md`](../agent-reference/environment.md).
- The credential and acquisition rules of [`AGENTS.md`](../../AGENTS.md).
- This page: the status section.

## Microsoft Teams

[Teams](../sources/teams.md) uses the Microsoft account lease. Check the Outlook address, tenant and object ID against a single active Teams work membership. Recheck after navigation. Stop on ambiguity or a guest identity. Keep the Teams checkpoint separate from Outlook. Read the work member’s conversation, profile and reply-chain stores in read-only transactions. Match both tenant and object ID. Never open a shared chat to acquire history. The history pass opens only the user's own self-chat, after the cold clear of the Teams client stores, so that the page sends the request that Brief observes ([Observe then reuse](#observe-then-reuse)). For an explicit write, match the native destination ID before dispatch. See [validation](../validation/teams.md).

## Automatic recovery of message text

Use the existing account lease and import path for each check. Outlook Mail checks full items, Teams reprocesses the available selected cache, and Slack checks exact timestamps. See [Outlook Mail](../sources/outlook-mail.md#automatic-body-recovery), [Teams](../sources/teams.md#automatic-body-recovery) and [Slack](../sources/slack.md#automatic-body-recovery). A repair uses the same local record. It does not authorize a provider write or a wider import window.
