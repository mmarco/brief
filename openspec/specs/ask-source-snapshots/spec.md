# Ask Source Snapshots Specification

## Purpose

Freeze every source record Ask's model receives as an inspectable saved copy, with stable citations that survive deletion and index rebuilds.

## Requirements

### Requirement: Tool results are frozen as saved copies

Every record whose text reaches the model in a tool result SHALL be associated with an immutable source-owned version and the exact sanitized representation sent, at the moment the result is returned. A saved copy in this capability SHALL mean that authorized version view, not an independently retained Ask body. The copy SHALL hold what was sent: the snippet for a search or listing hit, or the whole sanitized text for `get_record`, together with typed metadata, body status, context and the stable source reference and revision. A record first sent as a snippet and later read whole in the same answer SHALL keep one copy, upgraded to the whole text. Raw text and attachment bytes MUST NOT enter prompts or copies. Each version association SHALL record which tool call produced it. Source-bearing tool replay text SHALL use the same version ownership and purge boundary; it MUST NOT provide a second independent copy. A purged version SHALL not be reattached by a delayed result.

#### Scenario: Snippet then whole

- **WHEN** a model finds a record with `search` and then reads it with `get_record` in the same answer
- **THEN** the answer has one saved copy of that record holding the whole text, linked to both tool calls

#### Scenario: Partial body

- **WHEN** a tool returns a record whose body is partial, encrypted, failed, not downloaded or empty at the source
- **THEN** its copy keeps that status and the available sanitized text, without presenting a preview as a complete body

#### Scenario: Regenerate

- **WHEN** the user regenerates an answer
- **THEN** the new answer has its own tool calls and copies, and the abandoned answer keeps its own

### Requirement: Saved copies keep their citation identity

A saved chat SHALL retain its citation mapping and authorized references to immutable source-owned evidence independently of search indexes. Source text and exact representations SHALL belong to the retained source version and follow source-record-lifecycle. Citation inspection SHALL display the exact sent representation, say whether it was a snippet or the whole record, and distinguish current source availability, Deleted at source and Deleted from Brief. Every record citation SHALL open its accessible current Content in Ask’s shared live reader pane, while its saved copy SHALL remain inspectable through View saved copy and SHALL never be replaced with current message text. Displayed live context SHALL not be added to model evidence or tool replay. Search rebuild MUST NOT change source references, citation mappings or snapshot bytes, and historical evidence representations MUST NOT become a separate retrieval corpus; latest retained deleted-at-source content SHALL remain eligible under source-record-lifecycle.

#### Scenario: Delete and rebuild

- **WHEN** the live account is deleted and either search index is rebuilt
- **THEN** affected citations show Deleted from Brief, expose no source title, excerpt, body, attachment facts or fallback copy, and unrelated citations remain usable
- **AND** purged source evidence is absent from Search, every tool result and historical tool replay, while generated answer prose remains unchanged

#### Scenario: Snippet copy

- **WHEN** the user opens a saved copy through View saved copy whose record the model saw only as a search snippet
- **THEN** the copy is shown labelled as a snippet, with a link to the live record if it still exists

#### Scenario: Deleted at source remains evidence

- **WHEN** an imported record is proven deleted at source but has not been deleted from Brief
- **THEN** its exact cited version remains inspectable with Deleted at source and its latest retained content can appear in Search and new Ask answers

### Requirement: Frozen source copies retain sent attachment facts

When a tool sends source-provided attachment metadata with a Content record, its saved copy SHALL retain the exact attachment facts sent with that record, including kind and known availability, through source deletion and future download changes while its source version remains retained. A later whole-record read in the same answer SHALL upgrade a snippet copy without losing the metadata it actually sent. Historical copies without attachment facts SHALL remain readable and SHALL not be retroactively treated as confirmed attachment-free. Attachment bytes, private paths, and locators SHALL never enter a prompt or saved copy.

#### Scenario: Saved image after Disconnect

- **WHEN** Ask reads a WhatsApp image message and the user later deletes that source account
- **THEN** its citation shows Deleted from Brief and no retained attachment descriptor or source content remains; the generated answer prose stays readable

#### Scenario: Older saved copy

- **WHEN** a pre-change Ask citation has no attachment descriptor
- **THEN** its saved copy remains available without claiming the record had no attachments

#### Scenario: Sender deletion with held image

- **WHEN** the sender deletes an already-imported image message at source
- **THEN** the sent attachment facts remain unchanged in its version view, marked Deleted at source, and only the separately authorized retained-record reader can open verified held media

