# Ask Chats Specification

## Purpose
Make Ask and its chats a standard, always-available part of Brief, keep tool-driven chats as the user's own record, and remove chats left by the retired review-based flow.

## Requirements

### Requirement: Ask is always available
Ask SHALL remain available through every `/ask` route, the Search handoff, saved Ask sessions, existing Ask draft links and the Ask pane of a Contact's page (contact-ask). The Assistant destination SHALL open the Ask workspace. The workspace SHALL include Contact-linked sessions. Opening an Ask route SHALL mark Assistant as the active destination.

There SHALL be no setting, preference or environment variable that disables Ask. Ask's Settings entry (backend, models, instructions) SHALL always be shown. Main SHALL answer every Ask request; nothing SHALL refuse one as disabled. A refusal because the selected backend is not configured (ask-backends) is not a disabled Ask: the page, its saved sessions, the Contact page's Ask pane and its Settings entry stay available.

Brief conversations SHALL be ordinary app-wide Ask sessions, never implicitly scoped by Chat source/account selection and never a reintroduced Brief card or worker. A Contact-linked session SHALL be focused on its Contact only by the explicit, visible focus contact-ask describes, never by a tool restriction. The Ask page and the Contact page's Ask pane SHALL state that Ask reads every connected source and that the Chat source or account selection does not limit it. That statement SHALL be shown on a new and on a saved session and SHALL NOT change with the Chat selection.

#### Scenario: Fresh profile
- **WHEN** Brief opens a new profile
- **THEN** Brief opens with an empty session list and the composer for a first question

#### Scenario: Profile that had Ask off
- **WHEN** Brief opens a profile saved by an earlier version with Ask switched off
- **THEN** saved Ask sessions remain accessible from Brief. The retired Ask switch is ignored

#### Scenario: No switch in Settings
- **WHEN** the user opens Settings
- **THEN** there is no Ask on/off switch, and the Ask backend, model and instructions are shown

#### Scenario: Existing Ask entry points
- **WHEN** the user opens a saved Ask session, follows an Ask draft link, presses ⌘↵ in the Search dropdown or asks from a Contact's page
- **THEN** the corresponding Ask page, pane or explicit submission works under its existing rules, and needs no dedicated sidebar Ask link

#### Scenario: Contact-linked session in the Brief rail
- **WHEN** the user asked about Jonas Berg from his Contact page and later opens Assistant
- **THEN** the Brief list shows that session by its opening question. Opening it shows the full session at `/ask/:chatId`

#### Scenario: App-wide Brief conversation
- **WHEN** Slack is the only selected Chat source and the user starts a Brief conversation
- **THEN** Ask retains access to every source its existing tools authorize, with unchanged backend choice, disclosure, streaming, branches and frozen evidence

#### Scenario: Scope is stated
- **WHEN** Chat is filtered to one Messages account and the user opens New conversation, a saved Ask session or a Contact's Ask pane
- **THEN** each says Ask reads every connected source and is not limited by the Chat selection, and the same words appear with no Chat filter

#### Scenario: Unconfigured backend is not a disabled Ask
- **WHEN** the selected cloud backend has no key and the user opens `/ask`, a saved session, a Contact's Ask pane or Ask settings
- **THEN** each opens normally with its saved content, and only sending is unavailable with the configuration guidance

### Requirement: Chats are the user's own record

Disconnect, Clear index and Rebuild index SHALL preserve generated questions, answer prose and branch structure. Source evidence SHALL follow source-record-lifecycle: Keep retains source versions; account Delete or Delete from Brief purges affected source content and replay representations across every branch while leaving content-free tool status and citation mappings. Deleting a chat SHALL remove its associations without deleting the independently owned source versions.

#### Scenario: Delete a source's data

- **WHEN** the user disconnects Gmail and deletes its data after an answer read Gmail records
- **THEN** the chat and generated answers remain, affected citations say Deleted from Brief and all affected source versions and source-bearing tool replay content are purged

### Requirement: Review-flow chats are removed on upgrade
Upgrading a profile SHALL delete, once, every chat created before tool-driven Ask was installed on that profile (migration 031), with its messages, tool calls and saved copies. Chats created with tool-driven Ask SHALL be kept unchanged. A profile created with tool-driven Ask SHALL lose no chat.

