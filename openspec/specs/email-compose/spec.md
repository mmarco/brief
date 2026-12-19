# email-compose Specification

## Purpose

Lets the user write formatted email consistently across Gmail, Apple Mail and Outlook Mail, retain private editable preparation and version history, detect external edits before mutation, and save and send through the selected account without silently duplicating a send.

## Requirements

### Requirement: One composition experience across mail providers
Live held Gmail and Outlook Mail messages SHALL offer Reply, Reply all and Forward. Where they appear depends on the host:

- **Shared Inbox and Ask live reader:** the actions SHALL come from the reader's reply box (inbox-conversations, "The conversation reader ends with a reply box"). A Reply / Reply all / Forward choice in the box SHALL address the box's target message, which is the newest held message of the thread unless the user chose another. The per-message toolbar Reply SHALL make its message the box's target with Reply chosen and SHALL focus the box. No Reply, Reply all or Forward buttons SHALL appear below an expanded body in this reader.
- **Standalone live mail details:** Reply, Reply all and Forward SHALL stay below the expanded body and open the shared composer inline. The per-message toolbar Reply SHALL open that message's Reply composer inline and focus it, exactly as Reply below the body does; when that composer is already open, it SHALL focus it and open no second one.

Apple Mail's Reply, Reply all and Forward, its toolbar Reply and its reply box SHALL stay visible and disabled with their unavailable reason ("Apple Mail composition is unavailable until formatting and attachment validation passes.") until Apple Mail composition passes its validation, which remains pending in unify-email-compose. New message SHALL open a blank email at its own Inbox address. Standalone live details and Ask's live thread pane SHALL use the same actions; frozen Ask copies SHALL remain inert. Opening or focusing a composer SHALL NOT send. One logical draft SHALL have at most one active composer, surviving row collapse, virtualization, refresh and ordinary navigation through the existing leave guard.

The composer SHALL expose From, To, Cc, Bcc, Subject, formatted body, attachments, save state, Close, Discard and Send. Cc and Bcc SHALL disclose when used. Send SHALL be the only primary action. Command-Return SHALL invoke Send except during input-method composition; Escape SHALL close with the save/leave rules and retain the draft. Invalid addresses SHALL be marked and block Send; at least one valid To, Cc or Bcc recipient SHALL be required for Send, but a recipient-free draft SHALL be saveable.

Reply SHALL honor Reply-To, otherwise sender; replying to the From account's own message SHALL address its recipients, falling back to that account for self-only mail. Reply all SHALL also include other To and Cc recipients, removing duplicates and known own addresses without inventing recipients. Forward SHALL start with no To recipient and retain the original content and attachments unless explicitly removed. Reply/Reply all SHALL preserve native threading; Forward SHALL preserve its native forward semantics. Actual received/sent parents SHALL be distinguished from drafts.

From SHALL be fixed to the holding account for Reply, Reply all, Forward and Edit draft. New message SHALL prefer the selected eligible Inbox account, otherwise the first eligible account in stable displayed order, and list eligible accounts with provider labels. Changing From after preparation begins SHALL explicitly create a separate draft on the selected account, retaining the former draft under its existing account and save policy. Only verified account-owned sender addresses SHALL be used; send-as aliases remain outside this change.

#### Scenario: Equivalent replies across providers
- **WHEN** the user chooses Reply all on a held Gmail message and a held Outlook message, each addressed to the holding account and another recipient
- **THEN** each opens the same composer, excludes own addresses, keeps its holding From account and native reply thread, and makes no send request

#### Scenario: Stale or unavailable reply target
- **WHEN** the selected record was removed, its account is deleting, or the native parent cannot be resolved faithfully
- **THEN** the action reports that exact unavailable condition without opening a composer for a different message or silently sending an unthreaded new message

#### Scenario: One draft across hosts
- **WHEN** the same draft is opened from Inbox and a live Ask thread, or its message row unmounts and returns
- **THEN** the existing logical composer resumes with its latest private revision instead of creating another provider draft

#### Scenario: Toolbar Reply in a standalone detail
- **WHEN** the user activates the toolbar Reply on a held Gmail message opened from Search
- **THEN** that message's Reply composer opens inline with the cursor in the body, and no send request is made

#### Scenario: Toolbar Reply with its composer already open
- **WHEN** the message's Reply composer is already open and the user activates its toolbar Reply
- **THEN** the open composer takes focus and keeps its text, and no second composer or provider draft is created

#### Scenario: Toolbar Reply in the shared reader
- **WHEN** the user activates the toolbar Reply on an older message of a Gmail thread open in Inbox
- **THEN** the reader's reply box names that message as its target, Reply is chosen, the box takes focus, and no composer opens inside the message

#### Scenario: Apple Mail toolbar Reply
- **WHEN** Apple Mail composition is unavailable and the user reaches an Apple Mail message's toolbar Reply or the reader's reply box
- **THEN** both are disabled with the unavailable reason, and no IPC, provider or draft operation occurs

#### Scenario: New message and From change
- **WHEN** the user starts under an Outlook account and later changes From to an eligible Gmail account
- **THEN** the account and provider are explicit, the change creates separate preparation for Gmail, and no Outlook draft is silently moved or deleted

### Requirement: Formatted editing and provider-compatible bodies
The body SHALL default to formatted editing as the user types and offer an optional Markdown source view of the same document. Switching views SHALL retain supported structure and the current revision. Supported email formatting SHALL include paragraphs, headings, bold, italic, strike-through, ordered/unordered lists, block quotes, inline/fenced code, links and simple tables. Unsupported Markdown/MDX constructs SHALL produce a visible validation error and block provider save and Send while preserving the private source; they SHALL NOT execute code or be silently dropped.

