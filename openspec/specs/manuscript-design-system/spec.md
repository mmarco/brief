# Manuscript design system Specification

## Purpose

Apply the supplied Manuscript Red design consistently to the five in-scope Brief presentations (Inbox, Today, People List, People Details and Person + Topic). Person + Files is deferred and has no implementation or stub requirement in this change. Apply the design while preserving truthful data, existing workflows and accessible operation.

## Requirements

### Requirement: Consistent Manuscript visual roles

The five in-scope presentations SHALL share paper and white surfaces, ink primary controls, red brand/link accents, blue control hover states, navy synthesis accents and square general geometry. These presentations are Inbox, Today, People List, People Details and Ask. Search follows "Full-screen Search matches the persistent Search control". Their layouts SHALL follow the Brief 4 Manuscript Red compositions (2026-10-08). The Contact timeline, Ask rail and Thread rail SHALL follow the current Contact page canvas references in contact-conversation. The Contact details editor and name review SHALL keep their existing approved layouts.

Type, sizes, weights, casing and side rules SHALL follow docs/DESIGN.md wherever the two differ. Citation pills, conversation avatars and bubbles, attachment tiles and pills the user picks SHALL retain their documented radius exceptions. Each region SHALL have at most one Primary (ink-filled) button. Repeated row or app actions SHALL use the Secondary or Ghost button. Each material visual difference from the reference SHALL be recorded with its reason.

Text actions inside content SHALL use Rubric Red Text by default and SHALL underline on hover. A text action SHALL NOT look like a button.

**Contact page exception.** On People Details, text links and text-styled actions SHALL use Answer Blue instead of Rubric Red Text. This covers:

- the Contact details pane (Add to group, Attention rules, Attach identity…, Evidence, Link to an existing contact…);
- the reply box's channel menu;
- the conversation's Show more, Show less and Show email actions.

They SHALL use Press Blue on hover. docs/DESIGN.md SHALL record this exception and its reason before it ships.

**Chat exception.** Text actions in Chat thread cards, on the Chat pages and in chat records in the Inbox reader SHALL use Answer Blue, including on hover. The thread-card footer's Open discussion SHALL use Ink and SHALL turn Press Blue on hover. Links in outgoing iMessage and WhatsApp bubbles SHALL use the bubble's inverse ink. docs/DESIGN.md SHALL record this exception.

Every other page keeps red links and red text actions.

**Reply opener exception.** An eligible live conversation reader SHALL use the existing Press Blue fill at rest for its collapsed reply opener. Text and icons SHALL use contrasting existing ink tokens. This exception SHALL remain local to the reply tray. The shared Button and theme SHALL keep their existing defaults. An unavailable source SHALL retain its unavailable reason without an enabled blue reply action. docs/DESIGN.md SHALL record the exception before its stylesheet changes.

#### Scenario: Five reference-sized screens

- **WHEN** Inbox, Today, People List, People Details and Ask are viewed at 1440 by 900
- **THEN** each uses the shared visual roles and the reference's pane proportions, hierarchy and region order, with deliberate differences identified in the acceptance record

#### Scenario: One primary action per region

- **WHEN** a Google account in Settings lacks Calendar, Contacts and Drive access
- **THEN** each app row's Grant access is a Secondary compact button, and the brand's Add Google account remains the only Primary button on the page

#### Scenario: Contact page links are blue

- **WHEN** the user opens Contact details on a Contact page
- **THEN** Add to group, Attention rules and Attach identity… read in Answer Blue and turn Press Blue on hover, while the sidebar, Settings and Content keep Rubric Red Text links

#### Scenario: Contact conversation text actions are blue

- **WHEN** a Contact's conversation shows a truncated message with Show more
- **THEN** Show more reads in bold Answer Blue without a permanent underline, turns Press Blue with an underline on hover, and after activation reads Show less with the same treatment

#### Scenario: People group text actions stay red

- **WHEN** People List shows a group with more members than it lists
- **THEN** Show all N reads in small bold Rubric Red Text, has no button border, fill or minimum height, and underlines on hover

#### Scenario: Chat thread text actions stay blue

- **WHEN** a Chat thread card offers Show N more replies and Open discussion
- **THEN** Show N more replies reads in Answer Blue and stays Answer Blue on hover, and Open discussion reads in Ink and turns Press Blue on hover

#### Scenario: Local blue reply opener

- **WHEN** a live reader offers its collapsed reply action
- **THEN** that opener uses Press Blue with accessible contrast, while unrelated buttons retain their existing tokens and states

#### Scenario: Unavailable Apple Mail composition

- **WHEN** the held Apple Mail account cannot compose in Brief
- **THEN** its unavailable reason remains visible, and no enabled blue reply action or Send appears

### Requirement: Accessible and local presentation assets
Fonts, icons and supported-source logos SHALL render offline without third-party font or image requests. Actual source identity and Contact data SHALL determine labels and photos; absent assets SHALL have truthful local fallbacks. Text SHALL remain at least 11 CSS pixels and readable in existing light/dark appearances. Essential actions SHALL be keyboard accessible with visible focus and MUST NOT exist only in hover cards.

#### Scenario: Missing image offline
- **WHEN** a Contact has no available photo or a source logo cannot load while offline
- **THEN** a local fallback and the actual label remain visible without a network request or fabricated portrait

#### Scenario: Keyboard and zoom
- **WHEN** a user operates the pages using a keyboard at a compact width or 200 percent zoom
- **THEN** navigation, source/profile destinations, reader close and supported actions remain reachable, with no essential content clipped

### Requirement: Unbuilt features are absent

A feature Brief does not have SHALL NOT be drawn, whether as a placeholder region, a "Not in Brief yet" line, a session-only draft or a control that cannot complete, except for the explicitly approved reader placeholders enumerated below. This covers tasks, time blocking, capacity, the week outline, unsupported reply outside the reader exception, RSVP, file analysis and automatic summaries. The retired Topics placeholder SHALL stay absent from the sidebar. Truthful states about Brief's own data SHALL remain: indexing, partial, unavailable, failed, disconnected, permission-denied and empty. A shipped local feature that stops short of a provider write, such as Chat's local drafts, is not an unbuilt feature, and Gmail composition, which writes Gmail drafts and sends them, is a built feature.

#### Scenario: Today without planning drafts

- **WHEN** the user opens Priorities
- **THEN** there is no Tasks, block preview, capacity, This week control or calendar grid, and the 4 quadrants are the page

#### Scenario: Contact without a message box