#### Scenario: Mixed profile
- **WHEN** a profile holds two chats from the review-based flow and one tool-driven chat, and Brief upgrades it
- **THEN** only the tool-driven chat remains, with its messages, tool calls and copies

#### Scenario: New profile
- **WHEN** a profile created by this version upgrades later
- **THEN** no chat is deleted

### Requirement: Ask tool activity reports the result it actually stored

The Ask activity view SHALL summarize a completed tool call from its stored result and status, not solely from the number of frozen record IDs. A successful `brief_context`, `find_people`, or `get_contact` call with useful metadata SHALL not be labelled “0 records.” A `search` or `list_records` call with zero records SHALL be labelled as a zero-record result in its effective indexed scope; indexing or other incompleteness SHALL remain visible. A failed call SHALL show its error. Expanding any completed call SHALL let the user inspect its arguments, the exact sent result materialized safely from its retained version references, with explicit unavailable segments for purged evidence, and links to any frozen records without re-querying live sources. Legacy saved calls SHALL remain readable where retained, even if their result shape differs. Purge SHALL remove source-bearing metadata as well as bodies from activity and replay. When a legacy mixed result cannot be safely separated, its entire source-bearing result SHALL become unavailable rather than risking a partial leak; unaffected independent tool calls remain readable.

#### Scenario: Contact lookup without a record

- **WHEN** `find_people` returns three Contacts and freezes no Content record
- **THEN** the activity view reports three Contacts and makes their stored result inspectable instead of saying “0 records”

#### Scenario: Empty scoped listing while indexing

- **WHEN** `list_records` returns no records while indexing remains active
- **THEN** the view reports zero records in that scope and shows the incomplete state, without implying the source contains none

#### Scenario: Historical result after source deletion

- **WHEN** a chat's source is proven deleted at source after a successful tool call
- **THEN** the activity view still displays that call's saved result and any frozen source links under the Deleted at source behavior while retained

#### Scenario: Local purge in one of several branches

- **WHEN** a record used by completed tool calls is deleted from Brief
- **THEN** every branch's activity shows Deleted from Brief for the affected evidence, preserved generated answers stay readable and follow-up or regenerate does not replay the purged source payload

### Requirement: Ask answers render Markdown during streaming and replay
Ask SHALL render each assistant answer through the shared Markdown viewing behavior from its first text delta through completion and saved replay, in every existing Ask presentation. Each delta SHALL format the accumulated text without waiting for the answer to finish. Incomplete Markdown SHALL remain readable and become formatted as syntax completes. Formatting SHALL preserve stored text, Copy's existing raw-answer behavior, tool activity, notices, route labels, Stop, regeneration and branch controls; it SHALL NOT initiate or duplicate a model request.

#### Scenario: Formatting before completion
- **WHEN** an active answer receives a complete heading and list followed by an unfinished code fence, emphasis span, link or table
- **THEN** the complete structures are formatted while the answer still streams, unfinished content stays readable and Stop remains usable
- **AND** later deltas complete the formatting without losing earlier answer text

#### Scenario: Stop or provider failure
- **WHEN** an answer is stopped, interrupted or fails after returning partial Markdown
- **THEN** its available text stays readable with the correct notice or error and existing Retry or Regenerate actions

#### Scenario: Saved answer and branch navigation
- **WHEN** an answer completes, the page reloads or the user changes its branch or Ask presentation
- **THEN** the selected answer uses the same Markdown interpretation and source mapping without duplicate submission or stream subscriptions

### Requirement: Markdown answers preserve validated citations

Ask citations in prose SHALL retain numbered chips and source links authorized by records received on the displayed branch. A repeated citation SHALL reuse its first-appearance number across headings, paragraphs, lists, blockquotes and table cells. A validated record citation SHALL open its current Content in Ask’s right pane using the complete shared reader assembly. A chat or email message SHALL reveal the exact accessible held message in its account-scoped native thread. Archived, outgoing and other non-Inbox messages SHALL remain readable there without requiring a qualifying Inbox message or changing Inbox membership. Other source citations, including Slack profile cards, SHALL open their current source-specific detail in the same pane. View saved copy SHALL retain the exact authorized evidence destination. Deleted-at-source citations SHALL remain authorized historical evidence. Deleted-from-Brief citations SHALL keep their numbering and content-free identity, show Deleted from Brief, and expose no source content or independent fallback. Unknown IDs SHALL remain literal text without a link. A pending citation tail SHALL stay hidden during streaming and resolve when it arrives; an unfinished token in a terminal answer SHALL remain literal text. Citation tokens in inline or fenced code SHALL remain literal code and SHALL NOT produce interactive chips. Markdown-authored URLs SHALL NOT impersonate a validated citation.