Provider saves SHALL contain ordinary formatted email HTML and readable text where the provider interface supports it, never raw Markdown source, MDX, JSX or private editor metadata. Content conversion SHALL escape text, restrict links to safe email/web schemes and omit executable markup, remote images/resources, imports and expressions. Editing or previewing SHALL fetch no body-authored resource. Native serialization that changes markup SHALL be checked for equivalent visible content and formatting; byte-identical HTML is not required.

If the user opens a provider draft for a local copy, Brief SHALL apply the safe import and loss rules in the local-draft requirements. When the existing flow edits a formatted draft at the provider, Brief SHALL open it using its latest provider body, converted through the shared safe import policy, unless an unchanged provider revision matches Brief's private Markdown. Unsupported formatting, inline content or attachments SHALL be identified before any lossy replacement, and the original SHALL remain untouched at the provider until the user makes an explicit choice. The composer SHALL name, in plain words, what a conversion would lose and SHALL offer exactly three choices:

- **Convert this draft**: save Brief's converted version over the same provider draft, after a fresh check that the provider revision is still the one inspected.
- **Edit a separate copy**: leave the original draft untouched and continue in a new private draft on the same account. The copy keeps the original's reply target and threading when the draft's own In-Reply-To header names exactly one message Brief holds in that account and the draft's own thread. Otherwise the copy is a new message, and the composer says it will not be threaded.
- **Continue in the provider's own app**: open the draft there, leaving both the provider draft and Brief's private preparation unchanged.

Until the user chooses, edits SHALL be saved only privately and autosave and Send SHALL make no provider write. The waiting choice SHALL survive a composer close and an app restart. A provider revision that changed after inspection SHALL stop conversion and follow the external-change rules. Saving SHALL never silently flatten a rich draft to text.

#### Scenario: Markdown remains private
- **WHEN** the user types a bold phrase, list and named link and pauses
- **THEN** the provider app displays formatted content rather than Markdown punctuation, and the Markdown source remains only in Brief's private preparation

#### Scenario: Source and formatted views
- **WHEN** the user edits supported Markdown in source view and switches back
- **THEN** the formatted editor displays the same content, and both views participate in the same autosave revision

#### Scenario: Hostile or unsupported input
- **WHEN** a pasted draft includes scripts, remote images or an MDX expression
- **THEN** no code executes or resource loads, unsafe import content is made inert, and unsupported authored syntax blocks sending with the private text retained

#### Scenario: Lossy draft waits past autosave
- **WHEN** the user opens a provider draft whose formatting cannot round-trip, types, and waits longer than the autosave delay without choosing
- **THEN** the provider draft is unchanged, the edits are saved privately, Send is unavailable and the three choices remain offered with the named losses

#### Scenario: Consent converts the intended draft only
- **WHEN** the user chooses Convert this draft and the provider revision still matches the inspected one
- **THEN** exactly that provider draft is replaced with Brief's version, no other draft is created or changed, and autosave and Send resume

#### Scenario: Conversion after an external edit
- **WHEN** the user chooses Convert this draft but the provider draft changed after it was inspected
- **THEN** nothing is replaced, both versions are kept and the external-change choices are offered

#### Scenario: Separate copy keeps the reply
- **WHEN** the lossy draft is a reply whose In-Reply-To names exactly one held message, and the user chooses Edit a separate copy
- **THEN** the original provider draft stays untouched, and the new draft keeps the same account, reply target and threading

#### Scenario: Separate copy without a held parent
- **WHEN** the lossy draft's parent is not held, or more than one held message matches its In-Reply-To
- **THEN** the copy is a new message on the same account, the composer says it will not be threaded, and no other message is chosen as its parent

#### Scenario: Continue in the provider
- **WHEN** the user chooses to continue in Gmail
- **THEN** Gmail opens the draft, Brief writes nothing to it, and the choice remains available when the composer is reopened

### Requirement: Private durable preparation and truthful autosave
Brief SHALL durably retain account-owned, revisioned Markdown and preparation privately on this Mac, separately from imported source records. The local save status SHALL distinguish a locally saved revision from a provider-confirmed revision. For drafts that Brief edits at the provider, after two seconds without typing, an eligible draft SHALL autosave the whole current message through its provider, with one save in flight per logical draft and only the newest queued revision following it. Empty body and blank New-message subject SHALL retain the existing validation: preparation remains local and provider save/Send waits for those fields. Provider-specific size or capability limits SHALL be shown truthfully.

Close, navigation, Back/Forward and quit SHALL first flush private preparation. For drafts that Brief edits at the provider, these actions SHALL also flush eligible provider changes. A failure SHALL keep private text and offer Keep editing or Leave with the explicitly stated local/provider save state. Close SHALL retain the provider draft. For drafts that Brief edits at the provider, Discard SHALL identify whether it removes private preparation and/or a provider draft, follow that provider's deletion semantics, and revalidate the exact draft before mutation. A changed or ambiguous provider draft SHALL not be discarded implicitly. Offline editing SHALL remain durable locally. If an eligible provider save fails, show Not saved to the provider with Retry. Relaunch SHALL recover private preparation without replaying a Send.

#### Scenario: Latest revision wins within Brief
- **WHEN** revision 2 is saving while revisions 3 and 4 are typed
- **THEN** no overlapping save occurs, revision 4 follows revision 2, and a late acknowledgement of revision 2 cannot clear revision 4's dirty status

#### Scenario: Offline and restart
- **WHEN** a provider save fails offline and Brief restarts
- **THEN** the latest privately saved Markdown and fields recover, the status still distinguishes provider failure, and no message is sent

#### Scenario: Local persistence fails
- **WHEN** Brief cannot save private preparation or quit cannot settle its flush
- **THEN** it reports the unsaved revision and offers the leave guard instead of claiming Saved or silently dropping text

