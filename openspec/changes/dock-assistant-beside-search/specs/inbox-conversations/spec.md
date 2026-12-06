## MODIFIED Requirements

### Requirement: Chat discussions belong to individual originals
Inbox chat readers SHALL show chronological conversation context and attach each supported native discussion to its exact original. Each Slack original with held replies SHALL have its own operable reply summary. It SHALL open the shared Thread pane in the reader area for that original only, with the source reply composer. In Inbox at every width, Thread SHALL replace the channel content within the same reader column. Its Back control SHALL name the channel. The view SHALL show the original once, reply count, ordered held replies and thread composer. Channel and Thread SHALL never appear as adjacent message panes. The Assistant dock SHALL keep its own column when space permits. Close or Escape SHALL return to the same reader, exact target, reading position and surviving trigger. Counts SHALL distinguish held replies from provider-reported or unknown coverage. An attention target inside a reply SHALL automatically reveal the correct discussion and anchor the exact reply, even when it is outside the first reply window. Opening or closing another discussion SHALL not retarget the selected Inbox record. Slack broadcast appearances SHALL retain native identity without being duplicated within the same discussion.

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

### Requirement: The conversation reader ends with a reply box

The shared live conversation reader SHALL retain the following tray presentation in Ask’s live reader. In Inbox, the source-specific presentation below SHALL supersede the bottom opener, tray geometry, chip and tray-only focus/collapse gestures. Draft, target, readiness, error, recovery and dispatch rules apply to both hosts. Ask’s live reader SHALL show a collapsed reply opener at the reader bottom for each live email thread or Slack, WhatsApp and iMessage conversation with an eligible composer. Explicit Reply SHALL expand the existing source composer upward within the reader. The header SHALL remain fixed. The tray SHALL grow to a bounded height and then scroll its editor. Frozen Ask copies, deleted conversations, unavailable conversation history and records outside these sources SHALL show no reply tray. If readable history has no eligible composer, the reader footer SHALL show its source-specific reason outside a tray, without an enabled blue opener or Send. If the source still permits local drafts, those drafts SHALL retain their existing editing and save rules despite an unavailable send path. The box SHALL use the composer controls of its source (composer-controls) and the source's existing explicit writer for Send; the box itself SHALL make no provider request.

An untouched box SHALL create no draft, no compose session, no provider draft and no file request. Focusing it SHALL not create one either. The first edit (typing, pasting, an attachment or a formatting control) SHALL start the source's draft with that edit. A conversation with a local chat draft or an active Brief email reply draft SHALL restore that draft with its own target and choice. The collapsed opener SHALL show Continue reply or a draft marker. Restoration SHALL NOT take focus. Opening and collapse SHALL NOT create a draft or count as a first edit. For mail this SHALL hold after a restart and after any time away, and the box SHALL open the most recently saved one, with its own target and choice. A draft that was sent or discarded SHALL not reopen. The box SHALL save and guard leaving through the same rules as the source's other composers, so a draft survives choosing another row and returns with its conversation. Choosing another row SHALL not discard or send anything.

**Inbox presentation.** In eligible email, the selected expanded message SHALL offer an outlined Reply, Reply all, Forward row immediately after its body. Activating an action SHALL place the existing editor at that row for the exact message and mode. The editable body SHALL grow with text up to the space remaining below the content, then scroll internally. Keep recipients, subject, toolbar, draft status and Send reachable. On short windows scroll the reader enough to expose the editor. Its dismiss control SHALL preserve recoverable work. In Slack the channel view SHALL expose its channel composer and Thread SHALL expose only its canonical thread composer. Thread replies SHALL have no channel-broadcast option. Other eligible chat sources SHALL use the inline conversation field with their supported actions and existing native reply semantics. In Inbox, any reference below to a collapsed opener or tray applies to the equivalent inline draft affordance or field. Thread focus SHALL reveal the Thread reader, and its field SHALL use “Reply in thread…” with the channel named in the heading.

**Email.** In the tray presentation the box SHALL show its target ("Reply to Ana Ruiz · Oct 28") and a chip with Reply, Reply all and Forward. The default target SHALL be the newest held message of the thread that is not a draft, and the default choice SHALL be Reply. The toolbar Reply on a message SHALL make that message the target with Reply chosen and focus the box. Changing the target or choice of an untouched box SHALL only relabel it. Changing the target or choice when the box holds text SHALL keep the current draft for its own target and choice and open the draft of the new target and choice, empty when there is none; nothing is moved between drafts. Addressing, From, threading, attachments, Undo and the other compose rules SHALL follow email-compose. The full composer fields (From, To, Cc, Bcc, Subject) SHALL be reachable from the box; the box MAY show them collapsed until used.

**Slack.** The box SHALL write to the conversation's draft, except that when the chosen target is a thread reply, the box SHALL start as a thread reply to that thread's canonical parent and show "Replying in thread". Reply on a message SHALL make the box a thread reply to that message's canonical parent, show "Replying in thread" with a control to return to the conversation, and focus it. Each target keeps its own draft under chat-local-drafts.

**WhatsApp.** The box SHALL write to the conversation's draft. Reply on a message SHALL add that exact message's removable quote to the box under whatsapp-sending and focus it, without overwriting saved text.

**iMessage.** The box SHALL write to the conversation's draft under imessage-sending. Reply in Messages on a message SHALL keep its native handoff and SHALL not change the box.