#### Scenario: Citation spans stream chunks

- **WHEN** a citation arrives across deltas inside emphasized prose or a table cell
- **THEN** the pending token is hidden until complete, surrounding formatting remains readable and the completed valid citation gets its authorized source destination

#### Scenario: Repeated and invented IDs

- **WHEN** a valid messaging source is cited in several blocks and another citation names an ID never received by the model
- **THEN** the valid chips share one number and open the same exact held message within Ask, their answer-local source references match their order and the unknown placeholder stays literal

#### Scenario: Exact message in a channel or chat

- **WHEN** the user activates a validated citation to a held Slack channel, DM or group DM message, iMessage, WhatsApp, Gmail or Apple Mail message
- **THEN** Ask’s right pane opens the matching source and account, selects that exact record and reveals it within its native thread, including the correct native reply or quote context

#### Scenario: Context message

- **WHEN** a cited held message does not qualify for Inbox and its thread has no qualifying Inbox message
- **THEN** Ask opens the cited held message without adding an Inbox item or qualifying count; only the selected displayed target follows Ask’s link-read behavior

#### Scenario: Prioritized-only conversation

- **WHEN** a cited held message's conversation is absent from Standard Inbox but qualifies in a Prioritized bucket
- **THEN** its citation opens that exact message beside Ask without navigating to or altering that bucket

#### Scenario: Non-message source

- **WHEN** an authorized citation names a note, calendar, current card (including a current Slack profile card), Drive or Obsidian record rather than a Slack, iMessage, WhatsApp, Gmail or Apple Mail message
- **THEN** it opens current Content in the shared right-pane reader, with View saved copy opening the exact authorized frozen evidence

#### Scenario: Historical Slack card with no live subtype

- **WHEN** an authorized citation names a removed Slack profile card whose saved copy cannot distinguish it from a removed message
- **THEN** the pane reports current-content unavailability and offers that frozen saved copy without inventing a live Inbox message

#### Scenario: Literal code and forged link

- **WHEN** code includes a citation placeholder or ordinary Markdown contains a link to a saved-source route
- **THEN** code displays its literal placeholder and the Markdown link cannot become a citation or navigate to that local route

### Requirement: Follow-up questions continue the thread
An Ask chat SHALL keep its question box pinned below the thread, with the thread scrolling above it. A fresh visit SHALL open at the newest turn; a history return SHALL restore the valid prior reading anchor and unsent follow-up through the window-local navigation trail. The view SHALL follow a streaming answer until the user scrolls away from the bottom. Enter SHALL send, and Shift+Enter SHALL insert a new line. ⌘↵ SHALL also send. Nothing SHALL send during an input-method composition. A sent follow-up SHALL continue the displayed branch of the same chat, and the chat's saved sources SHALL accumulate across its answers. While an answer is streaming, the box SHALL accept typing but SHALL NOT send; its button SHALL offer Stop instead. The box SHALL name the model that will answer, with an "About this model" information button whose tooltip says where the records it reads go (ask-backends). When the selected cloud backend lacks its key, the box SHALL instead show the configuration guidance of ask-backends, SHALL accept typing and SHALL NOT send; a refused send SHALL keep the typed text. Restoring a visit SHALL NOT send, regenerate, Stop or replay a branch action; current saved/live chat state and branch authorization SHALL remain authoritative.

#### Scenario: Three questions
- **WHEN** the user asks "offsite budget", then "Has Dev approved it yet?", then "What changed between v2 and v3?"
- **THEN** all three turns and answers appear in order in one chat, the authorized saved evidence remains accessible from citations and View saved copy across them, and the box stays below the newest answer

#### Scenario: Enter and Shift+Enter
- **WHEN** the user types a line, presses Shift+Enter, types a second line and presses Enter
- **THEN** one two-line question is sent

#### Scenario: Scrolled up during streaming
- **WHEN** an answer is streaming and the user scrolls up to read an earlier turn
- **THEN** the view stays where the user left it until they return to the bottom