- **WHEN** the user opens a Contact
- **THEN** there is no message box or Send control, and each record keeps its existing Open in source and chat Reply actions

#### Scenario: Sidebar without Topics

- **WHEN** the desktop or compact sidebar opens
- **THEN** it has no Topics placeholder or Topic destination

#### Scenario: Truthful data states remain

- **WHEN** a source's access is denied while Search is indexing
- **THEN** the denied state and the indexing state are still shown where they were

The 2026-10-12 approved reader designs authorize only unavailable mail/chat message stars, Apple Mail Reply/Reply all/Forward and the source-specific mail management items listed in content-inspection. They SHALL have visible placeholder treatment and accessible unavailable reasons, perform no mutation and claim no success. Mail management placeholders SHALL live only inside the per-message ellipsis menu; bottom Apple Mail compose placeholders SHALL remain visible, and Gmail's bottom compose actions are functional. Existing functional Chat Reply SHALL remain a local-draft action, not become disabled. This exception SHALL not authorize any additional unbuilt control.

#### Scenario: Approved reader exception

- **WHEN** the approved mail or chat reader is shown
- **THEN** only the enumerated placeholders appear with explicit unavailable treatment, functional Chat Reply still prepares its local draft, Gmail Reply, Reply all and Forward open the Gmail composer, and no placeholder issues a provider write or persists a star

### Requirement: Inbox rows lead with the person in two lines
Each grouped Inbox row that names a person SHALL use two lines in every Inbox view, using its latest held representative for sender, excerpt and date and its native conversation identity for the group label:
- the person or group that leads (by the existing who-leads rules and the incoming-email exception below), the 14 CSS pixel source mark directly after the sender's name, a separator only when a subject or group writer follows, the subject or group writer, and the date at the end;
- the excerpt as quoted source text, on one line.

The row SHALL NOT have a third line. The date SHALL NOT be truncated; the subject and the excerpt SHALL be truncated first. On a row without a sender, the source mark SHALL follow the leading label. The account, conversation or channel SHALL be available from the sender card (inbox-attention). The row SHALL be at least 60 CSS pixels high at the reference width. The avatar column SHALL be a square of about 42 CSS pixels whose height equals the two text lines, and the row SHALL NOT grow to fit it. The selected row SHALL keep the 2 CSS pixel Rubric Red leading rule and Hover Wash.

Incoming Gmail, Apple Mail and Outlook Mail representatives SHALL use the eligible Contact name, then that email's usable stored From name, then its address, under inbox-conversations. Outgoing recipient labels and shared-address labels SHALL retain their existing rules. Other sources SHALL retain their existing anti-spoof rules. The email fallback SHALL NOT approve a Contact identity or name.

Unread state SHALL use bold weight and a small Rubric Red dot. Both SHALL follow qualifying members. The date and the trailing More control SHALL remain visible while More is open. The row SHALL NOT show its qualifying-message count or its context; its accessible name SHALL keep the count. Each row SHALL have a stable group focus target. A verified Contact SHALL have their photo or initials; anyone else SHALL have the neutral person or group glyph drawn without a fill. Notes, vault and file records SHALL stay title-first without the avatar column.

#### Scenario: Unread mail from a verified Contact
- **WHEN** Anna Lopez, a verified Contact, sent an unread Gmail "Q3 launch sync"
- **THEN** the row reads "Anna Lopez | Q3 launch sync" in bold with its time, with the Gmail mark directly after her name, then the quoted excerpt, with no third line, and shows her initials

#### Scenario: Unverified sender
- **WHEN** an email comes from carol@partner.example with From name "Carol at Partner", who no card names
- **THEN** the row leads with "Carol at Partner", shows the unfilled person glyph and keeps the actual address accessible in sender details

#### Scenario: Latest sender and older unread member
- **WHEN** a group's latest held message is read but an older qualifying member is unread
- **THEN** the two-line row previews the latest sender and text, uses unread weight, names the qualifying-message count in its accessible name only, and opens at the qualifying target

#### Scenario: Unverified sender without a name
- **WHEN** an incoming email has no eligible Contact name or usable From name
- **THEN** the row leads with its address and retains the unfilled person glyph

#### Scenario: Contact name differs from the email
- **WHEN** the email says "Anna at Partner" but its eligible Contact name is "Anna Lopez"
- **THEN** the row leads with "Anna Lopez" and keeps the existing verified avatar behavior

#### Scenario: Channel row
- **WHEN** Patrick Scully wrote last in the Slack channel #tds-traveling-band
- **THEN** the row reads "#tds-traveling-band", the Slack mark, a separator and "Patrick Scully" with the date at the end, then the quoted excerpt, with no third line

#### Scenario: Long subject at the reference width
- **WHEN** a mail row has a long sender name and a long subject at a 444 CSS pixel list pane
- **THEN** the subject truncates before the sender, the date and the source mark are whole, and the row stays two lines

#### Scenario: Draft row
- **WHEN** Drafts lists a WhatsApp draft saved in Brief
- **THEN** the row has two lines and no place text, and the sender card names the place

### Requirement: People and Ask retain actual identity and evidence
People Details SHALL retain real Contact identity, history and correction workflows within its header, conversation and rail arrangement. The history is the Contact's conversation. The rail holds Ask about the Contact (contact-ask) by default, and Contact details after Edit (contact-conversation). Contact details holds, in order:
- "Profile" (the name and its review, and the relationship);
- "Groups";
- "Needs your attention";
- "Identities", with their corrections.

The Contact page's only message box is the reply box (contact-reply), which writes through the existing composers and writers. It SHALL have no "Your Brief" section.

The Ask presentation SHALL have one layout, with no Topic view or Files view switch. An Ask address that names the retired Files view SHALL open the same chat in that layout. Once a chat has a question, its first question SHALL be the page title. A Small line SHALL name the backend that answered and when. The user's turns SHALL be set apart from Brief's answers. Ask SHALL start with no right pane or reserved Sources column.

Frozen source identity, title, citation number and excerpt SHALL remain available through citation previews while evidence is retained. A source deleted from Brief SHALL keep its citation number and show Deleted from Brief without source content or a saved-copy link. Ask SHALL retain the existing explicit-submission lifecycle.

Citation hover previews SHALL show frozen saved evidence. Every deliberately opened record citation SHALL show current Content through the shared right-pane reader, visually separate from the answer and frozen evidence. Closing the live reader SHALL restore the answer-only workspace and preserve its reading anchor and draft.