### Requirement: Detected external changes stop mutations
Before updating, discarding or dispatching a provider draft, Brief SHALL freshly verify the bound account, draft identity and provider revision against its last acknowledged snapshot, including recipients, subject, body, attachments and threading metadata. Missing, stale, ambiguous or unreadable evidence SHALL stop mutation. A detected external edit SHALL pause autosave and Send and preserve both versions. The user SHALL be offered Load provider version and Keep Brief version as separate draft; loading SHALL require confirmation when it replaces unsaved Brief edits. There SHALL be no implicit last-writer-wins merge.

Brief SHALL retain private version history of committed Brief preparation and the provider snapshots it observes before changing a provider draft. Where conditional mutation is verified, Brief SHALL use it. Otherwise it MAY update after a fresh revision/content check, under the user's explicit acceptance of the narrow check-to-mutation race (2026-10-18). An external edit occurring only inside that window may be overwritten without being captured in Brief's history; Brief SHALL NOT claim atomic protection or recovery of an unseen version. Detected changes and uncertain results SHALL still stop automatic mutation. Native replacement SHALL verify the candidate, recheck the predecessor and preserve recoverable originals in Trash; a detected edit or known open/ambiguous native composer SHALL retain both versions as conflict. Subjects, filenames and RFC Message-ID alone SHALL never authorize identity matching. Background validation SHALL never steal focus or drive native UI.

#### Scenario: Changed on another device
- **WHEN** a saved draft is changed in the provider app and Brief next autosaves or sends
- **THEN** the external version is not overwritten, both versions remain available and the composer asks the user to choose

#### Scenario: Provider draft disappeared
- **WHEN** a draft was sent or removed elsewhere
- **THEN** Brief reports it is no longer a draft, offers a separate new draft for private edits, and does not infer a successful Brief send from disappearance

#### Scenario: Detected native edit or uncertain native editor
- **WHEN** Mail has a known open composer with edits that cannot be read reliably, or a revision change is observed during replacement
- **THEN** Brief makes no destructive retirement, preserves both versions and blocks Send until the conflict is resolved

#### Scenario: Accepted narrow check-to-save race
- **WHEN** a provider lacks verified conditional mutation and an external edit occurs after the fresh check but before the mutation
- **THEN** Brief retains its known private versions and observed provider snapshots, may complete the mutation under the accepted race policy, and does not claim that an unseen external edit was captured or protected atomically

### Requirement: Apple Mail uses configured native accounts
Apple Mail composition SHALL use the accounts already configured in Mail and macOS Automation, with FDA remaining a separate local-read permission. Brief SHALL require no IMAP/SMTP configuration, additional password, private iCloud login or direct writes to Mail's databases/files. A denied Automation grant SHALL explain how to allow Brief to control Mail without treating FDA as sufficient or changing read access.

Background saves SHALL keep Mail compose windows hidden and SHALL NOT activate Mail or steal focus. A saved native draft SHALL be confirmed from Mail's actual stored content, not merely an outgoing scripting object's response. Rotating native message identities and a Mail restart SHALL not change Brief's logical draft identity. A stale or ghost outgoing object SHALL never be reused as proof of ownership or save success. All intended attachments SHALL be verified after body replacement; a failed reconstruction SHALL preserve the previous provider draft and private preparation.

Imported native drafts SHALL be editable in place only where identity, threading, all intended content and conflict protection are verified. Otherwise Brief SHALL retain Open in Apple Mail with an accurate limitation; an explicit editable copy SHALL preserve the original and say it is a separate draft. Unsupported native reply/forward fidelity SHALL block that operation with a specific reason rather than substituting a new unrelated message. Mail timeouts SHALL be bounded, preserve state and offer recovery; Brief SHALL NOT force-quit Mail or repeatedly retry a mutation automatically.

Native materialization SHALL pass both local supported-document validation and a real-Mail stored-MIME fidelity gate before capability enablement. Local RTF round-trip success SHALL NOT stand in for Mail accepting styled content. Under the user's explicit guarded-HTML decision, the deprecated outgoing HTML setter MAY be re-evaluated as a compatibility path only when the complete actual runtime/readback gate passes; successful assignment alone SHALL NOT establish support. Verification SHALL preserve text, named safe links, supported formatting and quotation structure as well as exact attachments; provider-added semantic quotation or silent plaintext flattening SHALL fail the gate and preserve the prior provider draft and private preparation. Native-only semantic comparison MAY normalize one exactly recognized generated Mail wrapper under the approved bounded structural rule, only after native display and sent-MIME verification establish equivalence. Raw MIME/revision evidence SHALL remain unchanged, authored nested quotes SHALL remain intact, and partial or unexpected wrappers SHALL fail closed. This exception SHALL NOT affect general source conversion or other providers.

#### Scenario: Local rich-text conversion without Mail acceptance
- **WHEN** local RTF serialization preserves formatting but Mail's styled-data transfer and stored MIME remain unverified
- **THEN** native compose remains capability-unavailable, local preparation remains recoverable, and neither conversion success nor a successful scripting response is reported as a provider save

#### Scenario: Native materialization changes quotation structure
- **WHEN** a native candidate adds a quotation around authored content or loses a supported structure
- **THEN** candidate verification fails unless only the precisely recognized and independently verified generated Mail wrapper differs, the acknowledged predecessor remains preserved on failure, and Brief does not enable an unverified operation or silently send a flattened alternative

#### Scenario: Exact generated wrapper with authored nested quote
- **WHEN** the native body has the complete recognized generated wrapper around an authored quote and named link
- **THEN** comparison may remove only that verified outer layer, retains the authored quote and link, preserves raw MIME/revision checks, and an unexpected attribute, sibling or partial signature blocks normalization

#### Scenario: Guarded native HTML runtime changes
- **WHEN** the native HTML setter is unavailable, silently does nothing, changes authored content or yields ambiguous save evidence
- **THEN** native capability does not pass its runtime gate, no provider save or send is claimed, and the prior acknowledged draft plus private preparation remain preserved without automatic retry