### Requirement: Frozen source bodies are Markdown viewers

Opening a saved Ask source SHALL render its frozen body with the shared Markdown viewing behavior and retain the saved text, metadata, body status, attachment facts and citation identity. The page SHALL distinguish a snippet from a whole record and a removed live source from an available current-source link. It SHALL render the text actually sent even when a saved body's status indicates incomplete acquisition; it MUST NOT hydrate or substitute a current body to improve formatting. Citation previews SHALL use the shared readable-preview behavior on those same frozen copies.

#### Scenario: Saved Markdown after deletion

- **WHEN** a saved whole-record source contains headings, lists, links, code or a table and it is later proven deleted at source
- **THEN** the frozen body remains formatted and inspectable with its original metadata and Deleted at source notice
- **AND** opening it performs no live source read or model request

#### Scenario: Snippet with partial syntax

- **WHEN** the user opens a saved snippet ending inside Markdown syntax through View saved copy or an unavailable citation notice
- **THEN** its available text is readable, its snippet label remains visible and no current body is substituted

#### Scenario: Historical unavailable body

- **WHEN** a saved source has a non-ok body status, empty text or historical attachment information missing
- **THEN** its saved status and coverage remain honest, any text actually sent is readable, and formatting invents neither body text nor attachment facts

#### Scenario: Unavailable saved copy and changing route

- **WHEN** the saved-copy read fails, the copy is absent or the user changes the selected saved source while a read is pending
- **THEN** the appropriate loading or unavailable state is shown and a stale result cannot appear as the newly selected copy

#### Scenario: Explicit local purge

- **WHEN** Delete from Brief is accepted while a version viewer is open or loading
- **THEN** the source body and metadata are removed from the view, the citation states Deleted from Brief, and neither a cache nor a late response can restore them

### Requirement: Citation previews inspect the linked frozen copy

An authorized citation in an Ask answer SHALL offer a compact preview of the exact branch-local saved copy authorized for that citation. Earlier answers SHALL NOT gain sources from later answers, and a later duplicate source SHALL NOT replace the copy already selected for that citation. Preview content SHALL use frozen source identity, title, readable excerpt and available date; it SHALL identify the content as a saved copy and distinguish snippet-only from whole-record coverage, incomplete body status and Deleted at source records. Missing historical metadata or empty text SHALL remain honestly absent or labelled unavailable. For every source, the card title and Open content footer action SHALL open the same current Content in Ask’s shared right-pane reader as the citation chip, or explain current-content unavailability there with View saved copy for that exact authorized evidence. The title SHALL underline on hover or keyboard focus, and both actions SHALL be keyboard reachable. Revealing a preview SHALL NOT fetch live records, resolve current identities, request attachments, call a model, change read state or send data off-device; live target resolution happens only on activation.

#### Scenario: Later duplicate source

- **WHEN** one source has different saved copies in successive answers on the displayed branch
- **THEN** each preview displays the frozen copy authorized by its answer, preserving the branch's first-copy selection
- **AND** an earlier answer cannot preview a source introduced only by a later answer

#### Scenario: Removed source and incomplete snippet

- **WHEN** the cited saved copy is a message snippet with partial body status and its live source has been removed
- **THEN** the preview shows the frozen text, snippet coverage, incomplete status and Deleted at source notice
- **AND** activating its open action shows that the live message is unavailable in Ask’s thread pane and offers that same saved copy without live hydration

#### Scenario: Missing preview copy

- **WHEN** an authorized historical citation has no matching loaded saved copy
- **THEN** it retains its existing link or inert presentation and accessible source label without an invented preview or live lookup

#### Scenario: Source availability changes

- **WHEN** acquisition is running, access is denied, or a search index is rebuilding while an existing saved copy is previewed
- **THEN** the preview remains based on its saved evidence independently of those live-source states
- **AND** activating a chat or email citation uses held local records independently of Inbox membership without initiating provider history access or index repair, or reports that the live target cannot open and offers the saved copy

#### Scenario: Purged citation preview

- **WHEN** the citation's source record was deleted from Brief
- **THEN** its preview exposes only the content-free citation identity and Deleted from Brief notice, without a retained title, excerpt, date, attachment facts or version-view fallback
- **AND** a previously open preview is invalidated as soon as deletion is accepted

### Requirement: Citation previews support pointer and keyboard inspection

