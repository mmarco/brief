# inbox-conversations Specification

## Purpose

Let users scan Inbox by native conversation and read the held context around an exact qualifying message, including native chat replies and collapsed email-thread messages, without changing message membership or provider state.

## Requirements

### Requirement: Conversations have account-scoped native identity
Inbox SHALL group qualifying records by source, account and held native conversation identity: provider mail thread for Gmail and Apple Mail, Outlook's conversation identifier for Outlook Mail, native chat for iMessage and WhatsApp, and conversation for Slack channels, individual DMs and group DMs. Slack reply chains SHALL remain discussions within their conversation. A record without usable native identity SHALL remain a singleton. Equal labels, subjects, participants or native IDs across different accounts or sources SHALL NOT merge groups. Native identities and labels SHALL come from held facts and existing verified Contact resolution, without provider directory requests or dependence on Search indexing.

#### Scenario: Same native identity in two accounts
- **WHEN** two Slack workspaces hold a conversation with the same native ID and display label
- **THEN** Inbox shows separate groups with their actual workspace identities

#### Scenario: Missing email thread key
- **WHEN** two emails share a subject but lack native thread identity
- **THEN** they remain separate singleton rows rather than a fabricated thread

#### Scenario: Search is indexing
- **WHEN** committed conversation messages exist while Search indexing is unavailable or incomplete
- **THEN** Inbox groups and reads those messages independently and retains the actual indexing or source coverage state

#### Scenario: Outlook conversation across folders
- **WHEN** an Outlook conversation has a message in Inbox and the user's reply in Sent Items
- **THEN** Inbox shows one group for the conversation, and its reader shows the reply as collapsed context

### Requirement: Latest preview and qualifying target are distinct
Outside Prioritized, each group SHALL use its latest held, accessible message for the representative excerpt, sender and date, including outgoing or otherwise nonqualifying context. Known Slack system events and inaccessible records SHALL NOT become representatives. In the For your information and Muted by rule sections, use the newest accessible qualifying message in that section as its preview and opening target. In Needs your attention, the representative and opening target SHALL be the newest accessible waiting message for the assigned group under the current filters. With the default sort, group rank precedes unread weight and then representative time. In a chronological list, group order SHALL be newest representative first with deterministic scoped identity ties, preserving Slack subsecond order. Unknown dates SHALL sort consistently after dated messages. A row SHALL separately report the number of messages qualifying for its current scope, mode, bucket and All/Unread choice; context SHALL NOT increase that count. Unread row weight SHALL mean at least one qualifying message is unread, regardless of the representative's read state. Opening a row SHALL select the newest qualifying message, not necessarily the representative.

#### Scenario: Newer context follows an attention message
- **WHEN** a channel contains an attention mention at 10:00 and a nonqualifying outgoing reply at 10:05
- **THEN** its Prioritized row previews and opens the 10:00 mention and counts one qualifying message
- **AND** a Standard row for the same scope can preview the 10:05 reply

#### Scenario: Representative is read
- **WHEN** the latest context is read and an older qualifying message remains unread
- **THEN** the row uses unread weight and opening it under Unread selects the older qualifying message

#### Scenario: Equal display times
- **WHEN** Slack representatives have different native subsecond timestamps within the same displayed second
- **THEN** their rows retain the actual chronological order across pages

### Requirement: Opening context anchors an exact qualifying message

The reader SHALL initially load at most 25 history messages around the selected target, reveal it, show a labelled attention or selected-message marker appropriate to the bucket, and bring it into view. This applies to email threads and to Slack, WhatsApp and iMessage conversations, each time a row is chosen, including a second row of the conversation already open.

The target SHALL stay in view until its content settles. When the target's body expands or loads, or media, files or neighbouring messages above it change height, the reader SHALL move it back into view. The target SHALL be placed at the top of the reading area when the history below it fills the area, and otherwise as high as the history allows; a target taller than the area SHALL show its start. The reader SHALL stop moving the target at the first user scroll (wheel, trackpad, touch, scroll bar or keyboard), at the first edit in the reader's reply box, and at most 5 seconds after opening; it SHALL never move the reading position after that. The target SHALL show a short highlight in addition to its marker, which fades within 2 seconds. When the system asks for reduced motion, the highlight SHALL appear and disappear without animation.

A Slack thread reply SHALL open its discussion with the reply in view inside it. A target whose original is not held SHALL be in view in its section. A restored reading position (Back, Forward, a cached reader session) SHALL keep its saved position instead of moving to the target. The Previous/Next/Latest target-navigation row SHALL be absent. Manual Load earlier/Load later controls SHALL retain access to held chronological context, and selected-message links, independent message disclosures and host Back navigation SHALL retain exact targeting without a replacement target-navigation toolbar. Counts and navigation SHALL not require returning an unbounded list of target IDs. Newly committed messages SHALL remain reachable without automatically replacing the selected target or moving the reading anchor.

An existing Inbox record link SHALL still resolve its exact qualifying record and group. An inaccessible or mode-ineligible direct record link SHALL show the existing unavailable-in-Inbox state and accessible Content destination. Nonqualifying context SHALL be labelled as context within an eligible group; it SHALL not become a qualifying Inbox record merely by being visible.

#### Scenario: Attention far from the latest message

- **WHEN** the selected target lies hundreds of messages before the latest context
- **THEN** the first reader window includes the target, earlier/later history is reachable, and manual earlier/later history loading reaches held context without Previous/Next/Latest target controls

#### Scenario: Email body loads after opening

- **WHEN** the user chooses an Inbox row whose target is the newest of 12 emails in a thread, and its body loads after the reader first draws
- **THEN** the target's header and the start of its body are in view after the body loads, and it is highlighted briefly

#### Scenario: Chat media loads above the target

- **WHEN** the user chooses a Slack row whose target follows messages with images that load after the reader first draws
- **THEN** the target stays in view while the images grow, and the reading position does not jump once they settle

#### Scenario: The user scrolls during loading

- **WHEN** the user scrolls the reader before a WhatsApp target's media finishes loading
- **THEN** the reader stops moving the target, and later loads do not change the user's scroll position

#### Scenario: Another row of the same conversation

- **WHEN** the reader shows a conversation and the user chooses a row for an older message of the same conversation
- **THEN** the older message is brought into view and highlighted

#### Scenario: Back keeps the saved position

- **WHEN** the user returns with Back to a reader session they had scrolled
- **THEN** the saved position is shown, not the target

#### Scenario: New arrival during reading

- **WHEN** a newer message arrives while the user reads an older attention target
- **THEN** the reader retains that target and scroll position and offers access to newer held context

#### Scenario: Legacy record URL

- **WHEN** an existing Inbox URL names an eligible older message
- **THEN** the reader opens its group at that exact message instead of substituting the group's latest target

#### Scenario: Removed navigation row

- **WHEN** a conversation opens in Inbox or its shared Ask live-reader frame
- **THEN** no Previous Inbox message, Next Inbox message or Latest context row appears, and manual history loading and exact selected-message markers remain usable