#### Scenario: Typing while answering
- **WHEN** an answer is streaming and the user types the next question and presses Enter
- **THEN** the text stays in the box, nothing is sent, and Stop remains available

#### Scenario: Follow-up without the selected backend's key
- **WHEN** a saved chat is open, the selected cloud backend has no key, and the user types a follow-up and presses Enter
- **THEN** nothing is sent, the follow-up stays in the box, the existing turns are unchanged, and the box shows the configuration guidance

#### Scenario: History return with a draft
- **WHEN** the user leaves a saved Ask chat with an unsent follow-up and returns through Back or Forward
- **THEN** the draft and valid semantic answer anchor return without another send, stream subscription owner or branch action

#### Scenario: Answer advances while absent
- **WHEN** an answer continues in main while its page is absent and the user returns
- **THEN** the view loads current saved/live state while preserving the unsent follow-up and a still-valid reading anchor

#### Scenario: Accepted or failed pending send
- **WHEN** an explicit send completes after departure
- **THEN** acceptance clears only the matching inactive draft snapshot and canonicalizes its still-held visit to the saved chat without changing the current screen, while failure preserves the unsent text

#### Scenario: Stale branch anchor
- **WHEN** the recorded reading anchor belongs to a removed or no-longer-current branch
- **THEN** the current authorized branch is shown with stable fallback focus rather than replaying the old branch selection

### Requirement: Thread inspection preserves the Ask reading session
Activating any authorized record citation, its hover-card title or its Open content action SHALL open the complete shared current-content reader in Ask's right pane while keeping the current Ask session mounted. The answer, reading position, selected branch, streaming lifecycle and typed follow-up SHALL remain intact. The reader SHALL anchor the exact cited message, open its native discussion when needed, and retain Inbox's chronological chat and independently collapsed email-context behavior. Opening another citation SHALL replace the selection without allowing abandoned requests to populate it. Close or Escape SHALL restore the answer-only workspace with no Sources rail and focus to the activating citation when it survives, or a stable Ask focus target otherwise. Escape handled by an inner field, menu, media viewer or dialog SHALL not close the pane.

#### Scenario: Inspect while answering
- **WHEN** an answer streams and the user has typed a follow-up before opening a citation
- **THEN** the reader opens beside the answer, the draft and Ask reading anchor survive, streaming continues, and no question is sent or stream subscription duplicated

#### Scenario: Native reply and email context
- **WHEN** the cited record is a Slack or iMessage reply, a WhatsApp quote, or an older email in a native thread
- **THEN** the reader reveals the exact native target with supported reply or quote context; for email only the selected body starts expanded

#### Scenario: Replacement and close
- **WHEN** the user opens citation B while citation A is loading, then closes B
- **THEN** A cannot replace B, the answer-only workspace returns, and Ask restores citation focus and its prior reading position

#### Scenario: Branch or session change
- **WHEN** the user switches Ask branches or sessions with a reader open
- **THEN** incompatible reader state is cleared and old responses cannot appear in the replacement session or branch

#### Scenario: Nested Escape
- **WHEN** an open reader menu or media viewer handles Escape
- **THEN** that surface dismisses first and the thread pane remains open

### Requirement: Ask thread reads are local and bounded

The live pane SHALL use committed accessible local records and account-scoped native identities independently of Search indexing and Inbox filters. Missing native identity SHALL remain a singleton rather than a thread inferred from subject, sender or label. History and refresh batches SHALL request 25 messages, with a server maximum of 50, retain bounded virtualized rendering, and load earlier/later windows through explicit controls. Only the selected target SHALL be automatically marked locally read once its actual content or truthful deletion marker is displayed; surrounding, expanded and offscreen context SHALL not be automatically marked. A thread pane Brief opens by itself, through launch restoration or by reloading a crashed window, SHALL mark nothing until the user selects a message, uses Previous/Next or reopens the citation. Explicit unread SHALL survive display callbacks and retries. Previous/Next SHALL select held messages in the same native thread with truthful message labels and the same selected-only read semantics. Latest SHALL remain explicit. Verified source deletion, source disconnection, local purge, permission denial, incomplete imports and read failures SHALL remain distinguishable. Retained Deleted at source records SHALL remain readable; Deleted from Brief SHALL offer no source-version fallback. Other unavailable states SHALL preserve supported recovery and the exact retained version-view action. A deleting account or inaccessible record SHALL not reappear through late work. No thread inspection SHALL initiate provider history acquisition, directory lookup, Search repair or a model request.