Mouse hover or keyboard focus on a previewable citation SHALL reveal its card without an intentional opening delay. The card SHALL remain available while the pointer moves from the citation into the card, while either surface is hovered, or while focus remains within either surface. Pointer departure from both surfaces SHALL allow a 400 ms grace period before dismissal, cancelled by re-entry. Hover SHALL NOT move keyboard focus. A keyboard user SHALL be able to enter the card and activate its open action. Escape SHALL dismiss the card; when focus was inside it, focus SHALL return to its citation without immediately reopening the card. A fine-pointer citation click or keyboard activation SHALL directly open the destination specified by the validated citation: Ask’s shared current-content pane for every source, or an in-pane unavailable notice with View saved copy while the evidence remains available. A first plain touch tap SHALL open the card, with an explicit open action for navigation; modified link activation SHALL preserve normal link behavior. Outside activation SHALL dismiss a touch-opened card. At most one citation preview SHALL be open in an Ask surface.

#### Scenario: Move into the card

- **WHEN** the pointer leaves a citation and reaches its card within 400 ms
- **THEN** the card stays visible and its open action remains usable

#### Scenario: Departure and re-entry

- **WHEN** the pointer leaves both surfaces and neither contains focus
- **THEN** the card closes after the grace period unless the pointer re-enters before it expires

#### Scenario: Keyboard inspection and dismissal

- **WHEN** a user focuses a citation, enters its preview with the keyboard and presses Escape
- **THEN** the preview closes and focus returns to that citation without reopening until a new deliberate interaction

#### Scenario: Touch inspection

- **WHEN** a user taps a previewable citation on a touch device
- **THEN** the card opens without navigating, and activating its open action follows the same destination as the citation chip
- **AND** tapping outside the card dismisses it

#### Scenario: Direct activation and replacement

- **WHEN** a user clicks a chat or email citation with a mouse or activates its link with the keyboard
- **THEN** the matching held message opens in Ask’s thread pane, or that pane offers its frozen saved copy with an unavailable notice
- **AND** inspecting a different citation replaces the previous preview

### Requirement: Citation previews fit and follow their reading surface

Citation cards SHALL remain within the available Ask column and viewport, adapt to narrow widths, and open above the citation when space below is insufficient. Content SHALL fit without internal scrolling. Title and excerpt lines MAY be shortened, and the excerpt MAY be omitted when space is very limited, while coverage/status and the open action remain visible. Cards SHALL follow Brief's manuscript typography, local source assets, square surfaces and light/dark appearance; citation pills SHALL retain their rounded form and blue active treatment. Motion SHALL respect reduced-motion preferences. A preview SHALL close when its anchor disappears, the reading surface scrolls, the selected branch or chat changes, or the selected saved-copy identity is no longer available. Delayed work from an earlier preview SHALL NOT close or populate a replacement preview.

#### Scenario: Citation at a pane edge

- **WHEN** a citation near the right or bottom edge is inspected in a narrow reading pane
- **THEN** its card shifts or flips to stay visible, with wrapped content and a usable open action

#### Scenario: Short window without scrolling

- **WHEN** a long-title citation is inspected in a short window
- **THEN** the card adapts its title/excerpt and spacing without an internal scrollbar
- **AND** its saved-copy coverage, incomplete/removed status and open action stay visible without scrolling

#### Scenario: Navigation during pending dismissal

- **WHEN** the user changes branch or chat, removes the anchor, or opens another citation during a pending dismissal
- **THEN** obsolete preview state is discarded and its timer cannot affect the new surface or card

#### Scenario: Appearance and reduced motion

- **WHEN** the preview is used in either appearance with reduced motion enabled
- **THEN** source text, coverage, status and actions remain readable using local assets without requiring animation

### Requirement: Citations identify the exact file evidence sent
A file citation SHALL reference only the occurrence, revision and page evidence delivered to the model on the current branch. Saved evidence SHALL preserve the sanitized excerpt and its origin under the owning version. It MUST NOT contain file bytes or private paths.

#### Scenario: Answer from two pages
- **WHEN** Ask finds a cover and reads an itinerary page
- **THEN** the answer can cite the two received pages independently and each citation opens the correct page

#### Scenario: Unsupported citation
- **WHEN** the model cites a page it did not receive
- **THEN** Brief rejects the citation even if the model received another page of that PDF

#### Scenario: Replaced or inaccessible file
- **WHEN** a saved citation targets a different revision from the live file
- **THEN** Brief never substitutes current content and shows only the saved excerpt when retention permits

#### Scenario: Removed local copy
- **WHEN** the user confirms removal of an Added to Brief file
- **THEN** Brief purges the managed evidence and blocks later display and replay, including late responses