### Requirement: Chat discussions belong to individual originals
Inbox chat readers SHALL show chronological conversation context and attach each supported native discussion to its exact original. Each Slack original with held replies SHALL have its own operable reply summary. It SHALL open the shared Thread pane in the reader area for that original only, with the source reply composer. At narrow widths, Thread SHALL take the reader content area. Close or Escape SHALL return to the same reader, exact target, reading position and surviving trigger. Counts SHALL distinguish held replies from provider-reported or unknown coverage. An attention target inside a reply SHALL automatically reveal the correct discussion and anchor the exact reply, even when it is outside the first reply window. Opening or closing another discussion SHALL not retarget the selected Inbox record. Slack broadcast appearances SHALL retain native identity without being duplicated within the same discussion.

iMessage native discussions SHALL retain their bounded native GUID ancestry semantics. WhatsApp quotes SHALL remain same-chat references and SHALL NOT be presented as Slack-style reply threads. Missing originals or ancestry SHALL have an explicit incomplete-context state with the held target still reachable; Brief SHALL NOT fabricate original text or thread membership.

#### Scenario: Several originals have replies
- **WHEN** three Slack originals have respectively two, two and three held replies
- **THEN** each has its own count and summary. Opening one shows only its replies in Thread. Closing Thread restores the same Inbox selection.

#### Scenario: Attention inside a long thread
- **WHEN** a qualifying Slack reply lies beyond the first 50 replies of its original
- **THEN** the correct original's discussion opens around that reply and the marker identifies that reply rather than the original or newest reply

#### Scenario: Parent not imported
- **WHEN** a qualifying reply is held but its original is outside imported history
- **THEN** the reader shows the held reply and a missing-original notice without inventing the original's author or content

#### Scenario: WhatsApp quote
- **WHEN** a WhatsApp message quotes another held message in the same chat
- **THEN** the quote retains its native referenced-message behavior and is not counted as a Slack thread reply

### Requirement: Held chat replies use compact attribution

The shared conversation reader SHALL show each held Slack or iMessage reply with a 36 px avatar on the left. The sender and timestamp SHALL appear together above the first line of the reply on the right. Wrapped lines SHALL stay in the same text column. The avatar SHALL use the existing photo or identity fallback. In the Slack Thread pane, one subtle rule SHALL separate the original and the reply list when the original is held. An expanded inline iMessage discussion SHALL retain its rule connecting the disclosure to the replies. Empty paging boundaries SHALL take no space.

#### Scenario: Read an expanded reply

- **WHEN** the user opens a held Slack thread or expands an iMessage discussion
- **THEN** each reply shows its sender and time above its text, and the avatar sits beside the first line. A rule separates the original or disclosure from the replies.

#### Scenario: Read a reply at compact width

- **WHEN** a reply wraps in a narrow reader or at 200 percent zoom
- **THEN** the body stays aligned below the attribution without horizontal overflow or action overlap.

### Requirement: Email threads collapse context around the selected message
An email reader SHALL show the native thread chronologically, initially expanding the selected qualifying message and collapsing other held messages, including newer messages. Collapsed headers SHALL retain their real sender, date and excerpt. The user SHALL be able to expand or collapse other messages independently while the selected target remains revealed. Choosing another qualifying target SHALL expand and anchor it. Bodies and attachment previews SHALL be obtained only for selected or explicitly expanded messages through existing record-reader access rules; collapsed messages SHALL not bulk-load bodies or acquire files.

#### Scenario: Older attention email with later replies
- **WHEN** a thread contains older context, an attention email and newer sent or archived context
- **THEN** the attention email opens with its body and the other messages appear as collapsed chronological headers without becoming Inbox members

#### Scenario: Expand context
- **WHEN** the user expands a newer collapsed email
- **THEN** its actual detail loads, the attention email stays expanded, and no other collapsed body or attachment is acquired

The Contact email thread pane SHALL use this same reader, original email view and composer with the Contact's narrower eligibility scope. Closing it SHALL return to the preceding Contact rail. The Inbox reader SHALL keep its own native thread scope.

#### Scenario: Same email on two surfaces
- **WHEN** the same email opens from Contact and Inbox
- **THEN** both use the same selected-message and collapse behavior. Contact omits out-of-scope messages. Inbox keeps its existing held context.

### Requirement: Context presentation preserves per-record actions and read choices

All automatic and explicit read actions below SHALL apply only inside the shared 30-day window.
Expired records SHALL keep navigation and other content actions. A stale read request SHALL NOT store a choice for them.

Choosing an Inbox conversation row (by pointer or keyboard) SHALL mark the chosen target read at that moment, before its content is read or displayed. For a mail conversation (Gmail, Apple Mail) only the chosen target SHALL be marked. For a chat conversation (iMessage, WhatsApp, Slack) the chosen target SHALL be marked at once and every other message of that same source, account and native conversation that is unread under the shared local read rules when the row is chosen SHALL then be marked read locally; a message arriving afterwards SHALL stay unread. The row, the Inbox Unread count and the reader SHALL show the new state at once; the sidebar total SHALL follow when the choice is saved. A read made on choosing SHALL remain when the content then fails to load or turns out deleted; the user can undo it with Mark unread or U.

Opening a target without choosing it (Back, Forward or a link) SHALL mark only that target, and only once its actual content or truthful source deletion marker is displayed, without an added delay. An address Brief opens by itself, through launch restoration or by reloading a crashed window, SHALL mark nothing read on display. Its target SHALL be marked only when the user then chooses a row, uses Previous/Next, U or a Mark action, or returns to it by Back, Forward or a link. Rendering context, expanding a thread, or opening an email context header SHALL NOT mark any other message read. Reading the selected record SHALL not automatically choose another target. Explicit Mark unread SHALL survive automatic marking, the chat conversation marking above and retries. The pane-header Mark as read/unread control SHALL be absent. Each eligible held mail or chat message SHALL offer its own Mark unread action, setting only that exact record locally unread, including outgoing/already-unread records, without toggling to read. The existing U shortcut SHALL retain its exact selected-record read toggle, with editable fields and open menus excluded; it SHALL not target the hovered message, representative or entire group. Eligible held chat messages SHALL retain exact-message Reply, Mark unread and Show more/Open record actions, with existing local-draft semantics and native parent resolution for Slack; WhatsApp Reply SHALL prepare the exact removable native quote under whatsapp-sending, while iMessage SHALL expose Reply in Messages under imessage-sending without creating a Brief reply draft or claiming exact native message selection. Reply and reader actions SHALL perform no provider send, archive or read-point write. Any later explicit Send belongs to the source composer contract rather than reader presentation.

Context SHALL retain existing supported detail and attachment actions, with no bulk file request or media grant caused by grouping or disclosure alone. Offscreen and collapsed content SHALL not obtain preview grants. Failed automatic read mutations SHALL retain the displayed content, return the affected rows and counts to their saved state and offer truthful retry.

#### Scenario: Choosing an unread email row

- **WHEN** the user chooses a Gmail conversation row whose target is unread
- **THEN** the row and the Unread count show the target read before its body appears, and no other message of the thread is marked

#### Scenario: Choosing an unread chat row

- **WHEN** the user chooses a Slack conversation row with three unread messages
- **THEN** the row shows no unread messages at once, the Unread count drops by the row's qualifying unread messages, and all three are saved read locally with no Slack read marker changed

#### Scenario: A chat message arrives while marking