#### Scenario: Public native MIME import feasibility
- **WHEN** a standard MIME message is imported through public Mail operations as an alternative native candidate
- **THEN** import success alone does not enable composition: the implementation must prove exact owned draft/edit identity, complete body and attachment fidelity, safe background lifecycle and the existing conflict and sent-MIME gates, without direct store writes or a product UI automation dependency

#### Scenario: Background formatted update
- **WHEN** the user edits a Brief-owned Apple Mail draft with lists and an attachment
- **THEN** a background native save preserves its visible formatting and exact attachment bytes without showing a compose window, and a failed verification keeps the earlier saved draft

#### Scenario: Permission denied
- **WHEN** FDA is granted but Automation to Mail is denied
- **THEN** imported mail remains readable, composing explains the separate Automation requirement, and no save or send is reported successful

#### Scenario: Mail restarted
- **WHEN** Mail restarts between two saves
- **THEN** Brief re-resolves the account and acknowledged saved revision, rejects stale scripting handles and either saves a verified successor or reports conflict/unavailability

### Requirement: Outlook writing is separate from acquisition
Outlook Mail composition SHALL use the existing Microsoft sign-in account and Graph service for the user's own mailbox only. Enable sending SHALL explicitly request delegated draft-writing and sending permissions; refusing or requiring admin approval SHALL block writes while existing granted read access continues. Acquisition SHALL retain its GET-only guard. The write path SHALL be limited to the selected user's draft create/read/update/attachment/discard/send operations and native reply/reply-all/forward draft creation, and SHALL refuse any unrelated mailbox or mail-management mutation before the request leaves Brief.

#### Scenario: Read-only account enables sending
- **WHEN** an existing Outlook account chooses Enable sending and grants draft-write and send permissions
- **THEN** its existing identity, credential protection and import progress remain, and the shared composer can save an HTML draft and explicitly send it

#### Scenario: Tenant blocks writing
- **WHEN** the tenant requires administrator approval for Outlook writing
- **THEN** writing shows Needs admin approval with its scoped approval/retry actions, read acquisition keeps its prior grant, and Brief performs no automatic consent retries

### Requirement: Explicit send starts immediately and records durable outcomes
Send SHALL immediately save and verify the exact revision without a countdown or Undo Send. Brief SHALL bind the immutable revision, account, recipients, rendered content and attachments durably. It SHALL revalidate provider state before one authorized dispatch. Reload SHALL NOT duplicate dispatch. Startup recovery SHALL NOT resume a send automatically.

An ordinary Quit (app menu, Command-Q or Dock) SHALL preserve pending sends on every enabled account. Brief SHALL keep the composer open and explain that it will quit after sending. It SHALL finish verification, dispatch eligible sends once and wait a bounded time for the result. An uncertain dispatch at timeout SHALL be recorded as Outcome unknown before quitting and never retried automatically.

A crash, a force quit, a lost process or an account Disconnect before dispatch SHALL leave the draft unsent. Recovery SHALL NOT dispatch it later.

Outcomes SHALL distinguish Not sent, Accepted by provider, Sent confirmed and Outcome unknown. Mail or HTTP request acceptance SHALL never be represented as recipient delivery. Confirmed Sent SHALL require exact provider evidence; a vanished draft alone SHALL not prove send success. Unknown dispatch SHALL never retry automatically, including on authentication refresh, throttling, restart or reconnect. Check again SHALL perform reads only. An explicit retry after an unresolved outcome SHALL explain duplicate risk and record a new authorization. A partial failure SHALL retain its evidence and files until resolved or explicitly removed by account lifecycle.

Only acquisition of a verified provider message SHALL create ordinary Sent/Content evidence. Private attempts or optimistic copies SHALL not enter Inbox, Search, Contacts or Ask. For an accepted Gmail send, the outcome check SHALL first look for the acquired exact Sent message. If acquisition has none yet, the check SHALL read that one message directly from Gmail by the message ID that the send returned. That read SHALL confirm the send only when Gmail returns the same message ID, and its labels include `SENT` and do not include `DRAFT`. The read SHALL NOT compare the `Message-ID` header, because a sent message can carry another header than its draft. Any other result, including a failed read, SHALL keep the accepted status. The direct read SHALL confirm the status only: it SHALL store no Sent/Content record. An attempt with an unknown outcome SHALL get no direct read.

#### Scenario: Undo or edit before dispatch
- **WHEN** the user selects Send and provider verification is still in progress
- **THEN** Brief offers no Undo Send and later edits cannot change the bound revision

#### Scenario: Immediate preparation in every composer
- **WHEN** the user selects Send for new mail, a reply, Reply All, a forward or a resumed draft
- **THEN** preparation starts immediately and dispatch proceeds once verification succeeds

#### Scenario: Normal Quit during the countdown
- **WHEN** the user quits normally within the former three-second window
- **THEN** Brief waits only for pending work and never waits for a countdown to expire

#### Scenario: Normal Quit during preparation
- **WHEN** the user quits normally while Brief verifies an eligible send
- **THEN** Brief waits for one dispatch and records its outcome within the quit bound

#### Scenario: Undo while quitting
- **WHEN** Brief shows pending-send progress while quitting
- **THEN** no Undo Send action is available and quitting cannot authorize a second send

#### Scenario: Restart with an old countdown
- **WHEN** recovery finds a previous version’s pending countdown before dispatch
- **THEN** the draft remains unsent until a fresh explicit Send

#### Scenario: Send clicked as quit begins
- **WHEN** the user's Send reaches Brief before a normal Quit starts draining pending sends
- **THEN** it is treated as a pending send, and is dispatched once before Brief quits

