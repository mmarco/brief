# contact-conversation Specification

## Purpose

How a Contact's page presents everything between the user and that Contact as one conversation across every source. It also covers the Contact page's header, its rail (Ask about the Contact by default, Contact details after Edit) and where the reply box sits. A record's Reply still opens its existing source composer; the page's reply box (contact-reply) writes through the existing composers.

## Requirements

### Requirement: The Contact page has a header, a conversation and a rail
The Contact page SHALL show, in this order:
- **A header** with:
  - the round avatar and the name. The avatar SHALL show the Contact's photo, else initials for a Contact with an approved or user-given name, else a person mark;
  - one meta line. For a Contact with an approved or user-given name, it SHALL name, in order and when known:
    - the relationship the user set;
    - the organization from the Contact's own address-book cards;
    - the last interaction.

    For a Contact without one, the line SHALL begin "No name yet", followed by the number of held name suggestions when there are any, then the last interaction;
  - Favorite, Edit and an icon-only More actions menu on the name row. The same management actions remain in Contact details. More offers Attach identity, Merge with, and Delete contact for a Contact the user created, or Reset details and Hide from People for an imported one. Entries retain their existing labels, confirmations and disabled states. Opening More performs no mutation.

  The header SHALL use the existing title role and a 48px round avatar. At desktop width, its minimum height SHALL be 88px. Long names and metadata SHALL wrap or truncate without hiding their full accessible values or the actions. At narrow widths, the header SHALL grow as needed.

  The header SHALL NOT offer:
  - a Message control;
  - a Review name control;
  - its own link back to People (the Destination row's Back returns there);
  - group pills (the Contact's groups stay in Contact details).

  For a Contact without an approved or user-given name, Edit SHALL carry a mark that says there is a name to review. The mark SHALL be in its accessible name, not color alone. Every stored identifier SHALL remain readable on the page, in the header or in the Contact details pane.
- **Source tabs**, directly below the header. The history region SHALL have an accessible name and no visible “Everything between you” heading.
- **The conversation**, which ends at the newest record.
- **The reply box** (contact-reply), pinned below the conversation across the main column, under a full-width rule.

At desktop widths, the conversation SHALL use 60% of the space beside left navigation. The rail SHALL use 40%. The left navigation SHALL keep its current content, behavior and geometry.

The rail SHALL contain one active pane. The default pane SHALL show Next event above Ask about <name>. Contact details SHALL open through Edit. A Slack or email thread SHALL temporarily replace the contents of the rail at the same width.

Edit SHALL show as pressed while Contact details is open. Done or activating Edit again SHALL restore the previous pane if its target is still available. Switching panes SHALL preserve the Ask session and draft, the Contact reply box draft and any source-owned thread draft.

The page SHALL NOT show:
- the "Only what's open" tab;
- the in-Contact search disclosure;
- the Topic, Source, People or File type filters;
- the rail sections Your Brief, Interactions, On you vs on them or Topics between you;
- any "Not in Brief yet" line.

A hidden Contact's page SHALL say it is hidden from People and offer Show in People. A Contact the user created with no records SHALL show its header, rail and reply box, and a conversation that says there are no records with this person yet.

At narrow widths, Next event and Ask SHALL follow the conversation and its reply box. An open Thread SHALL use the content area. The user SHALL be able to reach all controls without horizontal clipping.

#### Scenario: Wide window
- **WHEN** the user opens a Contact in a 1440 × 900 window
- **THEN** the header, source tabs, history and reply box are in the main column
- **AND** Next event, if available, and Ask are in the 40% rail. The left navigation is unchanged.

#### Scenario: Edit opens Contact details
- **WHEN** the user activates Edit in the header
- **THEN** Edit shows as pressed, the rail shows Contact details, and the conversation and reply box are unchanged

#### Scenario: Done returns to Ask with its state
- **WHEN** the user has typed an unsent question in Ask, opens Contact details with Edit, changes the relationship and activates Done
- **THEN** the rail shows Ask with the unsent question and its earlier answers, and the header's meta line shows the new relationship

#### Scenario: Reaching the Contact through a source
- **WHEN** the user wants to answer the Contact from one specific message
- **THEN** each record still offers its existing Open in source action, and chat-source messages still offer their per-record Reply to the existing source conversation, besides the page's reply box

#### Scenario: Narrow window and zoom
- **WHEN** the window is narrowed below the rail breakpoint or zoomed to 200 percent
- **THEN** the conversation, the reply box and every control of the shown pane remain reachable by scrolling and keyboard, and nothing is clipped horizontally

#### Scenario: Header shows relationship and groups
- **WHEN** the user opens Ana Morgan, relationship Partner, whose Apple card names the organization Morgan Studio, in Close family at level Forward, last heard from today at 9:30 AM
- **THEN** the header's meta line reads "Partner · Morgan Studio · Last 9:30 AM", the header shows no group pill, and Contact details shows the Close family pill with the Forward mark

#### Scenario: No organization on any card
- **WHEN** a Contact has a relationship but none of its cards names an organization, or it holds no card
- **THEN** the meta line names the relationship and the last interaction only, with no empty separator

#### Scenario: Contact without a name
- **WHEN** the user opens a Contact shown by jonas@northwind.example, with no approved or user-given name and two held name suggestions
- **THEN** the header shows a person mark and "jonas@northwind.example", the meta line begins "No name yet · 2 name suggestions", Edit is announced with a name to review, and no Review name control appears

#### Scenario: Back to People
- **WHEN** the user opened the Contact from People and wants to return
- **THEN** the Destination row's Back returns to People at its saved page, and the header has no second link back

#### Scenario: Existing actions through More
- **WHEN** an imported Contact's More menu opens and Reset details is selected
- **THEN** the existing confirmation opens without resetting anything, and Cancel leaves the Contact unchanged

#### Scenario: Held or unavailable action
- **WHEN** a Contact decision is pending or a management action is unavailable
- **THEN** the header preserves the existing disabled state and explanation, and no menu entry bypasses that restriction

### Requirement: The rail reads as facts and keeps identity corrections
The Contact details pane SHALL hold the Contact's management controls under a "Contact details" heading. The heading SHALL have Done, followed by the line "Changes stay in Brief. Apple and Google Contacts are never changed.". The pane's sections SHALL come in this order:

- **Profile:**
  - *Name in Brief*:
    - It is a field showing the name the user gave, or the automatic name as its placeholder. It says which name a card carries when that differs.
    - For a Contact without an approved or user-given name, Name in Brief SHALL hold the suggested-name review (contact-management): it says the name is not approved yet, lists the suggestions with their sources, evidence and dismissal, and offers the name field, Approve name and Link to an existing contact….
    - For a named Contact with held suggestions, the same review SHALL be offered behind a "Suggested names" disclosure that starts closed.
  - *Relationship* is a field with Clear beside its label.

  Each field SHALL save when the user presses Enter or leaves it, and SHALL save nothing when the value did not change. Escape SHALL restore the saved value without saving.
- **Groups:** the Contact's groups as removable pills, *Add to group* (every group, plus *New group*), and the Contact's effective level with the group that gives it.
- **Needs your attention:** Always, Based on priorities or Never as three equal choices on one line, with where the current value comes from and an *Attention rules* link on one line after it. *Reset* SHALL be offered when the user set it.
- **Identities:**
  - *Attach identity…*, and Person or Service, which says how Brief treats the Contact, as the same kind of control as Needs your attention.
  - The Contact's identities, grouped by the source account they come from. Each group SHALL be headed by the source and its account, and its identities SHALL be listed together in one bordered block:
    - address books first, each of this Contact's cards holding the identities it lists, with the label the card gave each and the card's other fields behind a disclosure;
    - then each record source, ordered by the items its identities take part in, each identity showing its item count there;
    - an identity seen in several sources appearing in each and naming the others;
    - a card another Contact holds never appearing through a shared identity;
    - identities no source shows yet listed last.
  - For each identity, how it came to the Contact, and its corrections (Not the same person, or Detach) in one menu per row that acts on it in every source.
  - *Your corrections*, each with Undo, when the user has made any.
  - *Merge with…*.
- **A footer**, pinned at the bottom of the pane and visible without scrolling: Delete contact… for a Contact the user created, or Reset details… and Hide from People (when not hidden) for an imported one.

When the user opens the pane with Edit, focus SHALL move to Name in Brief's review for a Contact without an approved or user-given name, and to Relationship otherwise.

Done SHALL first save a field the user is still editing, then return to Ask. If that save fails, the pane SHALL stay open and say why.

Every decision or detail change SHALL reload the conversation opened at the newest. A change that fails SHALL leave the value as it was, keep the field or editor with the typed value, and say why. While a Contact decision is pending, every control that writes this Contact's details SHALL wait, as today.

#### Scenario: Edit the relationship
- **WHEN** the user activates Edit in the header, replaces the relationship with "Manager" and presses Enter
- **THEN** the field keeps "Manager", and the header's meta line begins "Manager"

#### Scenario: Cancel an edit
- **WHEN** the user types a new name in Name in Brief and presses Escape
- **THEN** the field shows the saved name again and nothing is saved

#### Scenario: Done saves the field being edited
- **WHEN** the user types "Manager" in Relationship and activates Done without leaving the field
- **THEN** the relationship is saved, and the rail shows Ask

#### Scenario: Identities grouped by source
- **WHEN** Anna's Apple card lists her mobile number and that number also has 7 Messages items
- **THEN** the Apple Contacts section shows her card holding the number as "Phone (mobile) · Also in Messages", and the Messages section shows the number with 7 items and "Also in Apple Contacts"

#### Scenario: Split from the rail
- **WHEN** the user chooses Not the same person on an identity in Contact details
- **THEN** the conversation reloads at the newest without that identity's records, and the item count and chips update

#### Scenario: Adding to a group from the rail
- **WHEN** the user adds Ana to Close family from the Groups section
- **THEN** the pill appears in the pane, the effective level reads Forward from Close family, and People lists Ana under Close family

#### Scenario: Failed save
- **WHEN** saving a relationship fails
- **THEN** the field keeps the typed value and says why, the header's meta line is unchanged, and Done does not close the pane

#### Scenario: Reviewing a name from Edit
- **WHEN** the user activates Edit on a Contact without a name that has two suggestions
- **THEN** the pane opens with focus in Name in Brief's review, which says the name is not approved yet and lists both suggestions with their sources

#### Scenario: Suggestions on a named Contact
- **WHEN** the user opens Contact details for a named Contact that has held suggestions
- **THEN** Name in Brief shows the name field and a closed "Suggested names" disclosure that opens the same review

#### Scenario: Footer stays reachable
- **WHEN** the Contact details pane is longer than the window
- **THEN** Reset details… and Hide from People (or Delete contact…) stay visible at the bottom of the pane while its sections scroll

### Requirement: The conversation covers every source in chat order

Contact history SHALL include held Slack, WhatsApp and Messages records sent by the user or this Contact in a verified shared conversation. A record from a shared group or channel SHALL have stored evidence that both people participate in that source account and conversation. It SHALL exclude messages sent by other people and records whose sender or shared participation cannot be verified.

Contact history SHALL include held Gmail, Apple Mail and Outlook email sent from one person to the other. A held recipient can appear in To, Cc or Bcc. A shared thread or mailing-list address alone SHALL NOT satisfy eligibility. A shared identity SHALL qualify only if held evidence identifies this Contact as the party.

The timeline SHALL contain communications. Next event SHALL show eligible upcoming calendar occurrences in the rail. Notes, cards and calendar records SHALL stay out of the timeline. This scope SHALL NOT change general Content association, Contact recognition, Inbox membership, or Ask and Search evidence.

The timeline SHALL show eligible records oldest first, with local day separators and the newest record visible on entry. Undated records SHALL appear first under “Date not recorded”. Each record SHALL show its time without seconds when known. The body SHALL appear once. The eligibility rule SHALL apply before cursor paging and on restoration and data changes.

#### Scenario: Two people share a group conversation

- **WHEN** the user, the Contact and a third participant each send a message in a verified shared Slack group
- **THEN** the history shows the messages from the user and the Contact. It excludes the third participant's message.

#### Scenario: Shared channel cannot be verified

- **WHEN** a channel contains a post by the user but held data does not establish the Contact's membership
- **THEN** Contact history omits that post. The full source conversation retains its normal scope.

#### Scenario: Mixed sources on one day

- **WHEN** the Contact sends an iMessage at 9:41 and the user sends an email to the Contact at 16:12 on the same local day
- **THEN** the history shows both under the same day in time order, newest at the bottom.

#### Scenario: Opening the page

- **WHEN** the user opens a Contact with 412 eligible records
- **THEN** the newest record is visible at the bottom without scrolling.

#### Scenario: Title-less message

- **WHEN** an eligible iMessage or WhatsApp record has no title
- **THEN** its text appears once, in its bubble.

#### Scenario: Email with a shared thread ID

- **WHEN** an email thread contains an email from the Contact to the user and a reply by another sender
- **THEN** Contact history includes the email from the Contact and omits the other sender's reply.

#### Scenario: Missing or shared sender identity

- **WHEN** only a name, a shared address without resolving evidence or a missing sender is held
- **THEN** the record does not qualify as an exchange with this Contact.

#### Scenario: All privacy contexts

- **WHEN** the eligible history includes personal, work and ambiguous records
- **THEN** the records keep their stored context and order. Opening history calls no model.

### Requirement: Each record shows who sent it

Each eligible record SHALL identify the user as “You” or identify the Contact by their displayed name. The record SHALL expose the sender as text for assistive technology. Its source presentation SHALL distinguish direction without reliance on color alone. If a shared source identity is resolved to this Contact for the record, the label SHALL identify the shared identity.

#### Scenario: Two-way message thread

- **WHEN** the user and Contact exchange Slack and Messages records
- **THEN** the flat Slack rows and Messages bubbles identify the sender of every record, including rows with a shared avatar.

#### Scenario: Group chat member

- **WHEN** a third person sends a message in a WhatsApp group the Contact belongs to
- **THEN** the message does not appear in Contact history.

#### Scenario: Consolidated identities

- **WHEN** the Contact sends an eligible email and an eligible message from their verified identities
- **THEN** both records identify that Contact as the sender.

#### Scenario: Shared family address

- **WHEN** the user receives an email from a shared family address and only the shared address identifies its sender
- **THEN** the email is excluded from both people’s timelines until evidence resolves the sender.

### Requirement: Each kind of record has its own presentation

Contact, Chat and Inbox details SHALL use the same source presentation where each source is shown. Slack SHALL show a flat transcript. Messages and WhatsApp SHALL show the existing incoming and outgoing bubbles. Email SHALL show the existing email preview, subject and recipient summary. It SHALL omit the recipient summary when the user and Contact are the only parties.

The Contact timeline SHALL show the source and the exact conversation at the start of a consecutive block, after a day break, and on restoration to the middle of a block. It SHALL label a DM, group, channel or email thread using stored source facts. Labels that otherwise match SHALL identify the account or workspace. Activating the label SHALL open the exact conversation and held message position when available. If that destination is unavailable, the user SHALL retain access to the existing record action and see a truthful unavailable state.

Every record SHALL keep its own source, sender, timestamp, attachment identity and exact-record actions. Attachments, quoted text and reactions SHALL use the source rules for the record. A quoted third-party body outside the Contact's scope SHALL be available through the full source conversation rather than shown in Contact.

#### Scenario: Conversation changes within Slack

- **WHEN** the timeline moves from a Slack DM to a shared channel and then to a different group DM
- **THEN** each block shows its own source and conversation name. The labels open their respective records.

#### Scenario: Two workspaces use the same channel name

- **WHEN** the Contact has exchanges in 2 channels with equal names and different accounts
- **THEN** the labels show the workspace distinction and keep the correct destinations.

#### Scenario: Reuse with source-specific controls

- **WHEN** the same record appears in Contact and in Chat or Inbox details
- **THEN** the source layout and supported actions match. Contact adds provenance and applies its own eligibility scope.

#### Scenario: Private email

- **WHEN** the Contact emails only the user and the user replies only to the Contact
- **THEN** both previews omit the recipient line.

#### Scenario: Email with someone else copied

- **WHEN** the user emails the Contact and copies another recipient
- **THEN** the preview summarizes the real delivery roles.

#### Scenario: Run of messages

- **WHEN** the Contact sends 3 iMessages in the same conversation within 2 minutes
- **THEN** they appear as 3 bubbles with one avatar and one footer after the last.

#### Scenario: Busy invite

- **WHEN** the earliest eligible upcoming event has 6 attendees, including the user
- **THEN** Next event shows the existing participant summary. The event does not add a history row.

#### Scenario: Canceled event

- **WHEN** the source reports that an upcoming occurrence is canceled
- **THEN** it is absent from Next event and Contact history. The event's source reader retains its cancellation state.

### Requirement: Long text is truncated and can be expanded
A message SHALL show at most 6 lines and an email at most 4 lines of its text before truncation. A truncated message SHALL offer "Show more", which expands the text in place, and "Show less", which collapses it again. An email SHALL instead offer "Show email" whenever its body is available, whether or not its text is truncated. "Show email" SHALL open the email in the rail's email pane and SHALL NOT expand the excerpt in place. The conversation SHALL carry at most a bounded excerpt of each record's text. When the record's text is longer than that excerpt, expanding SHALL read the record's whole text and show it in place of the excerpt; only when that text can no longer be read SHALL the expanded text end with a notice and an "Open" control for the record. Text SHALL be rendered through the app's Markdown viewer with raw HTML and images disabled, as the Content reader renders a plain-text body. An excerpt SHALL NOT use the original email view and SHALL NOT load images. A record whose body is not downloaded or not available SHALL show its preview and state that the body is not available, without offering "Show more" or "Show email".

#### Scenario: Long email
- **WHEN** an email body is 3,000 characters long
- **THEN** four lines are shown with "Show email", and activating it opens the email in the rail's email pane while the excerpt stays at four lines

#### Scenario: Long message
- **WHEN** an iMessage text is 1,500 characters long
- **THEN** six lines are shown with "Show more", and expanding shows all 1,500 characters in place, with no notice

#### Scenario: Short message
- **WHEN** a message fits in 6 lines
- **THEN** no "Show more" is offered

#### Scenario: Body not downloaded
- **WHEN** a Gmail message's body has not been downloaded yet
- **THEN** its card shows Google's preview and says the body is not available yet, with no "Show more" and no "Show email"

### Requirement: Records preview their media
A Gmail, Apple Mail, Outlook Mail, iMessage, Slack or WhatsApp record SHALL show its attachments inside its bubble or card:
- **Images:** thumbnails, up to four with a "+N" tile for the rest.
- **Videos:** tiles with a play mark.
- **Audio:** a voice-note tile.
- **Other files:** a chip with the file's name, type and size.

The record's footer SHALL summarize the attachments ("3 photos, 1 video").

An eligible on-demand attachment SHALL show its size when known and an explicit Download action. An unavailable attachment SHALL show an unavailable tile. An image whose preview cannot be prepared SHALL show a labelled image tile. Unknown attachment coverage SHALL be stated.

Activating any preview SHALL open the record in Content, where the existing reader displays the media. The conversation SHALL NOT play audio or video, and SHALL NOT open a PDF window.

#### Scenario: Photos from a site visit
- **WHEN** a WhatsApp message carries three downloaded photos and one video
- **THEN** the bubble shows three image thumbnails and a video tile, and the footer reads "3 photos, 1 video"

#### Scenario: Older WhatsApp media
- **WHEN** a WhatsApp message's two photos are on-demand
- **THEN** the bubble offers Download for each photo, and opening its record does not fetch either file

#### Scenario: Activating a thumbnail
- **WHEN** the user activates a photo thumbnail
- **THEN** the record opens in Content and its media is shown by the existing reader

### Requirement: The conversation can be narrowed to one source
Directly below the Contact header, source tabs SHALL offer “All” and one tab per eligible source. Counts SHALL use the same eligibility as the timeline and its cursor. Choosing a tab SHALL show only that source's records, in the same order, opened at the newest. Choosing "All" SHALL restore every source. The chosen tab SHALL retain its existing selected state and keyboard behavior. The tab row SHALL wrap or scroll within its own region at narrow widths. It SHALL NOT widen the page. A source with no eligible records SHALL NOT be offered.

#### Scenario: Only Gmail
- **WHEN** the user chooses the Gmail chip for a Contact with 148 Gmail records
- **THEN** the conversation shows only Gmail records, newest at the bottom, and Load older continues within Gmail

#### Scenario: Chip counts
- **WHEN** a Contact has iMessage, Gmail and WhatsApp records
- **THEN** exactly "All", "iMessage", "Gmail" and "WhatsApp" are offered, with counts that sum to the eligible All count

### Requirement: Conversation states stay truthful
While the first records load, the conversation SHALL show a loading status and the header and rail SHALL remain usable. A failed load SHALL show the error with Retry. A Contact with no current records SHALL say so, and still show the header and rail. When source data changes while the user is at the newest record, new records SHALL appear at the bottom. When the user has scrolled up, the conversation SHALL keep its position and offer "New messages" to jump to the newest. Records of an account whose deletion is pending SHALL NOT be shown.

#### Scenario: New message while reading
- **WHEN** an iMessage from the Contact is imported while the user is scrolled up in older records
- **THEN** the view does not move and a "New messages" control jumps to the newest when activated

#### Scenario: No records
- **WHEN** a Contact has no current source records
- **THEN** the conversation says there are no current records, and the header and rail remain

### Requirement: Chat-source Contact records share message actions

Each Slack/iMessage/WhatsApp message in a Contact conversation SHALL provide the same Star, React (Slack and WhatsApp only, under message-reactions), Reply (Reply in Messages for iMessage), blue Mark unread and Show more toolbar as provider Chat. Star SHALL be the exact-message star under message-stars. Every individual record in a consecutive-message run SHALL own its actions even when the run shares avatar/footer metadata. Show more SHALL initially contain only Open record and preserve the existing Content-opening/history-position owner. Reply SHALL resolve that actual stored message and open Slack's existing exact-account source discussion/local composer, or the ordinary WhatsApp composer with the exact removable quote under whatsapp-sending and no invented thread. iMessage SHALL use Reply in Messages under imessage-sending, without creating a Brief reply draft or claiming exact native message selection. Every source SHALL preserve the Contact page's Back position and saved work. Mark unread SHALL set only that live record locally unread, remain idempotent and never write a provider read marker. Missing/deleting/unresolvable records SHALL report unavailable rather than targeting another account or claiming success.

Contact pointer and keyboard reveal SHALL follow Compact actions beside Contact chat messages. Open-menu visibility, touch/compact access, accessible names/tooltips, keyboard menu navigation, Escape/focus restoration, theme roles and unchanged reveal-time geometry SHALL match provider Chat. Message actions SHALL not change source grouping, attribution, text expansion, Content links, existing thumbnail grants, record association or read projection. Mount, hover and menu opening SHALL not resolve targets, fetch media, change read or star state or call a provider. Email rows and Ask exchanges SHALL retain their existing actions.

#### Scenario: Individual actions within a run

- **WHEN** three chat-source messages share one avatar and footer in a Contact history
- **THEN** each message has its own exact-record toolbar while the shared source/run metadata and chronological grouping remain intact

#### Scenario: Reply and Back

- **WHEN** a Slack/WhatsApp message's Reply action is activated and the user returns from its source discussion
- **THEN** the actual account/native discussion/local composer was opened without sending, and the Contact's loaded position remains available

#### Scenario: Mixed sources and explicit unread

- **WHEN** chat-source messages appear alongside email and one chat record is marked unread
- **THEN** only that record's local unread state changes, non-chat records keep their existing actions, and no Contact association or provider state changes

#### Scenario: Accessible and unavailable actions

- **WHEN** the toolbar is reached by keyboard/touch, merely revealed, or its target is removed while activation is pending
- **THEN** controls/menu remain accessible with stable focus/layout, reveal performs no read/acquisition work, and removed targets are truthfully unavailable rather than transferred to another row

Each record in a shared-avatar run SHALL keep its own star and exact-message actions. Starring a message SHALL NOT change the Contact's Favorite, attention choice or association. The Contact's real Favorite button and non-chat previews SHALL retain their current behavior.

#### Scenario: Message star and Contact Favorite differ

- **WHEN** a Contact page shows its real Favorite button and a three-message chat run, and the user stars the middle message
- **THEN** only the middle message is starred, the header Favorite retains its actual state, and no Contact favorite or attention choice changes

#### Scenario: WhatsApp quote retains Contact Back position

- **WHEN** Reply is selected on a live WhatsApp message in Contact history
- **THEN** the selected account/chat/message/sender is prepared as a removable quote without sending, and Back restores the Contact reading position

#### Scenario: iMessage Reply opens Messages without sending

- **WHEN** Reply in Messages is activated on a held live iMessage record in this view
- **THEN** the stored account/record authorizes the native handoff, unsupported exact chat selection is explained, saved work and reading position remain intact, and no message is sent

#### Scenario: React from a Contact history

- **WHEN** the user activates React on a live WhatsApp message in a Contact history and chooses an emoji
- **THEN** the reaction is requested for that exact account and message under message-reactions, and the Contact's reading position stays

### Requirement: Next event appears above Ask

Next event SHALL show the independently scoped upcoming occurrence above Ask. It SHALL use the existing held occurrence query, order, paging, open action and error states. A successful read with no eligible occurrence SHALL omit the region. A fresh visit with no draft SHALL show the title and time in a collapsed disclosure. The user's disclosure choice SHALL take precedence for the visit.

#### Scenario: First draft text

- **WHEN** the user types the first text in either composer and has made no manual choice
- **THEN** Next event keeps the title and time visible. Focus stays in that composer.

#### Scenario: Manual choice and filter change

- **WHEN** the user expands Next event manually and selects the Slack source tab
- **THEN** Next event stays expanded, and the source tab changes only history.

#### Scenario: Loading an answer or submitting a question

- **WHEN** the user focuses an empty composer or opens a saved Ask answer
- **THEN** the event disclosure keeps its state.
- **AND** if the user submits a question directly with no manual choice, the event stays collapsed.

#### Scenario: Open the next meeting explicitly

- **WHEN** the pointer rests on the collapsed disclosure
- **THEN** the row keeps its resting appearance and remains collapsed
- **AND** click, Enter or Space toggles the disclosure, with visible keyboard focus

### Requirement: Slack and email threads temporarily occupy the Contact rail

A Contact Slack reply summary or email thread action SHALL open Thread in the current rail in place of Next event and Ask. Thread SHALL identify its source conversation and offer a named Close control. Slack SHALL use its shared Thread pane and composer. Email SHALL use the Inbox email reader, original view, actions and composer.

#### Scenario: Slack replaces Ask

- **WHEN** the user with an unsent Ask question opens a Slack reply summary
- **THEN** Thread occupies the same rail width and Ask and Next event are hidden.
- **AND** after Close, the same question, reading position, event disclosure and timeline anchor return. Focus returns to the summary.

#### Scenario: Email replaces Ask

- **WHEN** the user opens an eligible email thread from Contact and closes it
- **THEN** the selected email is expanded in the native reader while Thread is open. The same Ask state returns on close.
- **AND** other eligible emails start collapsed. Their bodies load only when opened.

### Requirement: Contact Thread uses the Contact exchange scope

Thread SHALL show only records eligible for this Contact. An unavailable or out-of-scope Slack original SHALL have a neutral explanation when eligible replies exist. Its body and sender SHALL stay hidden. The pane SHALL offer the full source conversation. The Contact reply summary SHALL count its held eligible replies.

#### Scenario: Contact and source differ

- **WHEN** a Slack or email discussion contains a third-party reply
- **THEN** the Contact pane omits it. The full source conversation can show it under the source's normal rules.

### Requirement: Contact Thread restores the visit state

The user SHALL be able to open Thread with the keyboard and close it with Close or Escape. Close SHALL return focus to the original trigger or a surviving timeline control. The prior Ask session, draft, reading position, stream and Next event disclosure SHALL return. The visit SHALL keep its timeline anchor and composer drafts. A new Contact visit SHALL start with its own rail state.

#### Scenario: Selection becomes unavailable

- **WHEN** an open Thread is purged, or the user changes Contact before a reply read completes
- **THEN** a stale response does not replace the current rail or show purged content. An unavailable or pending-deletion account also clears the old selection and restores the prior rail.

#### Scenario: Narrow layout and keyboard

- **WHEN** the user opens a Slack or email thread with the keyboard at a narrow width or 200% zoom
- **THEN** Thread occupies the content area and its Close control and composer are reachable. Escape restores the timeline anchor and focus.

### Requirement: Contact Thread reads use the current target

Opening, switching and closing Thread SHALL perform no provider write. Opening an email SHALL keep the existing selected-message read policy. Revealing a context message SHALL NOT mark other records read. A failed initial read SHALL offer Retry and keep the return state.

#### Scenario: Retry a failed thread read

- **WHEN** the first thread read fails
- **THEN** Retry reads the same selection. Close can still restore the preceding rail pane.

### Requirement: Approved source timeline visuals meet the fidelity target

The Contact and source timeline states SHALL attain at least 95% fidelity to each current Subframe reference state under the design's visual acceptance procedure. The correct pane swap, preserved state, legibility, source controls and unchanged left navigation SHALL be mandatory regardless of visual score. Email SHALL follow the same rail shell and the existing Inbox mail composition.

#### Scenario: Compare the current mock states

- **WHEN** the approved Contact, Slack, WhatsApp and Messages states are captured with matching fixture content and viewport
- **THEN** each state meets the 95% threshold. No sidebar change, clipping or missing required control can be accepted by that score.

### Requirement: Compact actions beside Contact chat messages

The Contact timeline SHALL place desktop message actions at the right of the sender line. When the sender line is absent, the actions SHALL share the first content line. Each record SHALL retain its own toolbar. Desktop controls SHALL use 14 CSS pixel icons and 24 CSS pixel square targets.

#### Scenario: Reveal actions on either side of the conversation

- **WHEN** the pointer enters a sent or received Slack, WhatsApp or iMessage record
- **THEN** its actions appear without covering text or moving the body or timestamp
- **AND** consecutive messages retain the shared sender heading and individual action targets

#### Scenario: Move the pointer after a click

- **WHEN** the user clicks a message or its image and then hovers over another message
- **THEN** only the hovered message shows its hover actions
- **AND** moving the pointer outside the messages hides their hover actions

#### Scenario: Reach compact actions

- **WHEN** the user tabs to a toolbar control or opens its menu
- **THEN** the control stays visible and keyboard navigation and focus restoration remain available
- **AND** compact panes and touch layouts keep controls reachable, with larger targets for coarse pointers
- **AND** existing star, pending, unavailable and feedback states retain their behavior