- **WHEN** a new WhatsApp message arrives in the chosen conversation while its messages are being marked read
- **THEN** the new message stays unread

#### Scenario: Three visible unread messages

- **WHEN** opening an email group reveals its selected target and two unread context messages
- **THEN** only the selected target is marked read and counts change by that record's existing membership, not by all three

#### Scenario: Content fails after choosing

- **WHEN** the user chooses an unread row and its content then fails to load
- **THEN** the target stays read, the reader shows the failure with Retry, and Mark unread is available

#### Scenario: Saving the read choice fails

- **WHEN** the user chooses an unread row and Brief cannot save the read choice
- **THEN** the row and counts return to unread and the reader says the read choice could not be saved, with Retry

#### Scenario: Opening from Back

- **WHEN** the user returns with Back to an unread target that was not marked
- **THEN** it is marked read once its content is displayed, with no added delay

#### Scenario: Explicit unread survives

- **WHEN** the user marks the selected chat reply unread while the conversation is still being marked read, or its rendering or an earlier automatic-read request retries
- **THEN** the explicit unread choice remains and the source's reply action still resolves the exact stored target through its own composer or Messages handoff contract

#### Scenario: Per-message unread and selected shortcut

- **WHEN** the selected email differs from a hovered context email, and the user activates that context email's Mark unread or presses U outside controls
- **THEN** Mark unread changes only the context email, U targets only the selected email, and no pane-header read toggle appears

#### Scenario: Inbox WhatsApp Reply prepares without sending

- **WHEN** Reply is selected on a live held WhatsApp message in Inbox
- **THEN** the exact quote is prepared in its source/account composer, while Inbox read choices and Back position keep their existing rules and no provider write occurs

#### Scenario: iMessage Reply opens Messages without sending

- **WHEN** Reply in Messages is activated on a held live iMessage record in this view
- **THEN** the stored account/record authorizes the native handoff, unsupported exact chat selection is explained, saved work and reading position remain intact, and no message is sent

#### Scenario: Restored at launch
- **WHEN** Brief relaunches at an Inbox address whose selected chat conversation has two messages that arrived while Brief was closed
- **THEN** the conversation is shown selected with both messages still unread, the Unread count is unchanged, and choosing the row then marks the conversation read under the rules above

#### Scenario: Reloaded after a crash
- **WHEN** the window's renderer crashes and Brief reloads it at an Inbox address with an unread selected email
- **THEN** the email is displayed and stays unread until the user chooses it or acts on it

#### Scenario: A mixed-age chat is selected

- **WHEN** a user opens a chat with messages inside and outside the window
- **THEN** only eligible unread members can receive a local read choice
- **AND** a keyboard shortcut on an expired message cannot change its status

### Requirement: Reader histories remain bounded and restore the reading position
Chat, reply and email-thread readers SHALL load at most 25 messages per history response or refresh batch, retain loaded history with bounded rendering, and provide manual earlier/later loading. Scrolling alone SHALL not import or load older history. Disclosure state, loaded windows and reading anchors SHALL survive temporary record/attachment navigation and Back within the current reader session. Closing SHALL restore list focus by stable group identity when available; a changed representative SHALL not lose that focus. Changing source, account, mode, group or route SHALL fence abandoned requests and clear incompatible state.

#### Scenario: Close after representative changes
- **WHEN** a newer message changes the selected group's representative while its reader is open
- **THEN** closing restores focus to the same group when it is still on the page

#### Scenario: Earlier history fails
- **WHEN** an earlier-history request fails
- **THEN** the loaded messages, disclosures and anchor stay visible and Retry asks for the failed window

#### Scenario: Rapid account switch
- **WHEN** the user switches accounts before a history or detail request answers
- **THEN** the old response cannot replace the new account's reader or acquire its files

#### Scenario: Revalidating a long loaded window
- **WHEN** the user returns with Back to a reader session with 70 loaded messages
- **THEN** Brief revalidates them in batches of at most 25

### Requirement: Unavailable and incomplete context remains truthful
Permission denial, retained disconnection, incomplete imports, missing messages, account removal and reader failures SHALL remain distinguishable. Grouping and context reads SHALL use committed local records and SHALL not initiate provider history, directory or Search repair. A pending-deletion account SHALL expose no groups, histories, counts or media. Failure to obtain counts SHALL not be presented as zero. A selected record removed or made ineligible during a read SHALL not reappear through a late response; current mode eligibility and account lifecycle SHALL be checked before publishing it. Local automatic read choices alone SHALL preserve the current selected reader even if it no longer matches Unread.

#### Scenario: Denied source with retained history
- **WHEN** source access is denied but previously imported eligible messages remain
- **THEN** their groups and held context remain readable with the access/freshness warning and no provider history request

#### Scenario: Account deletion races a read
- **WHEN** account removal begins while a grouped history response is pending
- **THEN** its records and counts are hidden and the late response cannot restore them

#### Scenario: Read under Unread
- **WHEN** the selected unread target is automatically marked read
- **THEN** its count drops, the current reader stays on that message, and the list applies the new unread membership on its next read