#### Scenario: Send after the drain began
- **WHEN** a Send reaches Brief after the quit drain has begun
- **THEN** nothing is dispatched, the draft records Not sent with the quitting reason, and that status is still shown when the draft is reopened after relaunch

#### Scenario: Slow result at quit
- **WHEN** a dispatch made at quit returns no result within the bound
- **THEN** the attempt is recorded as Outcome unknown, Brief quits, and the next launch shows Outcome unknown with Check again and no automatic send

#### Scenario: Crash or Disconnect during the countdown
- **WHEN** Brief recovers a legacy countdown interrupted by a crash or account disconnect
- **THEN** recovery does not dispatch the attempt even if the account reconnects

#### Scenario: Crash or disconnect before dispatch
- **WHEN** Brief is force-quit or crashes, or the account is disconnected before dispatch starts
- **THEN** no dispatch is made then or on the next launch, and the draft remains unsent

#### Scenario: Lost send response
- **WHEN** the provider may have accepted a send before a timeout
- **THEN** Brief records Outcome unknown, does not resend and offers a read-only Check again

#### Scenario: Missing draft is not Sent
- **WHEN** a send's outcome is unknown and a later check finds the provider draft gone but no matching sent message
- **THEN** the outcome stays unknown, and Sent confirmed appears only after exact matching sent-message evidence is acquired

#### Scenario: Accepted Gmail send confirmed by a direct read
- **WHEN** Gmail accepts a send, acquisition has not stored the Sent message yet, and a direct read of the returned message ID shows the same ID with the `SENT` label and no `DRAFT` label
- **THEN** Brief records Sent confirmed and stores no Sent record; the Sent record appears only after acquisition stores it

#### Scenario: Direct read without exact proof
- **WHEN** the direct read finds no message, a different message ID, a `DRAFT` label or no `SENT` label, or the read fails
- **THEN** the send stays Accepted by provider, is never recorded as Not sent, and a failed read leaves a log line without provider text, recipients, subject or body

#### Scenario: Accepted is not delivered
- **WHEN** Outlook returns acceptance or Mail accepts a send command without exact sent-message evidence
- **THEN** Brief reports Accepted by provider, does not claim recipient delivery, and waits for provider evidence before reporting Sent confirmed

#### Scenario: Restart during dispatch
- **WHEN** Brief exits after dispatch starts but before the result is recorded
- **THEN** restart recovers the attempt as uncertain and never issues a second send by itself

### Requirement: Attachments and account lifecycle remain owned
File selection SHALL occur in main and the renderer SHALL receive only opaque IDs and safe metadata. Selected files SHALL become verified private copies bound to account, logical draft and revision. Forwarded/provider attachments SHALL retain their exact content unless explicitly removed; an unavailable part SHALL block any replacement requiring its bytes. A missing remote-only Apple Mail file SHALL ask the user to download it in Mail and retry rather than silently omit it. Provider size limits SHALL be checked before dispatch, including encoding overhead where relevant. Removal from the editor SHALL not release files held by an unresolved send attempt.

Disconnect SHALL fence pending work by account generation, cancel unstarted sends and settle owned processes before releasing credentials or files. Keep SHALL preserve private preparation and unresolved attempt evidence locally with writing disabled; Delete SHALL remove account-owned private preparation/files/attempts after quiescence, without deleting provider drafts merely because Brief's local data is removed. Another account SHALL remain unaffected. Private draft status reads SHALL use bounded paging independent of Search readiness.

#### Scenario: Missing forwarded file
- **WHEN** a replacement would need an attachment whose verified bytes are unavailable
- **THEN** the save is blocked with the file's limitation, and the previous provider draft is retained intact

#### Scenario: Remove file after uncertain send
- **WHEN** the editor removes an attachment while an earlier immutable attempt remains unresolved
- **THEN** the current draft changes but the earlier attempt's file lease and evidence remain

#### Scenario: Disconnect one account
- **WHEN** one account is disconnected while its save or send is in flight
- **THEN** unstarted sends are cancelled, late completions cannot republish or reactivate it, Keep/Delete follows its private-work policy and other accounts keep working

### Requirement: Compose remains a user-only write boundary
Only explicit user preparation and its autosave SHALL create or change drafts; only explicit Send SHALL dispatch. Ask/MCP SHALL gain no write tool and model text SHALL not open, fill or send a composer. Private Markdown, attempts and draft-file jobs SHALL not become source records, retrieval results, Contacts or frozen Ask evidence. Personal, work and ambiguous contexts SHALL follow identical compose rules. Diagnostics SHALL contain fixed codes and origins, never message bodies, recipient lists, filenames or credentials. Body content and credentials SHALL not appear in process arguments.

Development fixtures for all three providers SHALL exercise save/conflict/send/recovery without real provider writes, native Mail activation or permission prompts. Real-account draft checks SHALL be explicitly enabled, use unique owned test subjects, record aggregate evidence, never send, and clean up only their own drafts. A real send check SHALL require separate explicit user authorization.

#### Scenario: Ask suggests a reply
- **WHEN** Ask returns suggested reply text
- **THEN** no composer is filled, no draft is saved and no send is invoked

#### Scenario: Fixtures and indexing unavailable
- **WHEN** each provider fixture runs while Search is unavailable
- **THEN** local preparation and compose flows work from committed state, fixture sends reach no provider, and no private preparation enters Search or Ask

#### Scenario: Draft-only real validation
- **WHEN** an authorized native draft check runs
- **THEN** it creates/changes only uniquely identified owned drafts, sends nothing, removes its active test drafts afterward and verifies pre-existing drafts remain

### Requirement: Recipient fields edit addresses as chips with suggestions

Every mail composer SHALL edit To, Cc and Bcc as recipient fields. This covers the shared reader's reply box, the inline reply in standalone details, the Inbox compose pane and the Contact reply box.

