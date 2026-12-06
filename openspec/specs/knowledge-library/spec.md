# Knowledge library

## Purpose

Lets users find stored notes and files across sources, see their origin, and open the message that shared a file.

## Requirements

### Requirement: Knowledge shows the files and notes Brief holds

Knowledge SHALL offer All, Notes, Attachments and Files. Notes SHALL list Apple Notes and Obsidian records where available. Attachments SHALL list one entry per file the message reader lists. Files SHALL list Google Drive records and files added to Brief. All SHALL combine these entries and show their origin.

#### Scenario: A mixed library

- **WHEN** Brief holds a vault note, a Drive file, an added file and 2 genuine files on one email
- **THEN** All shows 5 entries and Attachments shows 2 entries for that email
- **AND** each attachment identifies its own filename, source, account and sender when known

#### Scenario: Inline parts and repeated filenames

- **WHEN** 2 messages hold attachments with the same filename, and one contains an inline signature image
- **THEN** the 2 attachment entries remain distinct and the inline image has no entry

#### Scenario: Incomplete or retained content

- **WHEN** Brief holds only metadata or keeps a source item after disconnection or source deletion under its existing retention rules
- **THEN** Knowledge shows the stored facts and the applicable availability or retention status
- **AND** a withheld item, an item deleted from Brief or an account pending deletion is absent

### Requirement: Knowledge uses the global account mode

Knowledge SHALL intersect its source choice with the current All accounts, Work or Personal mode. Its rows, counts, previews and actions SHALL use the same scope. Added to Brief SHALL be available in every mode as files on this device. Account management SHALL open the corresponding Settings destination.

#### Scenario: Change account mode during a read

- **WHEN** the user switches from All accounts to Work while a Personal note or attachment is open and a read is pending
- **THEN** the Personal item and its counts leave the view, the pane closes, and the late read cannot restore them
- **AND** All sources now means sources in Work and files on this device

#### Scenario: Account recovery and refresh

- **WHEN** the user opens Sources for a disconnected account whose items were kept
- **THEN** the menu shows its status, available counts and Open Settings
- **AND** Refresh Knowledge refreshes the local list and status without reconnecting the account

### Requirement: Knowledge filters and orders one library

The view, Sources, Starred, File type, Date, From, Availability and Find in Knowledge SHALL combine. Brief SHALL offer Recent, Oldest and Name sorting and page results in a stable order. Clear filters SHALL reset the source choice and all filters while retaining the view and sort.

#### Scenario: Combine controls across types

- **WHEN** the user selects Files, one account, PDF, a date range and an owner in From
- **THEN** the list and its count include only files that match all choices
- **AND** a record with no known owner is absent while From is active

#### Scenario: Dates and page boundaries

- **WHEN** the user sorts 2 pages by Recent or Oldest
- **THEN** Brief uses the source modification date for notes and Drive files, the message date for attachments and the add date for local files
- **AND** unknown dates follow dated items, and ties do not cause missing or repeated rows

#### Scenario: Search available text locally

- **WHEN** the user types a title, filename or term in available indexed text in Find in Knowledge
- **THEN** the scoped results match local data and keep the other filters
- **AND** the query is not sent to Drive or a model

### Requirement: Knowledge stars are local

Knowledge SHALL let the user star or unstar one eligible item in Brief. Starred SHALL use that local choice. The choice SHALL survive restart and follow the item's identity across changes to its display name.

#### Scenario: Star one copy

- **WHEN** the user stars one of 2 attachments with the same name
- **THEN** Starred shows only the chosen attachment and provider and Inbox stars stay unchanged

### Requirement: Knowledge restores the library visit

Knowledge SHALL keep its list while the reader opens at split widths. At compact widths, the reader SHALL open in the shared compact layout. Back or Close SHALL restore the relevant list, selection and scroll position. An item that is no longer in scope SHALL close with its applicable status.

#### Scenario: Return from a compact reader

- **WHEN** the user opens an attachment on the second page at a compact width, then goes Back
- **THEN** the list returns to the same page, item and filters
- **AND** restoring the reader with Forward does not start a new download

### Requirement: Source notes are read-only

Knowledge SHALL use the existing source note viewer. It SHALL allow the user to read the available body and open the original where supported. The viewer SHALL have no source edit or save action.

#### Scenario: An Obsidian note with a verified original

- **WHEN** the user selects a vault note with a supported original-open action
- **THEN** its body and vault metadata are visible and Open in Obsidian opens that note

#### Scenario: An incomplete Apple Notes body

- **WHEN** the user opens a partial or unavailable Apple Notes body
- **THEN** the shared viewer shows its status and available content without presenting a preview as the full body

### Requirement: Drive previews retain their source limits

Knowledge SHALL show stored Drive metadata and reuse the existing Drive preview and open actions. A preview that requires Drive access SHALL identify that requirement. Knowledge SHALL retain the source's current permissions, online preview behavior and availability states.

#### Scenario: A retained file needs reconnection

- **WHEN** the user opens a stored Drive row whose account is disconnected
- **THEN** the stored metadata stays readable and the online action shows the applicable recovery state

### Requirement: Added files are independent local copies