Local Search SHALL NOT acquire prototype filters such as person, Topic, file, group or context filters; its only filters are the explicit source tabs on the Search page. Search SHALL submit an Ask question only when the user explicitly selects Ask Brief or uses the Ask shortcut. Navigation alone, including a draft carried to Ask from another page, SHALL NOT submit a question.

#### Scenario: Missing profile values
- **WHEN** a Contact lacks a photo, a relationship, an organization or groups
- **THEN** the page uses truthful fallbacks and preserves history and identity corrections, with no placeholder for unbuilt summaries

#### Scenario: Navigation during an answer
- **WHEN** a user opens saved evidence and returns to Ask during an answer
- **THEN** the same chat and answer lifecycle continue without duplicate submission or subscriptions

#### Scenario: Message box without write access
- **WHEN** the user wants to message the Contact from the Contact page
- **THEN** the reply box offers the channels Brief can send on, each record keeps its existing Open in source and chat Reply actions, and a Contact with no channel shows no message box

#### Scenario: Retired Files view address
- **WHEN** the user opens a saved Ask chat with the Files view in its address
- **THEN** the chat opens in Ask's one layout and nothing is submitted

#### Scenario: Context-neutral presentation
- **WHEN** personal, work or ambiguous records appear on any migrated page
- **THEN** each retains its actual context and existing visibility and Ask routing, with no context exclusion inferred from prototype copy or theme controls

#### Scenario: Draft carried from another page
- **WHEN** the user writes a question in Inbox's Ask draft box and continues to Ask
- **THEN** Ask shows the draft in its question box and sends nothing until the user presses Ask

#### Scenario: Search's explicit switch
- **WHEN** the user opens the Assistant dock on Search
- **THEN** the dock opens with the current conversation and sends no question

#### Scenario: Source tabs are the only filters
- **WHEN** the user opens the Search page
- **THEN** it offers the All, Mail, Messages, Calendar, Notes and Drive tabs for connected sources, and no person, Topic, file, group or context filter

### Requirement: Visual comparison is reproducible
Acceptance SHALL identify the exact five in-scope reference files, their asset/style inputs and the implementation revision. Reference-sized screenshots SHALL be accompanied by interaction checks and a record of justified deviations. Compact/dark/error-state checks SHALL be reported separately from reference pixel fidelity.

#### Scenario: Reference archive changes
- **WHEN** a different archive is supplied under the same filename
- **THEN** its manifest and visual baselines are rechecked before claiming reference fidelity; earlier missing-file conclusions or screenshots are not treated as current evidence

### Requirement: People is the consolidated Contacts entry
The sidebar SHALL have one People entry for consolidated Contacts, with no separate Apple cards or Google cards entries. The People list SHALL follow the supplied List View design while retaining:
- actual ContactSummary data;
- the People/Services/All filters;
- alphabetical cursor paging shown as pages of at most 50 Contacts with Previous and Next controls (see paged-lists);
- existing detail identity.

People SHALL also offer:
- group scope tabs, and the By group / A–Z order (see contact-groups);
- relationship lines and group pills on rows;
- New contact as the page's Primary action, with Groups and priority and Identities as lighter actions.

People SHALL NOT name unbuilt features (graph, health, timeline, search-this-list, summaries, calendar lookahead) and SHALL NOT offer an Ask draft box. Level marks SHALL be three 8px squares, filled in Ink for Forward (three), Usual (two) and Quiet (one), never a color. Group pills SHALL be pills the user picks, the Manuscript's rounded token shape.

#### Scenario: Open and return to a person
- **WHEN** a user opens an actual person from a paged People list and returns
- **THEN** the list restores filter, group tab, order, page and focus without duplicate records or losing access to services

#### Scenario: Filter changes during loading
- **WHEN** a user changes a People list filter or group tab while an earlier page is loading
- **THEN** only the current filter's first page, its label and its cursor become visible

#### Scenario: Not in Brief yet
- **WHEN** the user opens People, with or without groups defined
- **THEN** no "Not in Brief yet" line or Ask draft box is shown, and the rail lists the user's groups with their level marks

### Requirement: Source cards are Content tabs
Content SHALL expose Records, Apple cards and Google cards tabs with URL-owned selection and provider-specific readers. Legacy card links SHALL preserve record and account selection through redirects. This move SHALL NOT change Contact consolidation, source persistence or IPC contracts.

#### Scenario: Legacy Google card deep link
- **WHEN** a user opens a legacy Google card URL with account and record parameters
- **THEN** Content opens its Google cards tab on the same account and card, with a working link to the consolidated Contact

#### Scenario: Switch card tabs
- **WHEN** the user changes Content tabs while a request or card-to-Contact poll is pending
- **THEN** the previous owner is cleaned up, stale results do not replace the active tab, and Back/reload preserve URL selection

### Requirement: Every phase validates real user data
Every phase SHALL include realistic acceptance checks against an owned consistent copy of the user’s real data, with no production fixture flags. Deterministic fixtures SHALL supplement rather than replace these checks. Tests SHALL NOT migrate, reset or destructively modify the normal profile; private evidence SHALL remain outside committed or shared artifacts.

#### Scenario: Missing real-data coverage
- **WHEN** a required source, populated data case or real Ask model is unavailable
- **THEN** the affected acceptance item remains open with a documented gap instead of being counted as passed using sample data

#### Scenario: Real-data identity correction
- **WHEN** a phase tests split, merge, undo or another mutating workflow
- **THEN** it operates only on the disposable copied profile, leaving the normal profile unchanged

### Requirement: Full-screen Search matches the persistent Search control
The persistent Search control SHALL show the placeholder “Search or ask anything...” in the top bar. The field SHALL use a square Surface fill and a 1 CSS pixel Muted border, in the light and the dark appearance. It SHALL keep the leading search icon and show the existing platform shortcut inside the trailing edge of the empty field. When the input receives focus, the full field SHALL have a 2 CSS pixel Focus outline. The input and shortcut SHALL fit inside the field at compact widths. Clicking within the field SHALL focus the query input.

The query control on `/search` SHALL use the persistent Search control's typography and visual treatment, including input and placeholder font family, size, weight, color, icon alignment, control surface and focus indication. The shared top bar SHALL contain the only query field and its clear action. A star beside the source tabs SHALL add or remove the query from Favorites. Its accessible name SHALL identify the action. The control SHALL fit compact widths and high zoom without clipping essential controls.

#### Scenario: Search at regular and compact widths
- **WHEN** a user opens `/search` at regular width, compact width or 200 percent zoom
- **THEN** its query field visually matches the persistent control's text treatment and remains readable, focusable and clearable without horizontal overflow