A recipient field SHALL show each address as a chip. The chip shows the display name when one is known in that composer (from a "Name <address>" entry, a chosen suggestion, or the reply preview), and otherwise the address. Computed reply recipients SHALL stay bare addresses in the draft text, so an untouched draft does not change by being displayed. The chip has a remove control whose accessible name names the recipient. The field SHALL turn typed text into a chip on Enter, comma, semicolon, Tab or leaving the field. A pasted list SHALL become one chip per entry, with "Name <address>" entries kept. Backspace in an empty field SHALL remove the last chip. An entry that is not an email address SHALL stay as a chip marked invalid, with an accessible reason. It SHALL block Send, as the existing invalid-address rule does, and it SHALL NOT be dropped. A duplicate address in the same field SHALL NOT add a second chip. Chips SHALL keep the draft's existing field text format, so saving, conflict checks and sending are unchanged.

From and To SHALL always be visible. Cc and Bcc SHALL each have a control that shows its row. A row SHALL be shown at once when the draft already has addresses in it. A row emptied by the user SHALL stay shown until the composer closes.

Typing 2 or more characters in a recipient field SHALL list up to 8 suggestions that match the typed text in a name or address. Suggestions SHALL come only from email identities Brief already holds locally: contact cards and the senders and recipients of held mail. Persons SHALL rank above services, and then exact prefix matches above other matches. Addresses already in the draft's To, Cc or Bcc SHALL be left out. Up, Down, Enter and Escape SHALL move through the list, choose a suggestion and close the list, and pointer choice SHALL work too. Choosing a suggestion SHALL add its chip with the display name. Suggestions SHALL make no provider request and no network request. A failed suggestion read SHALL leave typing and chips working, with no list.

#### Scenario: Add a recipient from suggestions
- **WHEN** the user types "ana" in To and chooses "Ana Ruiz · ana@northwind.example" from the list
- **THEN** To shows an "Ana Ruiz" chip, the draft's To holds that address, and no network request was made for the suggestion

#### Scenario: Paste a list
- **WHEN** the user pastes "Ana Ruiz <ana@northwind.example>, ben@y.example; not-an-address" into Cc
- **THEN** Cc shows three chips: "Ana Ruiz", "ben@y.example" and an invalid "not-an-address" chip, and Send is unavailable until the invalid chip is removed or fixed

#### Scenario: Remove recipients
- **WHEN** the user clicks the remove control on one chip, then presses Backspace in the empty To field
- **THEN** both chips are gone and the draft saves the shorter list under the usual autosave rules

#### Scenario: Cc and Bcc rows
- **WHEN** a draft has no copies and the user activates the Bcc control
- **THEN** the Bcc row appears with focus in it, and Cc stays hidden until its own control is used or the draft gets a Cc address

#### Scenario: Suggestions unavailable
- **WHEN** the suggestion read fails
- **THEN** the user can still type addresses and make chips, and no list or error dialog blocks the field

### Requirement: Quoted reply content stays editable

New Reply and Reply all drafts SHALL replace unsupported quoted elements with visible text placeholders before formatted editing starts. Safe text, supported formatting, order and nested quotes SHALL remain. Conversion SHALL affect private preparation only. It SHALL NOT change the original message, recipients, account, threading or attachments. The draft SHALL show that quoted content was simplified.

#### Scenario: Image between paragraphs

- **WHEN** a held message contains text, an image with the label "Company logo", and more text
- **THEN** Reply opens in formatted mode with both text passages and an "Image omitted: Company logo" placeholder in order
- **AND** the user can type before and after the quote without a parser error or hidden draft

#### Scenario: Reply all across providers and hosts

- **WHEN** the user starts Reply all to that message through an enabled Gmail or Outlook account in any shared composer host
- **THEN** the same placeholders appear and the existing account, recipient and thread rules apply
- **AND** Apple Mail composition stays subject to its existing availability gate

#### Scenario: Other unsupported structures

- **WHEN** a quote contains task-list state, unsupported containers, expressions or unsafe link destinations
- **THEN** visible placeholders identify the omitted content or formatting without executing it
- **AND** safely separable child text and supported siblings remain in their original order

#### Scenario: Supported quotes and literal code

- **WHEN** a quote contains only supported formatting, or image-like and executable-looking strings inside code
- **THEN** its visible text and supported structure remain equivalent and literal code stays literal
- **AND** no simplification notice appears unless an unsupported element outside code was replaced

#### Scenario: Malformed source markup

- **WHEN** quoted source cannot be parsed structurally within the supported input limits
- **THEN** the draft shows a visible formatting placeholder and the complete quoted source as inert text
- **AND** the user's reply remains editable without source markup becoming executable or a resource request

#### Scenario: Unavailable or excessive source

- **WHEN** the exact parent body is unavailable, changes during preparation, or exceeds the supported processing limits
- **THEN** preparation reports the unavailable condition without inventing a quote, truncating it or opening a different reply target
- **AND** no provider write or Send occurs

### Requirement: Quote placeholders are ordinary inert draft content

Placeholders SHALL be readable, editable text in both editor views and outgoing HTML and text. They SHALL NOT be images, links, executable markup or hidden editor metadata. Image labels SHALL use bounded inert alt text or a generic label. Conversion and viewing SHALL fetch no resource. Saving and reopening SHALL retain the reviewed text without restoring omitted markup.

#### Scenario: Missing or hostile image label

- **WHEN** an image has no useful alt text, or its alt text contains markup, control characters or excessive text
- **THEN** the placeholder uses a generic label or bounded readable text
- **AND** it creates no image, link, control or executable node

#### Scenario: Remote and local resources

- **WHEN** quoted images refer to HTTPS, CID, data, file or other resource destinations
- **THEN** preparation and editing make no fetch, file lookup, attachment grant or upload
- **AND** image URLs do not become placeholder links or resource attributes

#### Scenario: Save, reopen and view changes