#### Scenario: Archived mail while indexing

- **WHEN** an archived Gmail or Apple Mail citation is opened while Search is indexing and no message in its thread qualifies for Inbox
- **THEN** its exact held message and native thread are readable in Ask without a provider history request or membership change

#### Scenario: Read just the cited message

- **WHEN** the pane displays one unread cited chat message beside several other unread messages
- **THEN** only the cited message is automatically marked locally read and explicit Mark unread remains effective despite retries

#### Scenario: Same labels in different accounts

- **WHEN** two accounts contain matching thread names or native IDs, or emails share a subject without a native thread ID
- **THEN** accounts stay separate and emails without native identity remain singletons

#### Scenario: Bounded long discussion

- **WHEN** the target lies beyond the initial history window
- **THEN** the first window anchors the target, requests contain 25 messages and never exceed 50, and earlier/later controls retain the reading anchor

#### Scenario: Retained or denied source

- **WHEN** source access is denied or disconnected with retained accessible history
- **THEN** held content remains readable with its truthful status and unavailable files do not trigger reconnect or permission prompts

#### Scenario: Account removed during reading

- **WHEN** account deletion starts while history, detail or media work is pending
- **THEN** live content and resources become unavailable, late results are discarded, and the pane shows Deleted from Brief without a source-content fallback

#### Scenario: Read or history failure

- **WHEN** a history request or automatic local read save fails
- **THEN** loaded content remains, a truthful failure offers the appropriate Retry, and a failed read save restores the actual saved unread state

#### Scenario: Thread pane restored at launch
- **WHEN** Brief relaunches at a saved Ask chat whose thread pane shows an unread cited message
- **THEN** the cited message stays unread, no model request is made, and reopening the citation marks only that message read

### Requirement: Purged evidence cannot enter subsequent Ask steps

Every provider step, tool completion and saved replay SHALL check the current source-evidence deletion boundary. Evidence deleted from Brief SHALL be omitted or replaced by a content-free Deleted from Brief marker before any subsequent provider request, even if an earlier step selected or loaded it. An already-dispatched request cannot be recalled. Generated answer prose, including quotations, SHALL remain part of the saved conversation and may remain in later conversation context; it SHALL not be represented as newly available source evidence.

#### Scenario: Purge between tool read and provider dispatch

- **WHEN** Delete from Brief is accepted after a tool loads a record but before a subsequent provider request is dispatched
- **THEN** that request contains no purged source payload, the evidence association remains purged and the activity reports its actual unavailable status

### Requirement: Ask starts without a source pane
New and saved Ask chats SHALL start with the answer workspace and no right pane or reserved Sources column. Activating an authorized citation SHALL open the complete shared current-content reader. Hover alone SHALL inspect frozen evidence only. Close SHALL restore the preserved answer workspace.

#### Scenario: New and saved chats
- **WHEN** the user opens a new or saved Ask chat without a selected source
- **THEN** no right pane is mounted and the answer can use the available workspace

#### Scenario: Inspect and close a note
- **WHEN** the user activates a note citation, types no new question, then closes its reader
- **THEN** the current note uses the existing Content detail, View saved copy retains the exact evidence, and the answer, draft, branch and reading anchor survive without a send

### Requirement: Tool activity is a small disclosure after the read line

In every Ask presentation, an answer SHALL show a read line after its text. The line SHALL name records by source, for example "Read 50 Apple Calendar events · 2 Gmail messages". When an answer makes at least 1 tool call, a "Tool activity" disclosure SHALL follow the read line. If the answer reads no records, the disclosure SHALL follow the answer text. A Contact's Ask pane SHALL keep its Sources disclosure after Tool activity. The Ask page and Assistant dock SHALL show inline citations without a trailing Sources list.

The disclosure SHALL use a small, muted, sentence-case label and a small chevron. It SHALL NOT use an uppercase heading, a card or a blue accent. A keyboard user SHALL be able to operate it with Enter and Space. Its accessible name SHALL be "Tool activity". It SHALL report `aria-expanded` and SHALL identify the content through `aria-controls`. The content SHALL NOT be a landmark, so a chat with many answers does not list repeated regions with the same name.