#### Scenario: Search without local results
- **WHEN** local Search is indexing or unavailable, or a connected Drive search has no online matches
- **THEN** the same query field remains usable and the existing truthful result or status message remains visible

#### Scenario: Favorite a query
- **WHEN** the user searches "launch" and activates the star beside the source tabs
- **THEN** the query is added to Favorites, the star shows it is saved, and no banner-width Favorite control appears above the field

#### Scenario: Search is visibly editable
- **WHEN** the top-bar Search field is empty at desktop or compact width
- **THEN** the field has a visible border, the new placeholder, and the platform shortcut inside the border
- **AND** clicking the field or using the shortcut focuses the same query input and shows its focus outline

#### Scenario: Search field fill
- **WHEN** the top bar shows the empty Search field, and the user then opens `/search`
- **THEN** each query field has the Surface fill, which is white in the light appearance, and keeps its Muted border

### Requirement: Brief items share channel hover treatment
Saved Brief items SHALL use the same Manuscript hover background as channel rows, including their delete-control area, with the corresponding dark appearance token and keyboard focus treatment.

#### Scenario: Hover or focus a saved Brief item
- **WHEN** a user hovers a saved Brief item or focuses its link or delete control
- **THEN** its row uses the channel hover background and the existing delete control remains operable

### Requirement: Creation buttons share an icon
New conversation and New message SHALL use the same existing edit_square icon.

#### Scenario: Creation controls
- **WHEN** the user views the New conversation or New message button
- **THEN** both show edit_square with their own labels

### Requirement: Ask shares the Inbox thread reader geometry

For every source, Ask SHALL use the same complete reader assembly and source-specific Content presentation, including the shared frame and source dispatch, used by Inbox and Content. A chat or email thread SHALL retain: compact source-specific native thread heading, subordinate source/account/date, Close, exact-message Mark unread, exact selected-message marker, message actions, attachment controls, discussion disclosures, email collapse behavior and independent reader scrolling. The Previous/Next/Latest target-navigation row and pane-header read toggle SHALL be absent in both hosts. Manual chronological history controls and exact selected-message markers SHALL remain; Ask SHALL not claim Inbox qualification. At desktop widths above 900 CSS pixels, Ask and the reader SHALL divide the content workspace beside the sidebar as the Inbox list and reader do: Ask takes 3 parts and the reader 5 parts, and Ask SHALL NOT be narrower than the smaller of 444 CSS pixels and half of the workspace. The reader width SHALL match Inbox's split-state reader width at the same window size. Inbox expansion SHALL NOT change Ask's width or add an expansion control to Ask. The Ask and source reader layout SHALL replace the saved session list while a source is open. Closing the source SHALL restore the saved list and Ask conversation. At 900 CSS pixels and below, the open reader SHALL occupy the available content width and Close SHALL return to the preserved Ask view. Colors, typography, padding, toolbar positioning and supported controls SHALL share Inbox's presentation in light/dark appearance and high zoom.

#### Scenario: Desktop parity

- **WHEN** the same source thread is opened in split Inbox and beside Ask at 1440 by 900
- **THEN** reader widths agree within 2 CSS pixels, Ask is 444 CSS pixels wide within 2 CSS pixels, and the shared header, native content, typography and actions have the same presentation

#### Scenario: Return to Sources

- **WHEN** a desktop Ask thread reader is closed
- **THEN** Ask returns to the saved list and conversation with its reading position and follow-up draft

#### Scenario: Compact and zoom

- **WHEN** a thread opens at a viewport width of 900 CSS pixels or below, including 200 percent zoom producing that width
- **THEN** the reader fills the available content area, controls stay reachable without horizontal page overflow, and Close returns to the preserved Ask view

#### Scenario: Independent scrolling

- **WHEN** the user scrolls a long thread while the Ask answer is visible beside it
- **THEN** only the thread's reading position moves and its compact header remains sticky as in Inbox

#### Scenario: Shared live reply presentation

- **WHEN** a supported live thread opens beside Ask
- **THEN** its compact header and reply tray follow inbox-conversations, while Ask retains its existing authorization, geometry and absence of Inbox-only stars

#### Scenario: Frozen evidence is unchanged

- **WHEN** Ask shows a frozen source copy
- **THEN** it gains no reply tray, draft or provider action

### Requirement: Approved readers share Manuscript typography and density

The approved reader references SHALL be the ten selected images identified in the archived redesign-source-readers design record, covering all twelve sources. Readers SHALL reuse local Manuscript fonts, semantic colors, focus treatment and geometry; full-page titles SHALL retain Display (40 CSS pixels), embedded pane titles SHALL use Reader heading (28), section headings Title (20), body/controls Body (15), and metadata Small (13.33). The title SHALL use the available pane width beside the close control, with source/account/date subordinate. Reader sheets SHALL use the white surface and its dark equivalent; incoming chat bubbles SHALL use the sheet and outgoing iMessage/WhatsApp bubbles SHALL use ink with inverse text. Slack SHALL use a flat compact transcript with short inline times. Its Contact, Chat and Inbox timelines SHALL use 36 px rounded-square avatars. Bubble attribution and short times SHALL sit outside the bubble. Routine duplicate headings and visible selection banners SHALL be absent, while accessible selection anchors remain. Reader attachment and Mark unread controls SHALL use the approved blue interaction treatment with corresponding accessible dark tokens. Source-card avatars SHALL retain square geometry; chat avatars/bubbles SHALL use the documented conversation exceptions. Import details SHALL be a subordinate collapsed-by-default disclosure, while errors and source/body coverage warnings remain visible. Synthetic mock content, debug copy and "Design preview" footers SHALL not ship.

#### Scenario: Compact and dark readers

- **WHEN** any reader is used at compact width, 200 percent zoom or in dark appearance
- **THEN** titles wrap, body/tables/filenames remain readable, essential controls and disclosure focus remain reachable, and no horizontal page overflow or hover-only action prevents use

#### Scenario: Reproducible comparison across sources

- **WHEN** implementation acceptance is recorded
- **THEN** reference-sized comparisons identify the exact approved image and implementation revision for each source, separately report dark/compact/error checks and document justified deviations for actual data or source capabilities

#### Scenario: Clean reading hierarchy

- **WHEN** a cited email or chat is opened
- **THEN** its title is prominent, selected content remains accessible without a large visible selection banner, and no duplicate Email thread heading or generic context row interrupts reading

### Requirement: Shell icon actions preserve shared control states