- **WHEN** the user edits a reply with placeholders, switches views, closes it and reopens its saved preparation
- **THEN** the same edited text and placeholders remain without duplication or restoration of omitted markup
- **AND** ordinary save states, revision fencing and conflict detection still apply

#### Scenario: Explicit Send after review

- **WHEN** the user explicitly sends an eligible reply with placeholders
- **THEN** its HTML and readable text contain the reviewed placeholder text and surrounding content
- **AND** it sends once under the existing authorization and immediate send rules

#### Scenario: User edits a placeholder

- **WHEN** the user edits or removes placeholder text
- **THEN** the draft retains that edit under ordinary autosave rules and does not recreate the placeholder

### Requirement: Editor parse failures retain an editable document

If formatted parsing fails, the composer SHALL expose an editable source view with the complete current draft and a readable error. It SHALL preserve unsaved text and the current revision. Unsupported authored markup SHALL still block provider save and Send. Rich mode SHALL become usable after correction. Restored drafts SHALL NOT be silently converted based only on blockquote syntax.

#### Scenario: Unsupported paste after reply typing

- **WHEN** the user types a reply and then pastes unsupported markup or introduces it in source mode
- **THEN** the full current draft remains reachable and editable in source mode
- **AND** the composer preserves the authored text and shows why provider save and Send are blocked

#### Scenario: Failed switch back to formatted mode

- **WHEN** the user requests formatted mode while source contains an unsupported image
- **THEN** the source editor stays available with the exact current text instead of leaving only a parser-error panel

#### Scenario: Correct and recover

- **WHEN** the user removes or corrects the unsupported source and returns to formatted mode
- **THEN** the supported draft appears with the latest edits and no stale parser error
- **AND** provider save and Send use the existing eligibility rules

#### Scenario: Existing or provider-authored draft

- **WHEN** an existing private draft contains unsupported markup, or the user opens a lossy provider draft
- **THEN** its source stays editable without automatic quote conversion or loss of authored content
- **AND** the existing explicit choices for a lossy provider draft remain necessary before provider replacement

### Requirement: Accepted sends are checked soon after the send

After a provider accepts an email send, Brief SHALL check for the sent confirmation without a user action at about 1, 3, 8, 20 and 60 seconds after the acceptance. Brief SHALL stop the checks when the attempt is no longer in the accepted state (an accepted attempt can only become sent confirmed), when the account is disabled or disconnected, and at quit. A check that finds no proof yet SHALL NOT end the schedule. Each check SHALL use the provider's existing outcome check and SHALL perform reads only. For Gmail, each check SHALL first request acquisition for that account. The confirmation SHALL then come from the acquired exact Sent message or, when acquisition has none yet, from the direct read of that message that "Explicit send starts immediately and records durable outcomes" defines. The direct read SHALL NOT wait for or start acquisition, so a compose session that holds the account's acquisition SHALL NOT delay the confirmation. The composer SHALL show the accepted status until a check confirms the send, and SHALL keep Check again available. A scheduled check SHALL NOT send, save or discard anything.

#### Scenario: Outlook send confirmed without a user action
- **WHEN** Outlook Mail accepts a send and the message is in Sent Items a few seconds later
- **THEN** a scheduled check confirms the send, the composer closes and Brief shows "Message sent"

#### Scenario: Gmail send confirmed while a composer holds acquisition
- **WHEN** Gmail accepts a send while a composer of the same account holds its acquisition, and Gmail lists the message in Sent a few seconds later
- **THEN** a scheduled check confirms the send from the direct read, the composer closes and Brief shows "Message sent", and the Sent record follows at the account's next sync

#### Scenario: Gmail proof arrives after the first sync
- **WHEN** Gmail accepts a send, and neither the first sync after it nor the direct read at the first check shows the exact Sent message
- **THEN** a later scheduled check requests acquisition again, reads the message again, and confirms the send when either proof shows it

#### Scenario: No proof within the schedule
- **WHEN** no check confirms the send within the schedule
- **THEN** the composer still shows the accepted status with Check again, and never shows that the message is sent

#### Scenario: Account disconnected during the schedule
- **WHEN** the user disconnects the account before the schedule ends
- **THEN** Brief makes no more scheduled checks for that account

### Requirement: New emails and imported copies save in Brief
Brief SHALL open New message with blank recipients, subject and body. Brief SHALL save new emails and imported provider copies in private preparation. It SHALL show Saved in Brief after a successful local save. The save, leave and discard actions for these drafts SHALL leave provider drafts untouched.

#### Scenario: New message opens with provider drafts present
- **WHEN** the user selects New message and the account already has provider drafts
- **THEN** Brief opens a blank email and leaves the provider drafts untouched
- **AND** editing, closing, reopening and discarding that email affect only its local draft

#### Scenario: Local copy survives loss of connection
- **WHEN** the user edits an imported copy offline and restarts Brief after the local save
- **THEN** Brief shows the saved fields, body and files, and displays Saved in Brief

### Requirement: Opening a provider draft in Inbox makes one local copy
Brief SHALL copy a supported provider draft only when the user opens it for editing from Inbox Drafts. The import SHALL read the exact draft for the selected account. It SHALL copy the supported fields, body and attachments. Reopening SHALL resume the same active copy. The provider original SHALL remain untouched.

#### Scenario: The original changes after import
- **WHEN** the user edits the copy and later changes or removes the original in the provider
- **THEN** Brief reopens the saved local revision and leaves the provider state as it found it

#### Scenario: Import cannot read the exact draft
- **WHEN** the provider draft cannot be verified or read
- **THEN** Brief explains the failure and leaves the import available to retry if the draft is still available
- **AND** the failed import does not appear as a completed local copy

#### Scenario: An imported copy would lose content
- **WHEN** safe import would lose formatting, inline content or attachments
- **THEN** Brief identifies the loss before letting the user accept the copy, and offers to open the original at the provider