### Requirement: An unchanged Inbox read is answered without regrouping
When the window's read worker is asked for an Inbox conversation page, or for the per-account Inbox counts, with
exactly the same request as an earlier read whose answer it still holds, and nothing that could change the answer
has happened since, it SHALL return the same answer without regrouping the accounts' messages. Something that could
change the answer is any commit to the profile by any other connection (an import page, a Contact decision, a local
read choice, a star, a favorite, a draft, a retention stage, a source read observation or an account's unread start). A change in the active 30-day bounds SHALL invalidate held pages, counts and cursors even without a commit. Within unchanged bounds, time alone SHALL NOT invalidate them. The answer SHALL be identical, row for row and count for count, to the
one a fresh read would give at that moment. A connection that writes to the profile SHALL never answer from held
answers, and an answer SHALL never be reused across a different source choice, account, mode, filter, view, cursor or
page size. Held answers SHALL be kept only in the read worker's memory, bounded in number, and discarded as soon as
another connection commits; they SHALL never be written to disk.

#### Scenario: A refresh with nothing new
- **WHEN** Inbox is open on All sources, no import, read choice or Contact decision commits, and the 30 s count refresh and the quiet page-1 refresh read again
- **THEN** both answers equal the previous ones and are returned without regrouping, so the refresh stays fast even when the profile's pages are no longer cached in memory

#### Scenario: A message arrives
- **WHEN** a sync commits a new Gmail message and Inbox page 1 is read again with the same request
- **THEN** the answer includes the new conversation and its counts, exactly as a fresh read would

#### Scenario: A local read choice
- **WHEN** the user opens an unread conversation, which marks it read, and Inbox Unread page 1 is read again
- **THEN** the conversation is no longer in Unread and the unread counts drop, exactly as a fresh read would

#### Scenario: A chat message ages out of the unread window

- **WHEN** midnight passes, the app resumes or the time zone changes and an unread message leaves the active window
- **THEN** the next page and count reads exclude its unread status without a commit
- **AND** a stale cursor requires a restart and the selected reader stays open

#### Scenario: A different view
- **WHEN** Inbox Unread page 1 was answered and the user then opens Inbox All, or the same view for one Gmail account, or page 2
- **THEN** each is read for itself; no answer for one request is shown for another

#### Scenario: Retention removes an account
- **WHEN** a Disconnect with Delete removes an account's records and Inbox is read again
- **THEN** no conversation or count from that account appears

#### Scenario: Only the source read state changes

- **WHEN** Brief commits a verified read change without a new message or a local choice
- **THEN** the next page and count reads agree with a fresh query
- **AND** the current reader and existing selected-row behavior stay intact

### Requirement: Initial history failures recover on relevant committed changes
An unavailable first local conversation or discussion history SHALL retry on a relevant source-account or Contacts commit, coalescing hints received during an in-flight read into one bounded foreground retry after settlement. It SHALL retain current selection, visit, generation and eligibility fences, stop without further relevant changes or explicit Retry, and use local stored history only.

#### Scenario: Commit overtakes a failed first read
- **WHEN** relevant committed changes arrive while a first history read is in flight and that read exhausts its immediate generation retries
- **THEN** the changes coalesce into a fresh foreground read after settlement, and a current successful result replaces the unavailable state

#### Scenario: Commit follows an unavailable first window
- **WHEN** an initial history is unavailable and a relevant source-account or Contacts commit arrives
- **THEN** the current history is read again and shown if verified, while an unrelated-account commit causes no retry

#### Scenario: Persistent failure without a new commit
- **WHEN** a fresh history retry still fails and no further relevant change occurs
- **THEN** the reader stops at its bounded retries and retains an explicit Retry action

#### Scenario: Selection is abandoned during recovery
- **WHEN** the user changes selection or visit before a history recovery response returns
- **THEN** that response cannot restore the abandoned history

### Requirement: The conversation reader ends with a reply box

The shared live conversation reader (Inbox and Ask's live reader) SHALL show a collapsed reply opener at the reader bottom for each live email thread or Slack, WhatsApp and iMessage conversation with an eligible composer. Explicit Reply SHALL expand the existing source composer upward within the reader. The header SHALL remain fixed. The tray SHALL grow to a bounded height and then scroll its editor. Frozen Ask copies, deleted conversations, unavailable conversation history and records outside these sources SHALL show no reply tray. If readable history has no eligible composer, the reader footer SHALL show its source-specific reason outside a tray, without an enabled blue opener or Send. If the source still permits local drafts, those drafts SHALL retain their existing editing and save rules despite an unavailable send path. The box SHALL use the composer controls of its source (composer-controls) and the source's existing explicit writer for Send; the box itself SHALL make no provider request.

An untouched box SHALL create no draft, no compose session, no provider draft and no file request. Focusing it SHALL not create one either. The first edit (typing, pasting, an attachment or a formatting control) SHALL start the source's draft with that edit. A conversation with a local chat draft or an active Brief email reply draft SHALL restore that draft with its own target and choice. The collapsed opener SHALL show Continue reply or a draft marker. Restoration SHALL NOT take focus. Opening and collapse SHALL NOT create a draft or count as a first edit. For mail this SHALL hold after a restart and after any time away, and the box SHALL open the most recently saved one, with its own target and choice. A draft that was sent or discarded SHALL not reopen. The box SHALL save and guard leaving through the same rules as the source's other composers, so a draft survives choosing another row and returns with its conversation. Choosing another row SHALL not discard or send anything.

**Email.** The box SHALL show its target ("Reply to Ana Ruiz · Oct 28") and a chip with Reply, Reply all and Forward. The default target SHALL be the newest held message of the thread that is not a draft, and the default choice SHALL be Reply. The toolbar Reply on a message SHALL make that message the target with Reply chosen and focus the box. Changing the target or choice of an untouched box SHALL only relabel it. Changing the target or choice when the box holds text SHALL keep the current draft for its own target and choice and open the draft of the new target and choice, empty when there is none; nothing is moved between drafts. Addressing, From, threading, attachments, immediate sending and the other compose rules SHALL follow email-compose. The full composer fields (From, To, Cc, Bcc, Subject) SHALL be reachable from the box; the box MAY show them collapsed until used.

**Slack.** The box SHALL write to the conversation's draft, except that when the chosen target is a thread reply, the box SHALL start as a thread reply to that thread's canonical parent and show "Replying in thread". Reply on a message SHALL make the box a thread reply to that message's canonical parent, show "Replying in thread" with a control to return to the conversation, and focus it. Each target keeps its own draft under chat-local-drafts.

**WhatsApp.** The box SHALL write to the conversation's draft. Reply on a message SHALL add that exact message's removable quote to the box under whatsapp-sending and focus it, without overwriting saved text.

**iMessage.** The box SHALL write to the conversation's draft under imessage-sending. Reply in Messages on a message SHALL keep its native handoff and SHALL not change the box.

The box SHALL use the compact presentation of the Contact reply box: no send preview, one line naming any outstanding send check, a message field that grows to a bounded height, the saved state and one primary control, Send. The history SHALL keep its reading position when the box grows, shrinks or collapses. Collapse SHALL retain the mounted composer, draft identity, ownership, staged files and pending operations. It SHALL NOT close a compose session, discard work or send. Save and send failures SHALL remain visible and reachable while collapsed. A blocking error SHALL prevent collapse until the editor can be safely hidden. Collapse SHALL return focus to the opener. A source message Reply SHALL reveal the tray before it applies its existing target and focus rules. Escape SHALL first respect popups and controls, then collapse an expanded tray without closing the reader. Keyboard focus SHALL reach the box from the history, and Command-Return in the box SHALL follow the source composer's Send rule.

#### Scenario: Opening creates nothing

- **WHEN** the user opens five Gmail threads and three Slack conversations from Inbox without typing
- **THEN** no local draft, compose session or provider draft exists for any of them

#### Scenario: Reply to the newest email

- **WHEN** the user opens a Gmail thread whose newest message is from Ana, types "Thanks!" in the box and activates Send
- **THEN** the reply goes to Ana in the native thread from the holding account, without a countdown under email-compose

#### Scenario: Change the box target with text

- **WHEN** the box holds text as a Reply to the newest message and the user activates the toolbar Reply on an older message
- **THEN** the text stays saved as the reply to the newest message, the box shows an empty reply to the older message, and choosing the newest message again returns the text

#### Scenario: Reply all from the chip

- **WHEN** the user chooses Reply all in an untouched box on a thread with three recipients
- **THEN** the box is relabelled Reply all, and the recipients follow the Reply all rule of email-compose once the user starts writing

#### Scenario: Slack thread reply from Inbox

- **WHEN** the user activates Reply on a Slack message in the Inbox reader
- **THEN** the box shows "Replying in thread", takes focus, writes to the thread draft of that message's canonical parent, and Inbox stays open

#### Scenario: Slack thread reply row

- **WHEN** the user chooses an Inbox row whose target is a reply inside a Slack thread
- **THEN** the box shows "Replying in thread", writes to that thread's draft, and returning to the conversation is one control away

#### Scenario: WhatsApp quote from Inbox

- **WHEN** the user activates Reply on a WhatsApp message in the Inbox reader while the box holds saved text
- **THEN** the box keeps the text, shows the removable quote of that message and takes focus, and nothing is sent

#### Scenario: Email reply draft after a restart

- **WHEN** the user types a reply in the box of a Gmail thread, quits Brief, starts it the next day and opens the thread again
- **THEN** the collapsed opener marks the saved reply, opening it shows the original draft with its target and choice, and no second draft is created

#### Scenario: Draft survives another row

- **WHEN** the user types in the box of a WhatsApp conversation, chooses another Inbox row, then chooses the first row again
- **THEN** the typed text is saved, the collapsed opener marks its draft, and opening it shows the original text

#### Scenario: Unavailable conversation

- **WHEN** the open conversation's account is being deleted or its source cannot send
- **THEN** deleted or unavailable history has no tray, readable history without an eligible composer shows its reason in the footer, and existing local drafts remain available only where the source permits them; no provider request or enabled Send is introduced

#### Scenario: Untouched disclosure creates nothing

- **WHEN** the user opens and collapses an untouched reply tray with pointer or keyboard input
- **THEN** no draft, compose session, provider draft, file request or Send occurs

#### Scenario: Collapse retains the editor

- **WHEN** the user collapses a tray with unsent text, a staged attachment and an active save
- **THEN** the same composer retains them, its save continues, and reopening creates no second composer or draft

#### Scenario: Save failure is visible

- **WHEN** a save fails before collapse or after the tray has collapsed
- **THEN** its error and existing recovery remain visible, and the editor stays reachable without losing the text

#### Scenario: Send outcome survives collapse

- **WHEN** a pending send enters sending or Outcome unknown while the tray is collapsed
- **THEN** its actual state and permitted actions remain reachable, and collapse neither dispatches nor retries a send

#### Scenario: Message Reply reveals the right editor

- **WHEN** the user activates mail Reply, Slack thread Reply or WhatsApp quote Reply while the tray is collapsed
- **THEN** the tray opens before targeting and focus, and the source's exact target and draft guards remain in force

#### Scenario: Nested Escape takes priority

- **WHEN** Escape is pressed in a popup or a control that owns Escape inside the expanded tray
- **THEN** only that owner handles the press, and neither the tray nor the reader closes

### Requirement: The email reply box shows and edits its real recipients

When expanded, the reader's email reply tray SHALL show its From, To and, when present, Cc rows as recipient fields (email-compose, "Recipient fields edit addresses as chips with suggestions") before the draft opens. It SHALL show no one-line summary in their place.

**Before the draft opens.** For Reply and Reply all, the To and Cc SHALL be the recipients the draft will start with. They are computed by the same rule the draft uses: Reply-To, the sender, the thread's other recipients for Reply all, and the account's own addresses removed. For Forward, To SHALL be empty. Computing this preview SHALL read only local data. It SHALL NOT need the compose grant, and it SHALL create no draft, no compose session and no provider request. Until the preview answers, To and Cc SHALL show a loading state and SHALL NOT accept edits. When the target is a draft, the box SHALL move to the next older held message, as it does when opening refuses a draft parent. For any other refusal (for example an account being removed), the box SHALL show that reason, show no recipients and SHALL NOT invent them. A preview that succeeds does not promise that opening will succeed; if opening later fails, the box SHALL show that failure with Try again as it does today, and keep the user's edits.

**Editing.** A recipient change SHALL be a first edit, like typing in the body. It opens the draft, and the user's To, Cc and Bcc win over the computed values, including when the draft opens late. Changing the chip between Reply, Reply all and Forward on an untouched box SHALL replace the shown recipients with that kind's preview. On a box with edits, it SHALL follow the existing rule: each target and kind keeps its own draft.

**Subject.** The subject SHALL be visible for Forward. For Reply and Reply all, an "Edit subject" control SHALL show it, and a changed subject SHALL keep its row shown.

#### Scenario: Reply all shows everyone before typing

- **WHEN** the user opens a Gmail thread whose newest message is from Ana to the user and Ben, with Cara in Cc, and chooses Reply all
- **THEN** To shows Ana and Ben chips, Cc shows a Cara chip, the user's own address is absent, and no draft or compose session exists

#### Scenario: Remove a recipient before writing

- **WHEN** the user removes Ben's chip from that Reply all box without typing in the body
- **THEN** the draft opens, its To holds only Ana, and Ben does not come back when the draft's computed fields arrive

#### Scenario: Reply-To is honoured in the preview

- **WHEN** the newest message carries a Reply-To address different from its sender
- **THEN** the Reply box's To shows the Reply-To address, as the draft and Send will use

#### Scenario: Preview unavailable

- **WHEN** the box's target account is being removed
- **THEN** the box shows that reason, shows no recipients, and creates nothing

#### Scenario: Newest message is a draft

- **WHEN** the newest held message of the thread is one of the user's drafts
- **THEN** the box moves to the next older message and shows that message's recipients

#### Scenario: No compose grant yet

- **WHEN** the Gmail account has not granted compose access and the user opens a thread
- **THEN** the box shows the real Reply recipients, and the grant is asked only at the first edit, as today

#### Scenario: Collapsed addressing stays with its draft

- **WHEN** the user changes Reply all recipients, collapses the tray and opens it again
- **THEN** the same recipient fields and draft return without recalculating away the user's edits

### Requirement: Incoming email rows use the representative sender name

For incoming Gmail, Apple Mail and Outlook Mail Inbox conversation rows, Brief SHALL show the eligible Contact name first. Otherwise, it SHALL show the representative email's usable stored From name, then its address. Names SHALL use existing plain-text sanitation and trimming; empty results SHALL fall back to the address. Each row SHALL use its own representative, without names borrowed from another message, address, account or source.

#### Scenario: Contact name wins

- **WHEN** the representative email says "Anna at Partner" and its eligible Contact name is "Anna Lopez"
- **THEN** the Inbox row shows "Anna Lopez"

#### Scenario: Email supplies the only name

- **WHEN** an incoming representative has From name "Partner Updates" and address `updates@partner.example`, with no eligible Contact name
- **THEN** its Inbox row shows "Partner Updates" for Gmail, Apple Mail and Outlook Mail

#### Scenario: Names differ between emails

- **WHEN** 2 Inbox conversations have representatives from the same address named "Partner Billing" and "Partner Support", without an eligible Contact name
- **THEN** each row shows its own representative's name

#### Scenario: No usable sender name

- **WHEN** the representative's From name is absent, whitespace-only or empty after existing text sanitation
- **THEN** the row shows its stored address and does not borrow another email's name

#### Scenario: Preview differs from the qualifying target

- **WHEN** a conversation has an older qualifying target and a newer incoming representative with a different sender name
- **THEN** its row uses the representative's name and still opens the older qualifying target

#### Scenario: Contact projection is pending

- **WHEN** the source email holds a usable From name but its Contact projection is incomplete
- **THEN** the row can show that email's name without waiting for projection or inventing a Contact

#### Scenario: Source is offline

- **WHEN** eligible retained email is readable while its source is offline or requires sign-in
- **THEN** the row uses its stored name without a provider request and preserves existing source-state information

### Requirement: Email row names preserve identity and recognition

An email's sender name SHALL NOT approve a Contact name, change Known status, merge identities, grant a Contact photo or change attention. The actual address SHALL remain accessible through existing sender details. Outgoing representatives SHALL retain existing recipient and "To" rules. Shared addresses SHALL retain their existing label or address and holder behavior. Missing sender identity SHALL NOT cause Brief to invent one.

#### Scenario: Sender claims a known person's name

- **WHEN** an unknown address supplies the From name of an unrelated known Contact
- **THEN** its row can show the supplied name with the neutral glyph, while its address remains inspectable and its Contact remains unknown

#### Scenario: Outgoing representative

- **WHEN** the representative is an email sent by the user
- **THEN** the row retains its existing "To" recipient, additional-recipient count or "Me" presentation

#### Scenario: Shared sender address

- **WHEN** several Contacts hold the sender address
- **THEN** the row retains its shared label or address and does not choose one holder from the email's name

#### Scenario: Sender identity absent

- **WHEN** an email has no usable sender identity
- **THEN** the row retains its existing truthful fallback and does not create a sender from the display name

### Requirement: Sender-name fallback is limited to Inbox email rows

The new fallback SHALL apply only to incoming email representatives in Inbox conversation lists. Other sources, outgoing rows, Content, reader headers, Contact titles, Search and Ask/MCP SHALL retain their existing name rules. Rendering the fallback SHALL use only held data and SHALL NOT request provider history, directories or models, or write source or Contact state.

#### Scenario: The same email in Content and Inbox

- **WHEN** an email has a supplied From name but no eligible Contact name
- **THEN** Inbox uses the new fallback while Content and its reader retain their existing labels

#### Scenario: Unverified chat sender

- **WHEN** an iMessage, WhatsApp or Slack party supplies a message-only name
- **THEN** this email rule does not change that source's existing label or avatar rules

#### Scenario: Tools read the email

- **WHEN** Ask/MCP reads or lists an email after Inbox has shown its supplied sender name
- **THEN** its existing fields, labels, matching, membership and evidence remain unchanged

### Requirement: Mail and chat use compact source-specific headers

The reader SHALL use one compact header with a prominent wrapping title, source, account and reachable pane controls. Mail SHALL use the selected message's sender, recipient summary, full-address disclosure and exact date. Chat SHALL use conversation facts and keep per-message attribution. The header SHALL use held data without extra provider reads or duplicate selected-message headers.

Mail SHALL order its header in this way: the first line that "The reader header has one layout for every source" defines, with the selected message's date and no star; the subject; the history disclosure when other held messages exist; a thin rule; then the sender, the recipient summary with its details disclosure, and the selected message's exact-message actions at the end (Star, Reply, Mark unread and, where the source has it, More). The exact date SHALL stay in the details disclosure. The selected body SHALL start 6 CSS pixels below that envelope. A plain-text body SHALL use a measure of at most 640 CSS pixels in the split reader. The controls SHALL keep their behavior, availability and accessible names.

#### Scenario: Mail selection differs from reply target

- **WHEN** an older email is selected while the reply target is the newest eligible held email
- **THEN** the header describes the selected email, and the tray describes the separate reply target

#### Scenario: Full mail details remain reachable

- **WHEN** the user opens recipient details for Gmail, Outlook Mail or Apple Mail
- **THEN** full From, To, Cc, available Bcc, addresses and exact date are reachable with keyboard and pointer

#### Scenario: Group mail and long subject

- **WHEN** mail has a long subject and several recipients
- **THEN** the title wraps, a short recipient summary includes an additional-recipient count, and pane controls stay reachable

#### Scenario: Other mail expands

- **WHEN** the user expands another message in the thread
- **THEN** that message retains its own envelope, and the selected message's header is not duplicated above its body

#### Scenario: Compact mail history

- **WHEN** a shared mail reader opens with other held messages
- **THEN** one compact disclosure between the subject and the envelope names those messages as earlier, later or other from their held order with their count, it is collapsed, the selected email's exact-message actions appear at the end of the sender line, and no selected-message action band or collapsed subject summaries appear above its body

#### Scenario: Disclose other mail

- **WHEN** the user chooses Show and expands another email
- **THEN** that email retains its own envelope and exact-message actions, hidden bodies were not loaded by Show, and the selected body and reply draft retain their owners

#### Scenario: Chat is not a mail envelope

- **WHEN** Slack, WhatsApp or iMessage opens
- **THEN** the header shows conversation and source facts without mail addressing rows, and messages keep their attribution, threads and quotes

#### Scenario: Header detail is late or unavailable

- **WHEN** selected mail details are unavailable or a former selection's detail returns late
- **THEN** the header shows the current truthful state and never uses the old selection or reply target as a substitute

#### Scenario: Existing reader actions remain

- **WHEN** any of the 6 Inbox sources opens
- **THEN** existing stars and exact-message actions remain, U retains its selected-record rule, and obsolete target-navigation and header read controls stay absent

#### Scenario: Envelope and body offset

- **WHEN** a plain-text Gmail message with 2 earlier held messages opens in the split reader at a 1440 CSS pixel window
- **THEN** the header reads source and account, subject, "2 earlier messages", a rule, then the sender and "to me" with its disclosure; the time is on the first line; the body starts 6 CSS pixels below the envelope; and its lines are at most 640 CSS pixels wide

#### Scenario: Disclosure does not load bodies

- **WHEN** the history disclosure is collapsed or the user opens it
- **THEN** no body, attachment or grant of another message is read until the user expands that message

### Requirement: The Inbox reader expands without changing its session

Above the existing compact breakpoint, Inbox SHALL offer Expand reader and Restore split view. Expansion SHALL hide only the list pane and preserve mounted reader and list state, selection, draft, media and semantic reading anchors. App navigation SHALL remain visible. Compact windows SHALL use the existing reader-only layout without a redundant toggle. Expansion SHALL NOT navigate or acquire source data.

#### Scenario: Expand and restore a scrolled reader

- **WHEN** the user expands and restores a reader with loaded history, expanded messages and a reply draft
- **THEN** the same reader, history window, selected record, visible record offset and draft remain, and the list returns to its saved page and row

#### Scenario: Media or rich mail reflows

- **WHEN** width changes reflow a long mail body, chat quote or loaded media
- **THEN** the visible record retains its viewport offset within 2 CSS pixels unless an end boundary prevents it, without restarting initial target pinning

#### Scenario: Escape restores split view

- **WHEN** Inbox is expanded and Escape has no popup, control or expanded tray owner
- **THEN** only split view is restored, the toggle keeps focus, and the reader stays open

#### Scenario: Resize across compact width

- **WHEN** the viewport crosses 900 CSS pixels and returns to desktop width
- **THEN** the reader instance, draft and anchors remain, and that opening retains its explicit desktop width choice

#### Scenario: Layout state ends with its selection

- **WHEN** the user closes the expanded reader or selects a different item
- **THEN** that expanded choice ends, and the existing close or draft guard controls the transition

#### Scenario: New arrival or retained source failure

- **WHEN** a message arrives or source checks fail while the reader is expanded
- **THEN** selection and reading position remain, and existing source state and recovery stay truthful

### Requirement: Inbox chat message actions float at the top right of the message

With a fine pointer and a reader wider than 700 px, the Inbox chat reader SHALL show the actions of each main-history message as one toolbar that floats over the top-right edge of the message row. The toolbar SHALL have a border and the surface background. It SHALL have the same placement for incoming and outgoing messages and for Slack, WhatsApp and iMessage. A hidden toolbar SHALL reserve no space, and the reveal of a toolbar SHALL NOT move a message. The first message of the history, the first message after a day label, and a message whose top edge is less than half a toolbar below the top edge of the history SHALL show the toolbar inside their row, so that neither the history edge nor a day label cuts it. Keyboard focus on a toolbar control SHALL NOT scroll the history. A freshly opened message SHALL be placed with room above it for its full raised toolbar. A restored reading position SHALL keep its saved offset.

With a coarse pointer or a reader of 700 px or narrower, main-history actions SHALL stay in a compact, right-aligned inline slot that does not cover the message text. For an expanded discussion reply, the slot SHALL sit beside the attribution when there is room and below the reply at compact widths or with a coarse pointer.

The controls SHALL keep their existing order, targets, labels, availability and reveal conditions.

#### Scenario: Hover over an incoming message

- **WHEN** the user hovers over an incoming message in the main Inbox conversation history with a fine pointer in a wide reader
- **THEN** the toolbar appears over the top edge of the message row and aligns with the right edge of the row
- **AND** no empty action row shows below the message, and no message moves

#### Scenario: Hover over an outgoing reply

- **WHEN** the user hovers over an outgoing reply in the main Inbox conversation history with a fine pointer in a wide reader
- **THEN** the toolbar appears at the same top-right position as for an incoming message
- **AND** the timestamp stays below the reply, and the message layout stays in place

#### Scenario: Move between messages

- **WHEN** the user moves the pointer from one message to the next message
- **THEN** only the hovered message shows its full toolbar, and the height of each message row stays the same

#### Scenario: First message in view

- **WHEN** the user hovers over the first message of the history or the first message below a day label
- **THEN** the full toolbar is visible inside the row and no header, day label or pane edge cuts it

#### Scenario: Open menu or starred message

- **WHEN** the More menu of a toolbar is open, an action is pending, or the message has a star
- **THEN** the toolbar or its star stays visible at the same top-right position after the pointer leaves the message
- **AND** a starred message at rest shows only its star, without a frame, and the pointer reaches the message above everywhere except on that star

#### Scenario: Open a message from the Inbox list

- **WHEN** the user opens a chat message from the Inbox list in a wide reader with a fine pointer, and points at that message
- **THEN** the message sits a small gap below the top of the history, and its full raised toolbar shows without covering the message text

#### Scenario: Message scrolled to the top edge

- **WHEN** the user scrolls a message so that its top edge is at the top of the history, and points at it or moves keyboard focus into it
- **THEN** the full toolbar shows inside the message row, the history does not scroll, and Show more opens and stays open

#### Scenario: Reach message actions at a narrow width

- **WHEN** the user tabs to an action in a narrow Inbox reader or uses a coarse pointer
- **THEN** main-history actions remain reachable in their inline slot and discussion actions remain reachable below the reply
- **AND** the actions stay clear of the text, and an open More menu keeps the action bar visible

#### Scenario: Reach the floating toolbar by keyboard

- **WHEN** the user moves keyboard focus into a message in a wide reader with a fine pointer
- **THEN** the floating toolbar of that message appears, and each control shows visible focus

### Requirement: Knowledge attachments open their exact messages

Open source message in the Knowledge file pane SHALL open the exact owning message in the shared Inbox reader in Knowledge. It SHALL use Inbox's message layout, context and file rows. It SHALL resolve the stored message and attachment pair within verified source and account access, independently of Inbox filters and attention rules.

#### Scenario: An earlier email shares the selected file

- **WHEN** the user opens the source message of a file from an earlier email in a thread with later replies
- **THEN** the reader expands that exact email and brings its attachment row into view
- **AND** it shows the file below that message and uses Inbox's normal thread disclosures and actions

#### Scenario: File in a Slack reply

- **WHEN** the user opens the source message of a file shared in a Slack thread reply outside the current Inbox view
- **THEN** the reader opens that exact reply in its native discussion and displays its file with the normal Slack arrangement
- **AND** Inbox list membership stays the same

#### Scenario: Retained origin without neighboring messages

- **WHEN** the selected attachment's exact origin is retained but its neighbors are unavailable
- **THEN** the reader displays the retained message and its file state with the applicable source status

#### Scenario: Stale or inaccessible origin

- **WHEN** the message or its attachment leaves the user's access before the reader loads
- **THEN** the reader shows the applicable unavailable state and does not open another message
- **AND** a result from the old account scope cannot reopen the pane

#### Scenario: Use the original file row

- **WHEN** the user opens the source message and selects the same attachment within the Inbox reader
- **THEN** the filename and file actions use the same behavior as in the normal Inbox reader
- **AND** Knowledge opening preserves the message's unread state

### Requirement: Knowledge opening preserves the conversation's read state

Opening or restoring a Knowledge attachment SHALL preserve Inbox read state. Explicit actions on a currently eligible message SHALL retain their existing eligibility and behavior.

#### Scenario: An unread email with an attachment

- **WHEN** the user opens the email's attachment from Knowledge
- **THEN** the message stays unread until the user makes an explicit read choice or opens it through Inbox's normal flow

### Requirement: The reader header has one layout for every source

The shared reader frame SHALL show the same two lines for every source, in Inbox, Knowledge, the Ask live thread pane and the Contact email pane.

The first line SHALL show the source logo, the source name and the account. The Messages reader SHALL show the conversation kind in the account's position. The end of the first line SHALL show, in this order and only where each exists: the date, the "Open in <source>" link, the conversation star, Expand and Close.

- The date SHALL be the selected record's date. For a chat conversation it SHALL be the date of the record that the reader opened. A record with no date SHALL show no date.
- The "Open in <source>" link SHALL be underlined text in the Small role. It SHALL show only when the open record has a stored source link. It SHALL open that link through the existing allowlisted external-open path. A failed open SHALL show the existing "Could not open <source>." message.
- While the header shows the link, the reader SHALL NOT show a second "Open in <source>" control for the same record below its body. A detail outside the shared frame SHALL keep its control.
- A host that offers no star or no Expand SHALL show none. The other items SHALL keep their order.

The second line SHALL show the title. A long title SHALL wrap and SHALL NOT hide the controls of the first line. The header SHALL use held data and SHALL make no provider read.

#### Scenario: Same order for mail, chat and a note
- **WHEN** the user opens a Gmail message, a Slack channel and an Apple Note in the Inbox reader in turn
- **THEN** each first line reads logo, source, account, then date, then the controls, and each second line is the title

#### Scenario: Source without a stored link
- **WHEN** a WhatsApp conversation, a Messages conversation or an Apple Calendar event opens
- **THEN** the first line shows no "Open in" link and the date stands directly before the star

#### Scenario: Link moves out of the body
- **WHEN** an Apple Note with a stored link opens in the Inbox reader
- **THEN** "Open in Apple Notes" shows underlined on the first line and no "Open in Apple Notes" button shows below the note

#### Scenario: Standalone detail keeps its button
- **WHEN** the same note opens as a standalone Content detail
- **THEN** its "Open in Apple Notes" button shows below the body as before

#### Scenario: Chat date
- **WHEN** a Slack conversation opens from an Inbox row
- **THEN** the first line shows the date of the opened record

#### Scenario: Expanded message of a thread
- **WHEN** the user expands another message of a mail thread
- **THEN** the header link still opens the selected message, and the expanded message keeps its own "Open in" control

#### Scenario: Open fails
- **WHEN** the user chooses "Open in Gmail" and the system refuses the link
- **THEN** Brief shows "Could not open Gmail." and the reader does not change

### Requirement: Eligible source messages for prioritized summaries

For each representative waiting message on the accepted Prioritized Inbox page, Brief SHALL measure the local plain-text body before truncation. Brief SHALL normalize line endings, trim each line and ignore blank lines. Only a single line over 120 Unicode code points or a body with multiple nonempty lines SHALL qualify.

#### Scenario: Missing body
- **WHEN** the held body is empty or unavailable
- **THEN** Brief keeps the existing source preview and sends no summary request

#### Scenario: Source length at the boundary
- **WHEN** three single-line bodies contain 119, 120 and 121 Unicode code points after trimming
- **THEN** only the 121-character body qualifies, at every window width

#### Scenario: Authored lines and display wrapping
- **WHEN** a short message contains two nonempty authored lines
- **THEN** it qualifies even when both lines together have fewer than 120 characters
- **WHEN** a short single line has surrounding blank lines or wraps in the window
- **THEN** Brief keeps its original subline without sparkles

#### Scenario: Other Inbox views
- **WHEN** a row appears in Standard, Starred, Done, For your information or Muted by rule
- **THEN** Brief neither requests nor displays a generated subline for that row

### Requirement: Background summary batches after prioritization

Brief SHALL publish prioritized rows independently of all summary preparation and provider calls. Brief SHALL group uncached eligible messages by assigned priority, including a separate Always batch when priority matching is active. Brief SHALL use the configured Assistant model and the current account and source authorization. Brief SHALL split a group only when a request limit requires it. Brief SHALL omit an empty batch.

#### Scenario: Slow model and two priorities
- **WHEN** an accepted page holds two eligible messages in one priority and one in a second priority
- **THEN** the original rows can be read and opened while the model is pending
- **AND** two requests are sufficient when the messages fit their respective batches
- **AND** each validated result updates only its corresponding message

#### Scenario: Failed or stale result
- **WHEN** the provider is unavailable, returns an invalid entry or omits a requested message
- **THEN** the affected row retains its source text and other valid entries can appear
- **WHEN** a row changes representative, its source changes or its account becomes inaccessible before completion
- **THEN** the old completion cannot update that row or restore inaccessible content

#### Scenario: Repeated page read
- **WHEN** the same eligible message and source version recur in the same session under the same authorized route
- **THEN** Brief coalesces pending work and reuses a valid cached summary while available

### Requirement: Original wording on demand

A completed subline SHALL show a single plain-text summary followed by a sparkles icon. On pointer hover or keyboard focus within the row, Brief SHALL show the representative message's original wording. Leaving hover and focus SHALL restore the generated line. The display update SHALL preserve selection, ordering, unread state and the row's existing actions.

#### Scenario: A response arrives during inspection
- **WHEN** the pointer or keyboard focus is on a row when its summary arrives
- **THEN** the reader continues to see the original wording until both hover and focus leave the row
- **AND** opening the row still opens the same source message

### Requirement: Fit generated summaries to the Inbox row

Inbox subline text SHALL use a 14 px font. Brief SHALL request complete detailed and compact wording together for each eligible row and show a complete version beside the sparkle without an ellipsis.

#### Scenario: The pane changes width

- **WHEN** the detailed wording exceeds the available text width
- **THEN** Brief shows the compact wording when available
- **AND** it wraps wording that still exceeds the available space
- **WHEN** the pane becomes wide enough for the detailed wording
- **THEN** Brief restores the detailed wording without another provider request

#### Scenario: Inspect the source wording

- **WHEN** a user hovers over a summary or focuses its row
- **THEN** the row SHALL show one line of source wording and keep its resting height
- **AND** opening the conversation SHALL give access to the full message

### Requirement: Retain and progressively deliver authorized summaries

The Inbox SHALL keep the summary of a visible waiting message across unrelated page updates when its source version and model remain current. It SHALL display each available summary batch while other batches are pending.

#### Scenario: New Inbox revision

- **WHEN** an unrelated source sync changes the page revision
- **THEN** the same authorized representative retains its wording and original-text inspection uses the current page

#### Scenario: Partial delivery

- **WHEN** one summary batch completes and another remains pending
- **THEN** Inbox displays the valid results immediately and keeps the other rows readable

#### Scenario: Source or authorization changes

- **WHEN** the message text changes or a representative leaves the authorized page
- **THEN** its old wording and pending results cannot restore it

#### Scenario: Reopen Inbox after a restart

- **WHEN** the first authorized waiting page contains a saved summary for the same representative, message text and summary model
- **THEN** Inbox SHALL display that wording with the page, including when other messages still need a summary
- **AND** the saved representative SHALL use no provider request

#### Scenario: Changed message or summary model

- **WHEN** the supplied message text or selected summary model changes
- **THEN** Brief SHALL request fresh wording for each affected eligible row
- **WHEN** only the message labels or priority group changes
- **THEN** Brief SHALL reuse the previously generated wording

### Requirement: Teams conversations are rows of the one Inbox list

Inbox SHALL list a Teams conversation as one row of the same list as each other source, in the Standard and Prioritized views and in Starred, Threads, Drafts and Sent. The list SHALL have one sort order and one set of page controls across all sources. Brief SHALL NOT show a separate Teams section. A Teams row SHALL show the same facts as a row of another messaging source: sender or conversation name, source mark, preview, time, unread state, message count, star and attachment mark. A Teams row SHALL open in the same reader as a Slack or WhatsApp conversation. Opening a row SHALL NOT change a read marker in Teams.

#### Scenario: Newest first across sources
- **WHEN** a Slack message arrived at 09:50, a Teams message at 09:15 and a Gmail message at 08:16, and the sort is Newest first
- **THEN** the three conversations are listed in that order in one list

#### Scenario: One pager
- **WHEN** 30 conversations of several sources, 6 of them from Teams, match the selection
- **THEN** the first page lists 25 conversations, the page controls state 30, and no second set of page controls is shown

#### Scenario: Teams rows load after the other rows
- **WHEN** Teams conversations become available while the list is displayed
- **THEN** the list keeps its height, and the new rows take their place in the sort order

#### Scenario: Open a Teams row
- **WHEN** the user opens a Teams conversation from the list
- **THEN** the shared conversation reader shows its history with the same background, header and composer placement as a Slack conversation
- **AND** Brief sends no read marker to Teams

#### Scenario: Mark a Teams conversation unread in Brief
- **WHEN** the user marks a Teams conversation unread from its row
- **THEN** Brief stores the choice locally, the row and the Unread count show it, and Teams is not changed

#### Scenario: A Teams message is deleted
- **WHEN** Teams reports that the newest message of a conversation was deleted
- **THEN** the row shows the newest remaining message, or leaves the list when no eligible message remains