A completed answer SHALL show the disclosure collapsed. A streaming answer SHALL show it expanded, so the calls in progress stay visible. The user's choice SHALL stay while the answer streams, finishes or rerenders. It SHALL also stay through a follow-up, Regenerate or branch switch in the same Ask view. Keyboard focus inside expanded calls SHALL keep them expanded when the answer finishes. The expanded content SHALL show each tool call's details, results, record links and errors. An answer with no tool calls SHALL show no disclosure.

#### Scenario: Completed answer

- **WHEN** a completed answer read 4 Gmail messages and 1 Slack message through 3 tool calls
- **THEN** "Read 4 Gmail messages · 1 Slack message" follows the answer text, and a collapsed "Tool activity" disclosure follows the read line
- **AND** the Contact pane keeps its Sources disclosure, while the Ask page and Assistant dock have no trailing Sources list

#### Scenario: Expand with the keyboard

- **WHEN** the user moves focus to "Tool activity" and presses Enter
- **THEN** the disclosure reports `aria-expanded="true"` and the content it controls shows the 3 tool calls with their results and record links; pressing Space collapses it again

#### Scenario: Streaming answer

- **WHEN** an answer is streaming and its tool calls are running
- **THEN** the disclosure is expanded and shows the calls as they run

#### Scenario: The user's choice holds

- **WHEN** the user collapses the disclosure of a streaming answer and the answer then streams more text and finishes
- **THEN** the disclosure stays collapsed

#### Scenario: A follow-up keeps the choice

- **WHEN** the user expands the first answer's Tool activity and then asks a follow-up in the same view
- **THEN** the first answer's Tool activity is still expanded after the follow-up answer arrives

#### Scenario: No tool calls

- **WHEN** an answer made no tool call
- **THEN** no "Tool activity" disclosure is shown

#### Scenario: A failed tool call

- **WHEN** a completed answer has a failed tool call and the user expands Tool activity
- **THEN** the failed call shows its error

### Requirement: Brief lists saved Ask sessions beside their conversation

The desktop Assistant workspace SHALL show saved sessions beside the selected conversation. The list SHALL sort by last activity and group sessions by date. Each row SHALL show the opening question and a plain-text excerpt of the latest completed answer on the active branch. Both lines SHALL truncate independently. Contact-linked sessions SHALL use the same presentation. Existing status and delete actions SHALL remain reachable.

#### Scenario: Open a saved session
- **WHEN** the user selects a saved session
- **THEN** Brief opens it at `/ask/:chatId` and retains the list position

#### Scenario: Active branch changes
- **WHEN** the active saved branch changes or an answer completes
- **THEN** the preview refreshes from the current branch

### Requirement: Assistant opens a first-question composer

With no selection, the reader SHALL explain that Ask uses connected records and links to evidence. Use the existing Ask Composer and an example placeholder. A ready Ask button SHALL use Ink with Press Blue hover. An empty activation SHALL focus the question field without sending. New conversation SHALL open a fresh composer when sessions exist.

#### Scenario: The saved history read has no results
- **WHEN** the saved list loads successfully with no sessions
- **THEN** the list shows “No saved questions yet.” and the question composer opens
- **AND** a loading or failed read shows its own status and retry when available

#### Scenario: Open Assistant on a compact window
- **WHEN** the compact workspace has saved sessions
- **THEN** the saved list opens first and the user opens one conversation or the first-question composer at a time

### Requirement: An Ask question can reference a selected Contact

Ask SHALL keep the selected Contact with the question that used it. The saved question SHALL identify the selected Contact. A later question SHALL start without that selection. If the Contact cannot be resolved at send time, Ask SHALL keep the draft and require the user to remove or replace the chip before it sends.

#### Scenario: Mention in a follow-up

- **WHEN** the user sends a follow-up with a Contact chip
- **THEN** the chip is visible in that saved question
- **AND** the next draft starts without the chip

#### Scenario: Missing Contact or invalid ID

- **WHEN** the selected Contact was deleted, or the ID is invalid, before the question is sent
- **THEN** Ask makes no model request and shows that the Contact is unavailable
- **AND** the user can edit the preserved draft and send again

### Requirement: The first request identifies the selected Contact

For a question with an explicitly selected Contact, Ask SHALL supply only the resolved Contact ID and its current readable official display name as the automatic mention context. A source-owned name outside the active scope SHALL be null. Ask SHALL treat the block as source data. The model can request further information through the existing read-only tools.