Back, Forward and Open navigation SHALL retain accessible names, visible focus and the existing Manuscript action states. Their compact targets SHALL remain 32 CSS pixels square, with the existing coarse-pointer enlargement. Disabled and busy states SHALL remain distinct. Consolidation SHALL preserve other controls and native activation behavior.

#### Scenario: Available and unavailable traversal

- **WHEN** a user activates Back or Forward, or reaches a trail boundary
- **THEN** available controls retain full destination names and platform shortcuts through their accessible names and tooltips
- **AND** each activation traverses the existing trail once
- **AND** unavailable controls remain visible, disabled and muted with their existing geometry

#### Scenario: Compact navigation opens and dismisses

- **WHEN** a user opens navigation from the compact app bar and dismisses its sheet with Escape
- **THEN** the toggle retains its accessible name, expanded state and relationship to the sidebar
- **AND** focus returns through the existing toggle ref

#### Scenario: Appearance and pointer changes

- **WHEN** the shell uses either appearance, keyboard focus, reduced motion or a coarse pointer
- **THEN** the controls retain existing semantic colors and visible focus
- **AND** coarse-pointer targets remain at least 44 CSS pixels square
- **AND** compact layouts and 200 percent zoom do not obscure essential controls

#### Scenario: Existing controls remain compatible

- **WHEN** an existing labeled, icon, link-composed or composer control uses its established interface
- **THEN** its size, button type, ref, keyboard behavior and disabled or busy policy remain unchanged
- **AND** editor selection and focusable unavailable explanations remain with their existing owners

### Requirement: New contact fields associate their feedback

Name and Identities in New contact SHALL associate their visible labels and available feedback with their actual native inputs. Name SHALL expose its required indication. An identity preview error SHALL expose invalid state and its existing explanation. These associations SHALL preserve current input, validation, Contact creation and dialog behavior.

#### Scenario: Required name

- **WHEN** the New contact dialog opens
- **THEN** the native Name input retains its accessible name and exposes that a value is required
- **AND** the required indication is visible without adding a browser validation or submission path

#### Scenario: Identity hint and error

- **WHEN** the identity input has no preview error
- **THEN** its description includes the existing hint
- **WHEN** the existing preview rejects a typed identity
- **THEN** the input exposes invalid state and its description includes the existing error
- **AND** the current name, relationship, typed identity, accepted identities and placement choices remain intact

#### Scenario: Feedback recovers

- **WHEN** the existing controller clears an identity preview error
- **THEN** the input no longer exposes invalid state or a stale error reference
- **AND** its current hint remains associated

#### Scenario: Keyboard and native input behavior

- **WHEN** a user types, composes text, selects a relationship suggestion or uses the identity input's existing Enter action
- **THEN** the same native inputs and existing handlers retain their behavior
- **AND** no wrapper commits, validates, submits, clears or persists text independently

#### Scenario: Pending or refused creation

- **WHEN** Contact creation is pending or its existing controller refuses a write
- **THEN** the existing action policy and error remain in effect
- **AND** the dialog retains its entered values without an automatic retry

#### Scenario: Appearance and layout

- **WHEN** the dialog uses light or dark appearance, a narrow viewport, long feedback or 200 percent zoom
- **THEN** fields retain existing Manuscript type and native control chrome
- **AND** labels, feedback and essential actions remain readable and reachable

### Requirement: Contact detail fields associate their existing guidance

Name in Brief and the Attach identity value field SHALL associate their visible labels and existing guidance with their native inputs.
Attach identity errors SHALL remain announced and associated with the value field without treating every save refusal as invalid syntax.
The fields SHALL preserve existing editing, validation, save, cancellation and permission behavior.

#### Scenario: Name guidance and native editing

- **WHEN** a user edits Name in Brief
- **THEN** the input retains its label, automatic-name hint, maximum length and native text selection
- **AND** blur, Enter and Escape retain their existing save or restore behavior
- **AND** the optional name does not gain required validation

#### Scenario: Identity validation and stale holders

- **WHEN** an identity check rejects text or an attachment save refuses changed holders
- **THEN** the existing error is announced and associated with the value input
- **AND** the typed value and the existing preview, placement and recheck behavior remain under their current rules
- **AND** a holder conflict does not become an invalid-syntax claim

#### Scenario: Error recovery and held Contact

- **WHEN** the existing controller clears an identity error or a Contact decision holds writes
- **THEN** stale error references disappear when their error disappears
- **AND** held controls retain their existing disabled behavior
- **AND** a refused save preserves typed values and does not retry automatically

### Requirement: Inbox conversation stars retain independent keyboard actions

The Inbox row star SHALL be a small icon button beside More. More SHALL only
hold the other eligible row actions. The two row buttons SHALL use 28 CSS pixel
targets for fine pointers and at least 44 CSS pixel targets for coarse
pointers. The reader star SHALL retain its 32 CSS pixel target for fine
pointers and at least 44 CSS pixels for coarse pointers. Both star buttons
SHALL expose a toggle name, pressed state, visible focus and tooltip. No
read-only source star SHALL show on a row or in a reader. Conversation stars
SHALL remain distinct from exact-message stars in what they select; provider
writes SHALL follow message-stars consent.

Every star control (Inbox row, Inbox reader, exact-message Star and the
compact favorite button) SHALL use these states and no others:

| State | Glyph | Color |
| --- | --- | --- |
| Not starred | outline | Muted |
| Not starred, pointer on the star | outline | Ink |
| Starred | filled | Ink |
| Starred, pointer on the star | filled | Muted |
| Keyboard focus | as its state | the standard Focus outline |
| Unavailable or disabled | outline | Input |

A star control SHALL have no background fill and no border in any state. A star
SHALL NOT use Rubric Red.

The row's More button SHALL use the same treatment: Muted at rest, Ink under
the pointer and while its menu is open, the standard Focus outline, and no
background fill or border in any state.

Row layout:
- The order SHALL be the date, the star, then More at the row's end edge.
- While the row has no pointer, no focus inside it, no open menu and no open
  sender card, More SHALL
  be hidden and a not-starred control SHALL be hidden. The row SHALL keep no
  space for a hidden control: the date SHALL sit at the row's end edge, or
  directly before a set star.
- On row hover, focus inside the row (by keyboard or by pointer), or while its
  menu or its sender card is open, the
  star and More SHALL show and the date SHALL move toward the start to make
  room. The row's height and its other lines SHALL NOT change.
- On a coarse pointer, the star and More SHALL always show.

#### Scenario: Row activation stays separate