The tray SHALL use the compact presentation of the Contact reply box: no send preview, one line naming any outstanding send check, a message field that grows to a bounded height, the saved state and one primary control, Send. The history SHALL keep its reading position when the box grows, shrinks or collapses. Collapse SHALL retain the mounted composer, draft identity, ownership, staged files and pending operations. It SHALL NOT close a compose session, discard work or send. Save and send failures SHALL remain visible and reachable while collapsed. A blocking error SHALL prevent collapse until the editor can be safely hidden. Collapse SHALL return focus to the opener. A source message Reply SHALL reveal the tray before it applies its existing target and focus rules. Escape SHALL first respect popups and controls, then collapse an expanded tray without closing the reader. Keyboard focus SHALL reach the box from the history, and Command-Return in the box SHALL follow the source composer's Send rule.

#### Scenario: Opening creates nothing

- **WHEN** the user opens five Gmail threads and three Slack conversations from Inbox without typing
- **THEN** no local draft, compose session or provider draft exists for any of them

#### Scenario: Reply to the newest email

- **WHEN** the user opens a Gmail thread whose newest message is from Ana, types "Thanks!" in the box and activates Send
- **THEN** the reply goes to Ana in the native thread from the holding account, with the 5-second Undo of email-compose

#### Scenario: Change the box target with text

- **WHEN** the box holds text as a Reply to the newest message and the user activates the toolbar Reply on an older message
- **THEN** the text stays saved as the reply to the newest message, the box shows an empty reply to the older message, and choosing the newest message again returns the text

#### Scenario: Reply all from the chip

- **WHEN** the user chooses Reply all in an untouched box on a thread with three recipients
- **THEN** the box is relabelled Reply all, and the recipients follow the Reply all rule of email-compose once the user starts writing

#### Scenario: Slack thread reply from Inbox

- **WHEN** the user activates Reply on a Slack message in the Inbox reader
- **THEN** the Thread reader opens, its thread field takes focus, writes to the thread draft of that message's canonical parent, and Inbox stays open

#### Scenario: Slack thread reply row

- **WHEN** the user chooses an Inbox row whose target is a reply inside a Slack thread
- **THEN** the thread field writes to that thread's draft, and returning to the conversation is one control away

#### Scenario: WhatsApp quote from Inbox

- **WHEN** the user activates Reply on a WhatsApp message in the Inbox reader while the box holds saved text
- **THEN** the box keeps the text, shows the removable quote of that message and takes focus, and nothing is sent

#### Scenario: Email reply draft after a restart

- **WHEN** the user types a reply in the box of a Gmail thread, quits Brief, starts it the next day and opens the thread again
- **THEN** the inline draft affordance or restored editor identifies the saved reply and reveals the original draft with its target and choice, and no second draft is created

#### Scenario: Draft survives another row

- **WHEN** the user types in the box of a WhatsApp conversation, chooses another Inbox row, then chooses the first row again
- **THEN** the restored conversation field shows the saved original text and its draft status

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

- **WHEN** a pending send enters Undo, sending or Outcome unknown while the tray is collapsed
- **THEN** its actual state and permitted actions remain reachable, and collapse neither dispatches nor retries a send

#### Scenario: Message Reply reveals the right editor

- **WHEN** the user activates mail Reply, Slack thread Reply or WhatsApp quote Reply while the tray is collapsed
- **THEN** the tray opens before targeting and focus, and the source's exact target and draft guards remain in force

#### Scenario: Nested Escape takes priority

- **WHEN** Escape is pressed in a popup or a control that owns Escape inside the expanded tray
- **THEN** only that owner handles the press, and neither the tray nor the reader closes

### Requirement: Mail and chat use compact source-specific headers

The reader SHALL use one compact header with a prominent wrapping title, source, account and reachable pane controls. Mail SHALL use the selected message's sender, recipient summary, full-address disclosure and exact date. Chat SHALL use conversation facts and keep per-message attribution. The header SHALL use held data without extra provider reads or duplicate selected-message headers.

When the selected Gmail or Apple Mail message has a stored source link, Inbox SHALL show that link once, beside the source in the heading. The button SHALL show Open in Gmail or Open in Apple Mail and an external-link icon. Activation SHALL use the exact held message and account through the source-opening path. Other providers SHALL retain their own names and capabilities. Mail SHALL order its header in this way: the source and account with the expand and close controls; the subject with the star and the more-actions control; the history disclosure when other held messages exist; a thin rule; then the sender, the recipient summary with its details disclosure, and the date at the end. The selected body SHALL start 6 CSS pixels below that envelope. A plain-text body SHALL use a measure of at most 640 CSS pixels in the split reader. The controls SHALL keep their behavior, availability and accessible names.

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
- **THEN** one compact disclosure between the subject and the envelope names those messages as earlier, later or other from their held order with their count, it is collapsed, the selected email's exact-message actions appear beside the main title, and no selected-message action band or collapsed subject summaries appear above its body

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
- **THEN** the header reads source and account, subject, "2 earlier messages", a rule, then the sender, "to me" with its disclosure and the time; the body starts 6 CSS pixels below the envelope; and its lines are at most 640 CSS pixels wide

#### Scenario: Disclosure does not load bodies

- **WHEN** the history disclosure is collapsed or the user opens it
- **THEN** no body, attachment or grant of another message is read until the user expands that message