#### Scenario: Model sees the context before tool calls

- **WHEN** a selected Contact has matching messages and name suggestions backed by calendar records
- **THEN** the mention contains only `contactId` and `name`
- **AND** Ask performs no automatic evidence search or full Contact lookup

#### Scenario: A Contact with no card

- **WHEN** the selected Contact has no source card
- **THEN** Ask uses its official Contact display label

#### Scenario: No relevant records or retrieval unavailable

- **WHEN** the Contact resolves but its records are unavailable to search
- **THEN** Ask still sends the two identity fields

#### Scenario: Merge before send

- **WHEN** the selected Contact has merged before send
- **THEN** Ask uses the surviving Contact's ID and readable name

### Requirement: Mention context respects evidence deletion and replay

Ask SHALL check the current deletion boundary before each provider request. Ask SHALL recheck the current Contact and withhold a name whose source is ineligible. Ask SHALL save the question's Contact reference without saving the bootstrap evidence as part of the question. Regenerate SHALL resolve the saved selection again. Earlier questions SHALL contribute their saved text and normal tool history to later turns.

#### Scenario: Deleted after local read

- **WHEN** a record becomes ineligible after it supplied the Contact name but before a provider step
- **THEN** the mention contains no name from that ineligible source

#### Scenario: Regenerate after deletion

- **WHEN** the user regenerates a question after deleting a source record
- **THEN** the mention carries only the current ID and readable name
- **AND** Ask reads the current identity for the saved selection

#### Scenario: The saved Contact no longer exists

- **WHEN** the user regenerates and the Contact has no replacement
- **THEN** Ask reports that the Contact is unavailable and sends no model request for that regeneration
- **AND** the saved turns remain readable

### Requirement: Top-bar questions open a fresh sidebar chat

A searchable top-bar question submitted with Ask Brief or the Ask keyboard shortcut SHALL create one new chat in the sidebar, preserve the current page and retain previous drafts.

#### Scenario: Submit while another chat has a draft

- **WHEN** the user submits a top-bar question while a previous chat has an unsent draft
- **THEN** the sidebar opens the new chat and History can restore the previous draft

### Requirement: Consistent answer presentation

The first and subsequent Ask answers SHALL use the same presentation without a Brief answer heading, left answer rule or trailing numbered citation list. Inline citations SHALL remain usable. Ask detail SHALL omit the Search/Ask toggle.

#### Scenario: Read a sourced answer

- **WHEN** the first answer contains citations
- **THEN** the reader can inspect the cited evidence inline

### Requirement: Calendar evidence follows each Ask question

Ask SHALL apply the active question's calendar selection before sending newly selected or replayed meeting evidence to the backend. A new question SHALL get its own time scope. Prior saved answers, Tool activity and citations SHALL remain available in the original chat.

#### Scenario: First request before the model chooses tools

- **WHEN** a selected Contact has future meetings and the user asks about the previous three days
- **THEN** the first request contains only the selected identity as mention context
- **AND** the mention contains no calendar records or source references

#### Scenario: Initial time scope cannot be resolved

- **WHEN** local preparation cannot determine which calendar period the question means
- **THEN** Ask can send the selected identity and defer calendar selection to scoped tool calls
- **AND** the identity is available independently of retrieval

#### Scenario: A follow-up changes time direction

- **WHEN** a user requests a full future schedule and then asks about past activity in the same chat
- **THEN** the new request withholds out-of-period calendar evidence, including earlier tool-result records
- **AND** the earlier answer and its saved occurrence citations remain readable

#### Scenario: Regenerate or retry

- **WHEN** Ask regenerates the same question or retries its provider request across local midnight
- **THEN** Ask uses that question's original time reference and checks current source eligibility

### Requirement: Search uses the shared Assistant dock

The Assistant button SHALL resume the shared dock on Search. Loading results, refining the query and opening the dock SHALL never send a question. An explicit Ask shortcut SHALL use the existing sidebar submission rules, including Contact scope, backend refusal and draft handling. Saved chat links SHALL remain readable.

#### Scenario: Resume the Assistant

- **WHEN** the user opens Assistant on Search
- **THEN** the dock resumes the conversation and preserves the query, source filter and results.

#### Scenario: Restore a saved chat

- **WHEN** the user follows a saved chat link or returns through navigation history
- **THEN** Brief restores the destination without submitting a question.