- **WHEN** a user selects the star button beside the date
- **THEN** the star changes once without selecting the row or marking its conversation read
- **AND** the row keeps its own stable focus target, date and two-line presentation
- **AND** the filled star stays visible
- **AND** focus moves to the list if removing the star removes its row

#### Scenario: Pointer on a star

- **WHEN** the pointer moves onto a not-starred control and then onto a starred control
- **THEN** the first glyph changes from Muted to Ink and the second from Ink to Muted
- **AND** neither control shows a box

#### Scenario: Row at rest and under the pointer

- **WHEN** a not-starred row and a starred row have no pointer and no focus
- **THEN** the first shows its date at the end edge with no control, and the second shows its date and then a filled star at the end edge
- **AND** when the pointer enters either row, the star and More show at the end edge, the date moves toward the start, and the row's height does not change

#### Scenario: More under the pointer and open

- **WHEN** the pointer moves onto More and the user opens its menu
- **THEN** the glyph changes from Muted to Ink with no box, and More and the star stay visible while the menu is open, also after the pointer leaves the row

#### Scenario: Reader shortcut and read-only origins

- **WHEN** a reader shows a conversation whose only star is a source star
- **THEN** one star control shows, set, and S removes the star under inbox-filters
- **AND** S retains its existing exclusions for fields, menus, dialogs, modified keys and held keys
- **AND** an unknown origin does not imply a set conversation star

#### Scenario: Failed and overlapping saves

- **WHEN** a conversation star save fails or answers after a newer choice
- **THEN** the existing latest-choice rule controls rollback
- **AND** failure keeps the existing alert and explicit Retry action
- **AND** no control wrapper disables or retries by itself

### Requirement: Mail attachment actions preserve source availability

Mail attachment Reveal and Save a copy SHALL be text items in the chip's menu. Retry and Cancel SHALL be icon buttons with an accessible name and a tooltip. Every action SHALL retain its filename association and native keyboard activation.
Ready, failed, unavailable, disconnected and active-transfer states SHALL retain their existing supported actions and explanations.
Mail chips SHALL use an Outline border, an Ink filename, Hover Wash under the pointer and visible focus across shared reader hosts. Attachment rows of the other sources SHALL preserve the existing blue reader interaction treatment.

#### Scenario: Ready file and exact action

- **WHEN** a user activates a downloaded mail attachment action
- **THEN** Reveal and Save a copy, chosen from the chip's menu, retain their platform labels and address that attachment's stored ID once
- **AND** filename activation retains its existing PDF, media or reveal behavior
- **AND** all actions remain associated with the full filename

#### Scenario: Recovery and transfer states

- **WHEN** a file fails, needs a source download, loses its connection or has an active transfer
- **THEN** the existing source state determines Retry, Reconnect to retry, Cancel and progress text
- **AND** disabled recovery cannot dispatch an action
- **AND** these action controls do not start a transfer merely because they receive focus or mount

#### Scenario: Shared hosts and source exceptions

- **WHEN** the same mail detail opens in Content, Inbox or a live Ask reader
- **THEN** its supported attachment actions retain the same behavior and accessible associations
- **AND** an Outlook cloud link remains a link with no private-file action
- **AND** draft, send and media authorization owners remain unchanged

#### Scenario: Narrow and alternate appearance

- **WHEN** the pilot controls appear in light or dark appearance, at compact width, with long text or at 200 percent zoom
- **THEN** labels, filenames, feedback and essential actions stay readable and reachable without horizontal page overflow
- **AND** reduced motion and visible keyboard focus retain their existing behavior

### Requirement: Brief shares Inbox's workspace proportions

The desktop Brief workspace SHALL use Inbox's 3 to 5 list and conversation split. At a 1440 CSS pixel window with the 256 CSS pixel sidebar, the panes SHALL measure 444 and 740 CSS pixels. The workspace SHALL follow Inbox's minimum list width, compact single-pane behavior and independent scrolling. The selected row SHALL use the Manuscript selected-row treatment. The preview SHALL use the Body Line role and Ink Soft color.

#### Scenario: Match Inbox at desktop width
- **WHEN** Inbox and Brief show both panes at the same desktop window width
- **THEN** their list and reading pane widths agree

#### Scenario: Compact and high zoom
- **WHEN** Brief is at Inbox's compact layout width
- **THEN** one pane fills the workspace and the current controls remain reachable

### Requirement: The messaging rail uses the shared control geometry

The New message fill SHALL match active Prioritized in Inbox. In the collapsed rail New message SHALL be a 40 CSS pixel square with the same fill and its icon only. Manage sources SHALL sit on the right of the 32 CSS pixel Favorites band. Keep 16 CSS pixel source marks, 5 CSS pixel overlap and the 200 CSS pixel menu. In the People list of the wide navigation, the Favorites and Recent labels and their row icons SHALL start 24 CSS pixels from the sidebar's left edge, half of the inset of the People label. In the People menu of the collapsed rail they SHALL use a 16 CSS pixel inset. Recent SHALL use the Favorites label role. Channel marks SHALL keep their grayscale and opacity rules. A count badge in the collapsed rail SHALL use the Rubric Red fill with Surface text at the top right of its icon.

#### Scenario: Show sources
- **WHEN** the user opens Manage sources in the People list
- **THEN** the source marks and menu use the specified sizes
- **AND** the trigger shows no chevron while at least 1 source is selected, and a chevron alone when none is selected
- **AND** conversation and file controls keep their local assets, Surface roles and focus treatment

#### Scenario: Rows under People
- **WHEN** the People list is open in the wide navigation
- **THEN** the Favorites label, the Recent label and each row icon start 24 CSS pixels from the sidebar's left edge

#### Scenario: Badge in dark appearance
- **WHEN** the left navigation is collapsed in dark appearance with 8 unread conversations
- **THEN** the Inbox badge shows 8 with a contrast ratio of at least 4.5 to 1 against its fill

### Requirement: Primary navigation includes Priorities and Assistant

The desktop and compact sidebar SHALL list Priorities, Inbox, Assistant, Knowledge and People. Inbox SHALL use the shared destination and unread count in inbox-filters. The current destination SHALL carry the 2px Rubric Red rule in the wide navigation. In the collapsed rail the current destination SHALL be a 40 CSS pixel square on Surface with a 1 CSS pixel Rule border and no red rule. Settings SHALL remain accessible. Priorities, Ask and Content addresses, Search and Search-to-Ask actions SHALL remain reachable. The old `/today` address SHALL open Priorities. Debug SHALL remain reachable at its address and from Settings → Search.

