# Slack Workspace Specification

## Purpose

Lets Brief read the Slack workspaces the user chooses and explicitly send text to existing conversations, signed in as the user through their own web session and the pinned helper. It covers sign-in, account identity, credential custody, the helper boundary, access pace, import selection, link loss, Disconnect and user-triggered file cleanup.

## Requirements

### Requirement: Sign-in is explicit and happens as the user

Brief SHALL connect a Slack workspace only when the user chooses "Add Slack workspace", or "Sign in again" on an existing workspace, in Settings. The dialog SHALL then offer its sign-in options. On macOS the first SHALL be "Sign in with your browser", which opens macOS's own sign-in sheet on Slack's desktop sign-in page; the sheet SHALL share the user's browser sign-ins, and the workspace's own sign-in, single sign-on, multi-factor and passkey steps SHALL run there unchanged. When Slack hands the sign-in back at the end, the sheet SHALL close and Brief SHALL redeem that one-time hand-off with Slack in its own sign-in session, without the identity provider. Brief SHALL accept only a Slack sign-in hand-off for a workspace named in it, and redeem it only on a Slack host. The hand-off SHALL stay in Brief's main process: it SHALL NOT reach the renderer, be logged, be stored or be sent anywhere but that Slack host. Brief SHALL receive nothing from the browser but that hand-off, and SHALL register no handler for Slack links with the operating system. The dialog SHALL also offer Brief's own sign-in window on Slack's web sign-in page, in a session that holds nothing from any earlier sign-in and is discarded when the window closes; the workspace's own sign-in steps SHALL run inside that window unchanged. The dialog SHALL also accept a Slack sign-in link pasted by the user (the link Slack's "Sign in on mobile" offers in a browser that is already signed in), and SHALL load only a link on a Slack host. The dialog SHALL also accept, as a supported sign-in, a Slack session token and its `d` session cookie pasted by the user, copied from the user's own browser where they are already signed in to the workspace, for workspaces whose identity provider refuses every embedded browser; it SHALL say where the user finds the two values and that this is their browser's session, which Brief will not sign out. A session from the browser sign-in or a pasted session SHALL be verified and checked exactly as a session from the sign-in window. Off macOS the dialog SHALL NOT offer the browser sign-in and Brief SHALL refuse a request for one; when macOS's sign-in sheet cannot be started, choosing it SHALL fail with that reason. Either way the other options SHALL remain. Before sign-in the dialog SHALL state that Brief signs in as the user with their own session, reads the conversation history the user selects, sends text to an existing conversation only when the user explicitly chooses Send or its recovery actions, adds or removes the user's own emoji reaction on a message only when the user explicitly chooses that reaction, and that the workspace's administrators can see the session. Brief MUST NOT install a Slack app or bot, request an OAuth app token, read another application's cookie or credential store, or attach to another browser through remote debugging. A stored credential, retained records or an earlier sign-in MUST NOT connect or enable a workspace without the user's action. The user SHALL be able to cancel at any time.

#### Scenario: Successful sign-in
- **WHEN** the user chooses Add Slack workspace and completes their workspace's single sign-on in the sign-in window
- **THEN** the window closes, a Slack workspace row named after the workspace appears in Settings, and the conversation picker opens before any history is read

#### Scenario: Browser sign-in through the macOS sheet
- **WHEN** on macOS the user chooses Add Slack workspace, then "Sign in with your browser", and completes their workspace's sign-in, including an identity provider's passkey step-up that refuses Brief's own window
- **THEN** the sheet closes when Slack hands the sign-in back, a Slack workspace row named after the workspace appears in Settings, and the conversation picker opens before any history is read, without the user copying or pasting anything

#### Scenario: Browser sign-in already signed in
- **WHEN** the user chooses "Sign in with your browser" while their browser is already signed in to the workspace
- **THEN** after macOS's own confirmation to use slack.com the sheet completes without asking for the workspace's sign-in again, and the workspace is added as in a full sign-in

#### Scenario: Browser sign-in cancelled
- **WHEN** the user declines macOS's confirmation, or closes or cancels the sheet before Slack hands the sign-in back
- **THEN** the dialog says the sign-in was cancelled, no workspace is created or enabled, nothing is stored, and the other sign-in options stay offered

#### Scenario: Slack refuses the hand-off
- **WHEN** Slack hands back a link that is not a Slack sign-in hand-off, or does not accept the hand-off when Brief redeems it, or the redeemed session yields no token
- **THEN** the dialog shows that the browser sign-in failed with a fixed reason, no workspace is created or enabled, nothing is stored, Brief's sign-in session is discarded, and the other sign-in options stay offered

#### Scenario: Browser sign-in not offered off macOS
- **WHEN** the Slack sign-in dialog opens on Windows
- **THEN** it does not offer "Sign in with your browser", Brief's main process refuses a browser sign-in request, and the sign-in window, pasted link and pasted session remain available

#### Scenario: macOS sheet cannot start
- **WHEN** on macOS the user chooses "Sign in with your browser" and macOS's sign-in sheet cannot be started
- **THEN** the dialog says the browser sign-in is not available on this Mac, nothing is stored, and the sign-in window, pasted link and pasted session remain available

#### Scenario: Wrong account through the browser
- **WHEN** the user chooses Sign in again on one workspace and the browser sign-in completes as another user or workspace
- **THEN** Brief refuses it exactly as a wrong-account window sign-in, with a message naming the expected workspace and user, discards the new session, and keeps the original account unchanged

#### Scenario: Identity provider refuses the embedded window
- **WHEN** the workspace's identity provider will not complete sign-in inside Brief's window
- **THEN** the dialog offers "Sign in with your browser" on macOS and the pasted session everywhere; a pasted "Sign in on mobile" link is loaded in the window and, when the workspace sends it on to its identity provider, continues there as any window sign-in, so it is not promised to avoid a second single sign-on

#### Scenario: Pasted session token
- **WHEN** the workspace's identity provider refuses the sign-in window and the sign-in link, and the user pastes the session token and `d` cookie from their signed-in browser into the dialog's "Sign in with a session token" part
- **THEN** Brief verifies the session with Slack, a Slack workspace row named after the workspace appears, the conversation picker opens before any history is read, and the dialog's fields are cleared

#### Scenario: Link from another host
- **WHEN** the user pastes a link whose host is not Slack's
- **THEN** the dialog refuses it and loads nothing

#### Scenario: Cancelled sign-in
- **WHEN** the user closes the sign-in window before signing in
- **THEN** no workspace is created or enabled, nothing is stored, and the window's session is discarded

#### Scenario: Hand-off kept out of reach
- **WHEN** a browser sign-in completes or fails
- **THEN** the hand-off link, token and cookie appear in no renderer reply or event, log, diagnostic or file other than the secure-storage credential of a completed sign-in

#### Scenario: Sending disclosure
- **WHEN** the user reviews Slack sign-in before connecting
- **THEN** the disclosure distinguishes selected read acquisition from explicit text sending through the user's session, without suggesting automatic messages, a bot or a new OAuth flow

#### Scenario: Disclosure names reactions
- **WHEN** the user opens the sign-in dialog for a new workspace or for "Sign in again"
- **THEN** the dialog states, before any sign-in step, that Brief adds or removes the user's own reaction only when the user chooses it

### Requirement: A Slack account is the signed-in user in one workspace
A Slack source account SHALL be identified by the workspace (team) and the signed-in user that Slack reports for the session, never by the workspace's name or URL. Several workspaces SHALL be able to exist side by side, each with its own credential, helper store, enabled state, generation, import window, conversation selection, pace and Disconnect. Signing in again to a workspace and user Brief already holds SHALL reconnect that account. It MUST NOT create a second account. "Sign in again" completed as a different user or workspace SHALL be refused, leaving the account, its store and its records unchanged. Operations on one workspace MUST NOT disable, pause or fence another.

#### Scenario: Two workspaces
- **WHEN** the user signs in to a company workspace and then a community workspace
- **THEN** Settings lists two Slack workspaces that import independently, and disconnecting one leaves the other importing

#### Scenario: Wrong user on Sign in again
- **WHEN** the user chooses Sign in again on one workspace and signs in as another user
- **THEN** Brief refuses the sign-in with a message naming the expected workspace and user, discards the new session, and keeps the original account unchanged

### Requirement: The session credential is held only through secure storage
Brief SHALL store a workspace's session credential (its token and session cookie) only through the operating system's secure storage, and SHALL keep no other copy on disk: the sign-in window's session SHALL be in memory only and SHALL be discarded after the credential is read. The credential SHALL reach the helper only through the child process's environment, never its arguments, so other processes cannot read it from the process list. The child SHALL receive a minimal environment with no API key or other Brief credential. A pasted token and cookie SHALL cross from the dialog to Brief's main process exactly once, SHALL NOT be echoed back in any reply, event or status, SHALL NOT be logged, and SHALL NOT be stored anywhere but in the secure-storage credential. Logs, diagnostics and errors MUST NOT contain the token, the cookie, message text or file contents; they SHALL carry error codes and counts only.

#### Scenario: Credential at rest
- **WHEN** a workspace is connected and Brief has quit
- **THEN** the token and cookie exist on disk only inside Brief's secure-storage-encrypted credential file, and no browser profile or cookie database holds them

#### Scenario: Credential not in argv
- **WHEN** a check is running and another process lists the helper's arguments
- **THEN** neither the token nor the cookie appears in them

### Requirement: The helper permits only reads, explicit text sends and explicit reactions

Brief SHALL run a Slack helper version pinned by digest and SHALL invoke only these operations: verify the session, read the workspace's conversation catalog, preferences and sections, read unread counts, search the user's own messages and mentions for suggestions, walk the history and thread replies of named conversations, read the user's followed-threads view, read the replies of named threads, search named conversations for thread replies, read profiles of named users, download a named file, read the workspace's custom emoji list, download the image of a listed custom emoji, sign Brief's own session out, explicitly send a text message to an existing account-owned conversation, check that send's delivery through durable receipts or bounded exact-identity reads, explicitly add or remove the user's own emoji reaction on one named message of an existing account-owned conversation, and read the current reactions of that one named message. The helper SHALL refuse any Slack method outside its fixed allowlist. A custom emoji image download SHALL go only to Slack's emoji image host over HTTPS, SHALL name an emoji of the helper's own list and never an address that Brief passes, SHALL carry no Slack token, no cookie and no Brief identifier, and SHALL refuse a redirect to another host. The only provider writes SHALL be the explicit text-send operation defined by slack-text-sending and the explicit reaction operations defined by message-reactions. A reaction operation SHALL name one message by its conversation and timestamp and one emoji by name, and SHALL NOT accept a list of messages, a list of emoji or another user. No edit, delete, mark-read, presence, join, leave, invite, upload, conversation-creation or settings change SHALL be reachable from Brief. Acquisition SHALL continue to name only selected conversations and legitimately held users, without listing every channel or every user of the workspace; the custom emoji list is the one workspace-wide listing and SHALL hold only emoji names, image addresses and aliases; an explicit send or delivery check can name its locally held existing target without changing import selection. Brief SHALL read the helper's store only through a read-only connection and SHALL refuse a store whose schema version differs from the pinned one, or whose Brief extension version is newer than the pinned one or older than the oldest one Brief supports, before reading a row, reporting the helper unavailable. A store at an older supported extension version, written by a helper build that has no custom emoji operations, SHALL be read as before and SHALL have no custom emoji list. A helper build that has no reaction operations SHALL keep reading and text sending as before, and Brief SHALL report reactions as unavailable for that workspace. The helper's line-delimited events SHALL be framed on newline characters only. A helper that is missing, fails its digest, exits abnormally or emits malformed events SHALL be reported as unavailable for acquisition, never as an empty successful import; for sending and for a reaction its outcome SHALL distinguish definite non-dispatch from uncertainty after dispatch. The message payload SHALL travel through bounded private input rather than process arguments or logs. The helper SHALL not accept arbitrary method names, destinations or paths from the renderer.

#### Scenario: Command allowlist
- **WHEN** the helper client is asked to build any command outside the allowed set
- **THEN** it refuses before spawning a process, and tests pin the exact allowed commands and flags

#### Scenario: Schema drift
- **WHEN** a helper upgrade changes its store schema version and Brief has not been updated to match
- **THEN** the workspace shows the Slack helper as unavailable, no row is read, and imported records stay browsable and searchable

#### Scenario: No workspace-wide listing
- **WHEN** a first import of five selected channels and the user's DMs runs
- **THEN** the helper's requests name only those conversations and the users who posted in them, and no full channel or member list is requested

#### Scenario: Custom emoji list
- **WHEN** Brief reads a workspace's custom emoji
- **THEN** the helper requests the emoji list only, and no channel list or member list is requested

#### Scenario: Custom emoji image request
- **WHEN** the helper downloads a custom emoji image
- **THEN** the request goes to Slack's emoji image host without the session token or cookie, and a redirect to any other host is refused

#### Scenario: Dedicated send command
- **WHEN** the user sends a valid text draft to an existing held Slack conversation
- **THEN** the dedicated command reaches only the reviewed text-send method, while upload, conversation creation and arbitrary methods remain refused

#### Scenario: Helper failure after dispatch
- **WHEN** the helper exits or emits an incomplete result after the message may have reached Slack
- **THEN** the attempt is Delivery uncertain unless a durable receipt proves success, and Brief does not automatically post again

#### Scenario: Dedicated reaction command
- **WHEN** the user adds a reaction to a held message of an existing Slack conversation
- **THEN** the dedicated command reaches only the reviewed add-reaction, remove-reaction and read-reactions methods for that one message, while edit, delete, mark-read and arbitrary methods remain refused

#### Scenario: Helper without reaction operations
- **WHEN** the installed helper build has no reaction operations
- **THEN** import and text sending work as before, and the reaction controls of that workspace say that reactions are unavailable

### Requirement: Brief reads Slack at a fixed modest pace

The helper SHALL send one request at a time per workspace. During a workspace's first import, history and thread requests SHALL be at most 40 per minute and file downloads at most 20 per minute; afterwards at most 20 and 10. Unread counts SHALL be read at most every 30 seconds and the conversation catalog at sign-in and at most every 6 hours; suggestion searches SHALL run only while the picker needs them, at most 10 per minute. The followed-threads view SHALL be read once per check while the unread counts report unread followed-thread replies in a selected conversation, else at most every 5 minutes, at the pace of other reads; the thread-reply search SHALL search each selected conversation at most every 15 minutes, at most 10 searches per minute shared with suggestions. Because the helper paces only within one process, Brief SHALL also space the start of each helper process of a workspace by the same per-class intervals. When Slack answers that a read request was rate limited, the helper SHALL wait twice the delay Slack asks for; after two rate-limited read answers in a row, Brief SHALL pause that workspace for 15 minutes, show the pause and its end in Settings, and resume acquisition by itself. A pause SHALL NOT be reported as a failure, change any record, or affect another workspace. The custom emoji list SHALL be read after the first catalog read of a sign-in and at most every 24 hours, at the pace of other metadata reads, and never during a pause. Custom emoji image downloads SHALL be one request at a time and at most 120 per minute, SHALL not count against the history or file download paces, and SHALL give way to the workspace's other work. A download run SHALL NOT start while a send waits, and SHALL stop after the image in flight when a send starts to wait. While a sync or a file download of that workspace waits, a download run SHALL download at most 10 more images and then give the turn, so that images download between the checks of a long import and a waiting sync or file download waits for 10 images at most.

Explicit text sends SHALL share the workspace's one-request ownership with reads, use a separate send budget of at most one dispatch per second across that account's conversations, and honor Slack's retry-after responses. Sending SHALL get a turn between bounded acquisition steps, without a second helper concurrently contacting Slack or starving acquisition. The read retry loop SHALL not be applied blindly to posts: a send rate-limit rejection SHALL return Not sent with its retry-after time, and ambiguous failures SHALL remain uncertain. A workspace's existing active rate pause SHALL also prevent send dispatch without affecting another workspace. Mere time passing SHALL never authorize another post.

#### Scenario: Rate limited twice
- **WHEN** Slack rate-limits two consecutive read requests of one workspace
- **THEN** that workspace shows "Paused by Slack until <time>", its other data stays browsable, other workspaces keep importing, and checks resume after 15 minutes

#### Scenario: Large first import
- **WHEN** the user selects channels with tens of thousands of messages
- **THEN** the first import proceeds at no more than the first-import pace, Settings reports progress, and Brief stays responsive

#### Scenario: Emoji downloads yield
- **WHEN** a workspace has 4,000 custom emoji images still to download and a selected conversation gets a new message
- **THEN** the message's sync waits for 10 emoji images at most, and then imports at the normal pace

#### Scenario: Emoji during a long first import
- **WHEN** a workspace's first import runs one check after another for an hour and 5,000 custom emoji images are still to download
- **THEN** emoji images download between the checks, the ones that imported messages use first, and the import is not held for more than 10 images at a time

#### Scenario: Emoji downloads and a send
- **WHEN** the user sends a message while emoji images download
- **THEN** the download stops after the image in flight and the send goes first

#### Scenario: Send rate limited
- **WHEN** Slack rejects an explicit post with a rate-limit response
- **THEN** Brief keeps the attempt as Not sent, shows when retry becomes available and requires explicit retry rather than automatically posting later

#### Scenario: Read and send share a workspace
- **WHEN** a send waits while background history is being read
- **THEN** requests remain serialized and independently paced, and the send can run at a bounded read boundary while other workspaces continue independently

### Requirement: The user chooses which conversations are imported
Every DM and group DM the user is in SHALL be imported by default, including ones that appear later. Channels SHALL be imported only when the user selects them. After sign-in and from Settings at any time, Brief SHALL show a channel picker that ranks channels by the user's own @mentions and messages over the last year, Slack's own channel priority and recency, with the user's starred channels pre-selected. The picker SHALL say when suggestions are still loading or could not be read, and SHALL still list channels from the catalog. The user SHALL choose one import window per workspace from the shared choices (3, 6, 12 or 24 months). Deselecting a conversation SHALL stop importing it and SHALL keep its imported records. Brief SHALL store the catalog entry (name, kind, membership, starred, section and mute) of every conversation the user is in, imported or not, without importing its messages.

#### Scenario: First picker
- **WHEN** the user finishes sign-in for a workspace where they are in 40 channels and have starred 6
- **THEN** the picker lists the channels with the most relevant first, the 6 starred ones checked, and DMs and group DMs noted as included

#### Scenario: Deselecting a channel
- **WHEN** the user deselects a channel that was imported
- **THEN** no new messages from it are imported, its imported messages stay in Content, Search and Ask, and nothing is deleted

#### Scenario: New DM
- **WHEN** someone starts a new DM with the user after the first import
- **THEN** the next check imports it without any user action

### Requirement: A lost session is visible and recoverable
When Slack reports that a workspace's session is no longer valid (it was signed out, expired or revoked), Brief SHALL stop that workspace's acquisition and show "Sign in again" on its row. It SHALL keep every imported record, file and checkpoint, and SHALL NOT treat the loss as deletion evidence. Signing in again as the same user SHALL resume the workspace and SHALL confirm or update records by identity without duplicating any. Other workspaces and sources SHALL be unaffected.

#### Scenario: Session revoked by the workspace
- **WHEN** an administrator signs out all of the user's sessions and a scheduled check runs
- **THEN** the workspace shows Sign in again, its messages stay browsable and searchable, and no further check runs for it until the user signs in again

### Requirement: Disconnect signs Brief's session out and deletes the helper store
Disconnect of a Slack workspace, whether it keeps or deletes imported data, SHALL release the workspace in three steps: ask Slack to sign Brief's own session out, forget the stored credential, and delete the workspace's helper store. A session from the sign-in window or from the browser sign-in is Brief's own session and SHALL be signed out. When Slack cannot be reached, Brief SHALL still forget the credential and delete the store, and SHALL say the session may remain listed in the user's Slack account until it expires or the user signs it out there. A session the user pasted SHALL NOT be signed out, because it is the user's own browser session and signing it out would end their browser's Slack; its credential and store SHALL still be deleted, and Settings SHALL say the session was left signed in. The release SHALL be journaled with the retention operation and retried at boot until the store is gone. Retained records and copies SHALL stay only in Brief's own database and file store.

#### Scenario: Keep, offline
- **WHEN** the user disconnects a workspace keeping its data while the Mac is offline
- **THEN** the workspace is disabled, its credential and helper store are gone, its records stay browsable as retained data, and Settings says the session may still be listed in Slack

#### Scenario: Browser sign-in at Disconnect
- **WHEN** the user disconnects a workspace that was signed in through the browser sign-in
- **THEN** Brief asks Slack to sign that session out, its credential and helper store are gone, and the user's own browser stays signed in to Slack

#### Scenario: Pasted session at Disconnect
- **WHEN** the user disconnects a workspace that was signed in with a pasted session token
- **THEN** Brief does not ask Slack to sign that session out, its credential and helper store are gone, and Settings says the session was left signed in in the user's browser

#### Scenario: Crash during release
- **WHEN** Brief exits after forgetting the credential but before the store was removed
- **THEN** the next boot finishes removing the store before any Slack work runs, and the retention choice is unchanged

### Requirement: The user can free space taken by old Slack files
For each Slack workspace, Settings SHALL show how much space private copies of files take whose messages are older than 3 months and that have not been opened in Brief for 30 days, and SHALL suggest "Free up space" when that is at least 100 MB. Choosing it SHALL show a confirmation naming the size and the number of files. Confirming SHALL delete exactly those copies through Brief's journaled file cleanup and SHALL return each file to "on demand", until the user selects Download. It SHALL NOT delete any message, metadata or file of another workspace or source, and SHALL NOT run without the user's confirmation. Brief SHALL NOT evict Slack copies automatically.

#### Scenario: Suggestion and confirmation
- **WHEN** a workspace holds 350 MB of copies older than 3 months that were not opened for 30 days
- **THEN** its Settings row shows the size with Free up space, and only after the user confirms are those copies deleted and marked on demand

#### Scenario: Below the threshold
- **WHEN** such copies take 40 MB
- **THEN** Settings shows no suggestion

#### Scenario: Reopening a freed file
- **WHEN** the user opens a message whose file copy was freed
- **THEN** the file stays on demand across opens, syncs and restarts; selecting Download requests that file again within the existing pace