#### Scenario: An imported reply lacks verified threading
- **WHEN** Brief cannot verify the thread target of a provider reply draft
- **THEN** Brief explains the limitation and offers to open the original at the provider

### Requirement: Explicit Send submits the local revision
Send SHALL bind the saved local revision, account, recipients and attachments immediately. If the provider needs a draft for Send, Brief SHALL prepare and verify a separate draft after binding. The original provider draft SHALL stay untouched.

#### Scenario: Undo for a local draft
- **WHEN** the user sends a local draft
- **THEN** Brief starts verification without an Undo Send window and preserves the original provider draft

#### Scenario: Local verification fails
- **WHEN** Brief cannot verify the local revision before provider preparation
- **THEN** the copy remains in Brief, and no provider draft or message is created or changed

#### Scenario: Send an edited provider copy
- **WHEN** the user chooses Send
- **THEN** Brief sends the saved copy once through its account, leaves the original untouched and reports the observed outcome

#### Scenario: New email opens its conversation after Send
- **WHEN** the user sends from New message and Brief has the confirmed message in the account's conversation
- **THEN** Brief opens the ordinary mail conversation detail at the sent message under the shared New message navigation rules

#### Scenario: Send preparation or dispatch cannot be confirmed
- **WHEN** the account is unavailable or the provider fails to confirm preparation or dispatch
- **THEN** Brief keeps the saved revision and reports the appropriate unavailable, Not sent or Outcome unknown state
- **AND** an uncertain send follows the existing explicit recovery rules

### Requirement: Outlook draft read-back verifies the authorized message

Before dispatch, Brief SHALL verify the selected Outlook mailbox, recipients, subject, exact formatting and attachment bytes. For a draft staged for a local Send, Brief SHALL verify the content, thread evidence and attachment identities on the page immediately before the conditional send.

#### Scenario: Outlook wraps a local draft before sending

- **WHEN** Outlook returns the authorized body with only its generated wrapper and omits the sender in the verified mailbox
- **THEN** Brief can complete the explicit send and its usual conversation handoff

#### Scenario: Outlook includes storage overhead in attachment metadata

- **WHEN** the metadata size includes storage overhead and the downloaded attachment bytes match the authorized file
- **THEN** Brief uses the downloaded bytes to verify the size

#### Scenario: Outlook changes the authorized content

- **WHEN** Outlook returns a different explicit sender, changed body formatting or different attachment bytes
- **THEN** Brief stops before dispatch and keeps the local draft

#### Scenario: Outlook changes only the staged revision token

- **WHEN** the final read returns a new revision token and the verified staged content still matches
- **THEN** Brief uses that token to dispatch once

### Requirement: Compose keeps and verifies private attachments

Brief SHALL preserve the save policy after an attachment edit. Brief SHALL verify eligible attachments from its Windows private file store when the path exceeds the legacy path limit. The existing containment and file identity checks SHALL apply.

#### Scenario: The user changes attachments on a local draft

- **WHEN** the user adds or removes a file from a draft saved in Brief
- **THEN** Brief keeps the change locally and does not schedule a provider save

#### Scenario: A valid attachment is stored at a long path

- **WHEN** the user sends a draft with a selected file whose intact private copy is at a Windows path longer than 260 characters
- **THEN** Brief verifies the copy and includes it in the authorized send

### Requirement: iCloud draft verification preserves the approved message

Brief SHALL treat a single exact outer `<html><body>` and `</body></html>` pair added by iCloud as equivalent to the approved HTML it encloses. Brief SHALL preserve the checks for the account, sender, recipients, subject, inner HTML, plain text, files, thread and provider revision.

#### Scenario: iCloud adds only the known wrapper

- **WHEN** the user sends a new plain or formatted email and iCloud adds only the known wrapper
- **THEN** Brief dispatches the approved message once if all other checks pass
- **AND** any attachments retain their approved names, types and bytes

#### Scenario: The draft differs from the approved message

- **WHEN** the saved copy differs in an approved field or contains additional markup, wrapper attributes or a second wrapper
- **THEN** Brief stops before dispatch and retains the local draft

#### Scenario: The final check cannot verify the draft

- **WHEN** account access is denied, the draft is unavailable or its revision changes before dispatch
- **THEN** Brief does not dispatch the message

#### Scenario: The provider confirms the send

- **WHEN** iCloud Sent contains the exact Message-ID of the dispatched draft
- **THEN** Brief can report the send as confirmed

#### Scenario: Confirmation is missing

- **WHEN** Brief cannot match the exact Message-ID after dispatch
- **THEN** Brief leaves the outcome unconfirmed even if the subject and recipients match
- **AND** Brief never automatically sends the message again, including after restart

### Requirement: Mail stays available during the leave decision

Brief SHALL keep the active mail editor available through the save and leave decision in every editable placement. This includes Inbox, New message, Contacts, standalone details and live Ask readers. Brief SHALL retain the draft's existing local or provider save policy. Navigation SHALL NOT initiate or repeat a send.

#### Scenario: A failed reply save precedes New message

- **WHEN** Gmail refuses a reply save and the user opens New message
- **THEN** Brief shows the unsaved changes warning before it replaces the reader
- **AND** Keep editing retains the reply, recipients, subject, attachments and save status for further edits

#### Scenario: Leave with a private copy

- **WHEN** the user chooses Leave anyway after a provider save failure with a successful private save
- **THEN** Brief opens the requested destination once and retains the local copy for recovery
- **AND** Brief makes no claim that the provider saved the draft

#### Scenario: Local mail and uncertain delivery

- **WHEN** the user leaves a locally saved new email or a message with an uncertain send outcome
- **THEN** Brief preserves the existing local draft or recovery state without creating a provider draft or retrying delivery