#### Scenario: Sidebar at both widths
- **WHEN** a user opens the sidebar at a desktop or compact width
- **THEN** Priorities, Inbox, Assistant, Knowledge and People appear in that order. Settings is reachable and Content is in Settings

#### Scenario: Current destination in the rail
- **WHEN** the left navigation is collapsed with the Inbox open, in light or dark appearance
- **THEN** the Inbox icon sits in a bordered square on Surface and the other rail icons have no border

#### Scenario: Debug from Settings
- **WHEN** the user opens Settings › Search and follows its debug link
- **THEN** the Debug page opens

#### Scenario: Unread count in the sidebar
- **WHEN** the source choice is All sources with the filters hidden, Gmail has 3 unread Inbox items, Messages has 2 and a third account is pending deletion with 4
- **THEN** the sidebar's Inbox shows 5, and reading one of them in the Inbox reader lowers it to 4 after the next count read

#### Scenario: Existing deep links
- **WHEN** the user opens `/`, `/today`, `/ask`, a saved Ask session URL or a Content link
- **THEN** the existing page or record remains usable, and Ask URLs mark Assistant active without automatic submission

#### Scenario: Ordinary launch
- **WHEN** a fresh profile opens without a saved location
- **THEN** Priorities opens and the message conversation rail stays available

### Requirement: Knowledge is a shared navigation destination

Brief SHALL show Knowledge immediately above People in the wide sidebar, collapsed rail and compact navigation. It SHALL use the shared destination, current-page marker, search bar, account-mode control and Settings control. Knowledge SHALL use Inbox's compact title, toolbar and split-reader geometry at the same widths.

#### Scenario: Switch from Inbox to Knowledge

- **WHEN** the user opens Knowledge from Inbox at a split width
- **THEN** Knowledge is marked current and the shell, account mode and search field stay in place
- **AND** the library has its own view and filters

### Requirement: The Priorities page follows the Manuscript design system
The Priorities page SHALL use the Manuscript type roles, tokens, square geometry, focus treatment and responsive behavior of the other in-scope presentations. Where another requirement of this capability names Today as an in-scope presentation or as a navigation destination, it SHALL mean the Priorities page. The page SHALL draw the 4 quadrants, the priority lines, the Today marks and its own controls only: no placeholder for tasks, time blocks or a calendar. New shared components of the page and of the Inbox priority groups SHALL be documented in the design system.

#### Scenario: Reference width
- **WHEN** the Priorities page is viewed at 1440 by 900
- **THEN** the 4 quadrants show in 2 rows of 2 with the shared sidebar and top bar, and its type and controls use the existing roles and tokens

#### Scenario: Compact width and keyboard
- **WHEN** the page is viewed at a compact width or at 200 percent zoom and operated with a keyboard
- **THEN** the quadrants stack in their order, each control stays reachable and labelled, and no content needs horizontal scrolling

### Requirement: Inbox retains actual source state

Inbox SHALL retain its explicit source and account scope and its grouped
conversation reader in the reference split. The latest approved Inbox header
and row actions canvas SHALL guide the controls. The Manuscript design system
SHALL own type roles and tokens.

The title band SHALL show the current view at the left. The shared sidebar owns New message. All SHALL omit the routine scope/count subheading. The subnav
SHALL center Sources, put the available mode switch at the left, and group
Filters and the available Sort at the right. Drafts & Sent SHALL retain its
Drafts and Sent tabs and counts. Errors, changed source, pending deletion,
access denials, no connected source and disconnected guidance SHALL remain
visible in the list.

The closed Sources trigger SHALL show its label and a chevron without provider
logos. It SHALL add one warning shape for actionable source failure. Its
accessible name SHALL retain the real status summary. The unified Sources
popover SHALL offer scopes and account choices, provider marks, existing
counts, timestamps and source details, Inbox views, Refresh Inbox, and the
available recovery link. Click, keyboard activation and the existing hover
behavior SHALL open this popover. Healthy, busy, disconnected, unavailable
and permission states SHALL remain distinct. A failed enabled source SHALL
NOT produce a healthy check timestamp. Retained messages SHALL remain
available under existing access rules.

The source star SHALL remain a read-only Muted mark. A set Brief star SHALL use a filled Ink glyph. The eligible star button SHALL
sit between the date and More.

The Inbox reader SHALL use the compact source-specific header of inbox-conversations. The actual native conversation or email-thread title SHALL remain prominent in the 28px Reader heading role. Source/account/date SHALL stay subordinate and Close SHALL remain reachable. Inbox SHALL also retain its functional source/Brief star control and S shortcut; Ask SHALL NOT expose that Inbox-only star control. Previous/Next/Latest target navigation and the header Mark as read/unread control SHALL be absent. Exact-message Mark unread SHALL appear on each message, while U retains the selected-record toggle. Escape SHALL respect popups and controls, then collapse an expanded reply tray, then restore an expanded reader, and otherwise Close. Each attention/selected-message marker SHALL use a labelled accessible treatment; red side rules SHALL retain their documented place/selection meaning and blue SHALL retain interaction meaning. Chat originals SHALL expose their own native reply disclosures, and email context headers SHALL be independently expandable around the selected message. At compact widths the reader SHALL replace the list with a reachable Back/Close action; at desktop widths it SHALL use the split by default and support explicit Expand reader and Restore split view under inbox-conversations. With no record open, the reader pane SHALL show a title, a one-line explanation and the Ask draft composer, and no "Not in Brief yet" line or suggested questions.

Denied access, indexing where applicable, partial imports, retained data, source failures and empty data SHALL remain distinguishable.

#### Scenario: Reader failure in the new frame

- **WHEN** an Inbox record or its attachment cannot be read
- **THEN** the actual error and existing supported recovery remain visible and closing the reader restores a stable conversation focus target

#### Scenario: Inbox toolbar

- **WHEN** the user opens Inbox on All sources
- **THEN** the title reads Inbox, the subnav centers Sources beside the mode switch, and status and Refresh Inbox are available within Sources

#### Scenario: Toolbar outside All and Unread

- **WHEN** the user opens Drafts & Sent
- **THEN** the subnav centers Sources without Prioritized / Standard or Sort, and the list shows Drafts and Sent tabs with their counts

#### Scenario: Reader source bar

- **WHEN** the user opens a Gmail record in a split Inbox reader, leaves its tray collapsed and presses Escape
- **THEN** the reader showed a compact header with its native thread title in the Reader heading role and subordinate Gmail/account/date facts, no target-navigation row or header read toggle, and exact-message unread controls plus the functional Inbox star, and Escape closed it, returning focus to the grouped row