Add files SHALL use the system file picker and store a private copy of each accepted file. Knowledge SHALL show accepted files under Added to Brief. PDF preview, Reveal and Save a copy SHALL use the verified Brief copy. The user SHALL be able to remove a Brief copy after confirmation.

#### Scenario: Original moves after import

- **WHEN** the user adds a file and then moves its original outside Brief
- **THEN** the Knowledge copy stays available and shows Added to Brief as its origin

#### Scenario: Import fails or is canceled

- **WHEN** a selected file cannot be copied, or the user cancels before completion
- **THEN** Brief shows the applicable result and exposes no incomplete file entry
- **AND** other completed files in the same selection stay available

#### Scenario: Remove a Brief copy

- **WHEN** the user confirms removal of an added file
- **THEN** Brief removes its own copy and invalidates its preview while the original stays in place

### Requirement: Knowledge opens the selected file in its reader pane

Selecting an attachment or an added file SHALL open its file pane in Knowledge. The pane SHALL show a verified local PDF in an embedded viewer. It SHALL show the file's details, its status and each available action when a preview is unsupported, loading or unavailable.

#### Scenario: Open a PDF attachment

- **WHEN** the user selects a message attachment with a verified local PDF copy
- **THEN** Knowledge opens the PDF in the reader pane and keeps the list visible at split widths
- **AND** the file header shows the filename and size when known

#### Scenario: Open an added PDF

- **WHEN** the user selects an eligible PDF from Added to Brief
- **THEN** the pane previews the verified Brief copy and identifies it as Added to Brief
- **AND** the pane has file actions with no source message action

#### Scenario: Preview is unavailable

- **WHEN** the user selects a file whose format has no embedded preview, or a preview fails
- **THEN** the pane shows the reason, file details and applicable open, reveal or save actions
- **AND** an authorized attachment still has the source message action

### Requirement: The preview uses the shared reader header and a sticky footer

The attachment pane SHALL keep its filename title and shared header actions. It SHALL show the sender, available conversation and up to three lines of stored message text above the preview. The Open source message link SHALL follow the excerpt, or the origin metadata when text is absent. It SHALL target that exact authorized message. The source icon SHALL expose the source and account on hover, keyboard focus and through an accessible name. Added files retain their existing header, origin line and actions. PDF Previous page, current and total pages, Next page and Fit width controls SHALL remain visible in a footer below the document's scroll region.

#### Scenario: Use the controls in a narrow pane

- **WHEN** the user opens the preview at desktop or compact width
- **THEN** the filename can truncate and the Open source message label stays visible when available
- **AND** Open PDF and Close are available, and the File actions menu holds applicable Reveal and Save a copy actions

#### Scenario: Read and navigate a long PDF

- **WHEN** the user scrolls a multi-page PDF or changes pages or zoom
- **THEN** the footer stays in view and the document scrolls above it
- **AND** Previous page and Next page reflect the current page boundaries and are reachable by keyboard

### Requirement: A source visit preserves the file preview position

Knowledge SHALL keep the selected file, list filters, list page and preview position when the user opens the source message. Back to file and navigation history SHALL restore the eligible preview without requesting another transfer.

#### Scenario: Return from the source message

- **WHEN** the user reaches page 3, opens the source message, then selects Back to file or uses Back
- **THEN** Knowledge restores that file at the same page, zoom and position in the document
- **AND** Forward can restore the exact message while the source stays in scope

#### Scenario: The preview leaves the current scope

- **WHEN** the user changes account mode or the selected file is removed or replaced while a preview is open
- **THEN** Knowledge closes or clears the affected preview and releases its resource access
- **AND** a result from the old preview cannot appear after the change

### Requirement: Read notes and preview local PNG files

Knowledge SHALL show the Apple Notes source without its internal identifier in both panes. Long notes SHALL scroll in the detail pane. Available verified PNG files SHALL show an image preview.

#### Scenario: Read a long Apple note

- **WHEN** the user opens a note longer than the pane
- **THEN** the user can scroll to its end

#### Scenario: Open an available PNG

- **WHEN** a verified local PNG is selected
- **THEN** Knowledge shows the image

### Requirement: Message-first attachment rows
In All and Attachments, Knowledge SHALL keep one row per attachment. Chat rows SHALL use the first readable caption or message text as the heading. Mail rows SHALL prefer the subject, then message text. Preserve the original filename as secondary metadata. Use a descriptive filename when text is absent. For a generic or missing filename, use the file type and known sender.

#### Scenario: Identically named attachments
- **WHEN** two messages with different captions each include an image.png
- **THEN** their rows show their own captions and select their own files
- **AND** sender and channel remain visible when available

#### Scenario: File without a caption
- **WHEN** Jamie sends an uncaptioned photo named image.png
- **THEN** its heading reads Photo from Jamie and the original filename remains available
- **AND** its pane links to the authorized message without inventing an excerpt

### Requirement: Icon identifies the attachment source
Each attachment row SHALL show the source icon. Hover and keyboard focus SHALL reveal the source name and known account. Assistive technology SHALL receive the same label.

#### Scenario: Distinguish accounts with the same provider
- **WHEN** two rows belong to different accounts of the same source
- **THEN** each icon identifies its own account on hover and focus