#### Scenario: Compact thread reply

- **WHEN** a user opens an attention reply at compact width or 200 percent zoom
- **THEN** the correct original and exact reply marker are reachable, reply disclosures and per-message controls work with a keyboard, and Close restores the group without horizontal overflow

#### Scenario: One source needs reconnection

- **WHEN** Gmail is healthy and Outlook needs sign-in
- **THEN** Sources shows one warning shape, its accessible name names the failure, and the popover retains the Outlook status and recovery

#### Scenario: Keyboard and hover share source details

- **WHEN** the user activates source status with Enter, Space, pointer input or the existing hover delay
- **THEN** the same unified Sources popover opens with the current details and recovery links

#### Scenario: Source status has distinct nonhealthy states

- **WHEN** source status is busy, disconnected, unavailable or permission-denied
- **THEN** its real state remains accessible, without a false healthy timestamp or loss of retained readable messages

### Requirement: The accounts mode menu shares the footer row with Settings
The sidebar footer SHALL be one row: the accounts mode menu, then Settings as a gear with the accessible name "Settings". The menu's trigger SHALL have no border and no fill of its own on the sidebar, SHALL show the mode's icon, the mode's name and a chevron, and SHALL never wrap or overlap Settings at supported desktop and compact widths, in light and dark appearance and at 200 percent zoom. Its accessible name SHALL be "Accounts: " followed by the mode's name. Its menu SHALL offer All accounts, Work and Personal as one choice.

#### Scenario: Appearance
- **WHEN** the sidebar opens in light or dark appearance at desktop or compact width
- **THEN** the trigger reads "All accounts" with its icon and chevron on the sidebar's background, with no border, and Settings is a gear at the end of the same row

#### Scenario: Choice
- **WHEN** the user opens the menu and chooses Work
- **THEN** the trigger reads "Work" and the menu marks Work as the chosen mode

### Requirement: Message text starts directly below sender metadata

An Inbox message with sender metadata SHALL place its first body line directly below that metadata. Keep normal source-specific spacing and intentional paragraphs in the message body.

#### Scenario: Read messages across providers

- **WHEN** the user reads a direct message, channel message, thread reply or email with sender metadata
- **THEN** the reader leaves no blank layout row before the body
- **AND** the message actions remain reachable without covering the sender or body

### Requirement: Direct messages have a left inset

An Inbox direct message SHALL leave a visible inset between its leftmost avatar or leading content and the boundary of its message list.

#### Scenario: Read a direct message at a compact width

- **WHEN** a direct message is visible in the Inbox reader at a compact width
- **THEN** its avatar or leading content has a left inset and the row fits the reader

### Requirement: Reaction counts retain Ink on hover

An emoji reaction count SHALL keep its Ink text color when its chip has pointer hover. The chip SHALL retain its existing hover, focus and activation states.

#### Scenario: Hover a reaction

- **WHEN** the pointer moves over an emoji reaction in a message
- **THEN** the count keeps its resting Ink color

### Requirement: Assistant collapse belongs in the dock heading

The open Assistant dock SHALL show one Collapse Assistant control at the right edge of its tinted Assistant heading. History and New chat SHALL remain in the dock toolbar.

#### Scenario: Collapse and reopen Assistant

- **WHEN** the user activates Collapse Assistant in the top bar
- **THEN** the dock collapses and focus returns to the launcher
- **AND** reopening the dock restores the current session and draft

### Requirement: The top-bar Search field is centered and limited to the Inbox list width

At desktop widths Brief SHALL show the top-bar Search field centered in the top row. The field SHALL be at most as wide as the Inbox list pane is at the same window width. While the Assistant is open, the field SHALL be centered in the space between Back and Forward and the Assistant header, and its maximum width SHALL be the width of the Inbox list pane beside the open Assistant. At compact widths the field SHALL fill the row as before. Back and Forward SHALL stay directly before the field in reading order, and the Assistant control SHALL stay after it.

#### Scenario: Desktop width, Assistant closed
- **WHEN** the window has a desktop width and the Assistant is closed
- **THEN** the Search field's center is the top row's center and its width equals the Inbox list pane's width

#### Scenario: Assistant open
- **WHEN** the user opens the Assistant at a desktop width
- **THEN** the Search field is centered in the space left of the Assistant header and is not wider than the Inbox list pane

#### Scenario: Compact width
- **WHEN** the window has a compact width
- **THEN** the Search field fills the row between Back and Forward and the Assistant control

### Requirement: The Inbox sender card uses the contact-first layout
The Inbox sender card SHALL be 356 CSS pixels wide at the reference desktop width. It SHALL use the approved contact-first hierarchy, existing Manuscript tokens and square card shape. At smaller widths or high zoom, it SHALL remain inside the window and keep all essential controls readable and reachable.

#### Scenario: Resolved Contact at reference width
- **WHEN** a user opens a sender card for 1 resolved Contact at the reference desktop width
- **THEN** the card is 356 CSS pixels wide
- **AND** the Contact identity and profile appear above muted source details and the divided Attention rules area

#### Scenario: Long source details at compact width
- **WHEN** the source account and conversation name exceed the available line width
- **THEN** the details wrap at the bottom right of the identity area without horizontal overflow
- **AND** profile access, the attention choices and Reset when eligible remain reachable

#### Scenario: Keyboard access at high zoom
- **WHEN** the user opens the card by keyboard at high zoom
- **THEN** its focus order reaches profile access, each eligible attention choice, Reset when eligible and the help disclosure
- **AND** the card stays inside the window and scrolls when necessary

### Requirement: Share connection progress with the Sources popover

The Sources indicator and popover SHALL use the same evidence and retry times as Settings for the same accounts. The indicator SHALL distinguish progress, temporary delays and confirmed problems with text and shape. The popover SHALL offer “Check all connections” and retain existing recovery links.

#### Scenario: Connected account with delayed mail
- **WHEN** every visible account is verified but one mail sync has a retry delay
- **THEN** the popover reports the connected count, affected service, last sync and next sync attempt
- **AND** the indicator does not claim all services are healthy

#### Scenario: Keyboard or assistive technology
- **WHEN** the user opens Sources with the keyboard and starts a check at 200 percent zoom
- **THEN** progress and recovery controls remain readable and reachable without reliance on color or motion
- **AND** Brief announces meaningful state changes without announcing each countdown tick or moving focus
