# content-media Specification

## Purpose

Let users view the verified local image and video attachments of live Content when its detail opens, using maintained open-source viewing controls while preserving source acquisition policies and local privacy.

## Requirements

### Requirement: Media loads at live detail opening
Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack live details SHALL authorize supported local image, video and audio viewing when the selected detail first opens and SHALL offer an explicit action for local PDF viewing. Browsing lists, fetching summaries, ranking Search results and rendering saved Ask copies SHALL NOT authorize media resources, convert attachments or load media bytes. Visible message attachments in conversations and Knowledge MAY show small thumbnails. Each thumbnail consumer SHALL obey the following limits.
- It uses only verified local copies, or previews already prepared.
- It prepares at most a small, size-bounded image preview per image, and at most four per record, at lower priority than a selected detail.
- It cancels a preparation when its record leaves the view.
- It releases its access when the view is left.
- It never acquires, downloads, fetches on demand or copies a file.
- It never plays audio or video, converts a video or opens a PDF.

Body text SHALL remain readable independently of media preparation. Reopening SHALL reuse available private copies and valid cached previews without acquiring a duplicate. Refreshes SHALL NOT repeatedly request the same acquisition or failed preview attempt; a new attachment version SHALL invalidate the old resource. Expensive conversion SHALL prepare only the selected attachment or selected image/page, not every attachment in the record. PDF windows SHALL open only on user action.

#### Scenario: List before detail
- **WHEN** a user browses a source list containing photos and videos
- **THEN** the list shows summaries without preparing or decoding media for its rows
- **AND** source acquisition already running under its existing policy continues independently

#### Scenario: Contact conversation thumbnails
- **WHEN** a Contact's conversation shows a WhatsApp message with three downloaded photos and a video, and an older message whose photos are on-demand
- **THEN** the three photos appear as thumbnails from their local copies, the video appears as a tile without being decoded, and the on-demand photos are not downloaded

#### Scenario: Scrolling past thumbnails
- **WHEN** the user scrolls a Contact's conversation quickly past records whose thumbnails are still preparing
- **THEN** preparation for records that left the view is cancelled, and leaving the Contact page releases every thumbnail's access

#### Scenario: First open and return
- **WHEN** the user opens a detail with a verified photo, leaves and opens it again
- **THEN** the photo is displayed from the private copy on both visits and no duplicate download or copy is requested

#### Scenario: Text while media prepares
- **WHEN** local media authorization is slow or fails
- **THEN** the body and existing metadata remain readable and the media preparation state is reported separately

#### Scenario: Multiple convertible attachments
- **WHEN** an open detail has several convertible photos and a multi-page scan
- **THEN** only the selected attachment/page is converted, and selecting another page starts its preparation without converting the remaining pages

#### Scenario: PDF waits for explicit activation
- **WHEN** the user opens a detail containing a local PDF
- **THEN** its file status and View PDF action appear without opening a document window or decoding the PDF

#### Scenario: Outlook Mail and Slack details
- **WHEN** the user opens an Outlook Mail message with a downloaded photo and a Slack message with a downloaded photo
- **THEN** each detail shows its media through the same library viewer at first open, and an Outlook cloud link gets no media capability and no download

### Requirement: Open-source controls own viewing

Media viewing SHALL use maintained open-source library components and their shipped controls for image navigation, zoom and fullscreen in standalone galleries, video playback and seeking, audio playback and seeking, and PDF page navigation, zoom and document search. In Inbox and Chat image previews, Brief SHALL provide a Full screen control that hides the controls inside the reader pane. Standalone galleries SHALL retain their existing fullscreen behavior. Browser-provided controls through a library's video support SHALL remain permitted. Brief SHALL NOT implement its own image viewer, gesture engine, carousel navigation controls, audio/video playback controls or PDF viewer controls. Images SHALL preserve their aspect ratio. Audio and video SHALL NOT autoplay. Controls SHALL be keyboard reachable and usable in narrow readers, both appearances and at 200 percent zoom. An explicit full PDF viewer action SHALL open the complete supplied document viewer in a separate local window. A Knowledge file preview MAY display the selected PDF and its supplied page and zoom controls within the pane under the embedded PDF boundary.

#### Scenario: Photo and video in one detail

- **WHEN** a standalone detail contains a supported photo and video
- **THEN** the library lets the user navigate the media, zoom the photo, enter fullscreen and play or seek the video using its supplied controls
- **AND** opening the detail does not begin video playback

#### Scenario: Reader size and navigation

- **WHEN** the user views media in a narrow Inbox pane, changes theme or increases zoom
- **THEN** media stays within the reading pane and controls remain reachable without widening the entire page
- **AND** leaving the detail stops playback and releases that view's resource access

#### Scenario: Voice message and PDF controls

- **WHEN** the user opens a supported voice message and activates View PDF for a document
- **THEN** audio remains paused until activated, its supplied controls allow playback and seeking, and a separate local PDF window provides the library's page, zoom and search controls
- **AND** document search stays local to that viewer and creates no Search index or Ask result

### Requirement: Image previews stay in the originating reader pane

When the user activates an image attachment thumbnail in Inbox or Chat, Brief SHALL open one preview across the visible bounds of the originating reader pane. The preview SHALL fit the entire image at its original aspect ratio on open. It SHALL keep adjacent panes usable. It SHALL NOT enter browser, window or system fullscreen, resize the application window, open another window or add a navigation history entry. Brief SHALL use the same rules for each source that offers these thumbnails.

#### Scenario: Open a photo in a scrolled conversation

- **WHEN** the user clicks an image thumbnail in an Inbox message or activates it with the keyboard in Chat
- **THEN** the selected photo opens over the reader, including its header and composer where present
- **AND** the message row does not expand or move the conversation
- **AND** one set of controls provides zoom, available file actions, Full screen and Close
- **AND** a single photo has no redundant position indicator

#### Scenario: Full screen stays inside the reader

- **WHEN** the user activates Full screen in the preview
- **THEN** the controls disappear and the photo can use the entire reader pane
- **AND** the same item remains selected and the bounds of the preview do not change
- **AND** the list and adjacent panes stay visible and usable
- **AND** Brief does not request browser, window or system fullscreen

#### Scenario: Reveal the controls and exit Full screen

- **WHEN** the user moves the pointer over the preview or uses the keyboard within it in Full screen
- **THEN** the controls reappear without changing the selected item
- **AND** controls stay visible while the user interacts with them or a menu is open
- **AND** Exit full screen or Escape with no menu open returns to the same preview with controls visible
- **AND** Close dismisses the preview from either mode

#### Scenario: Inspect a photo in a separate thread

- **WHEN** the user opens a thumbnail in a separate thread pane and resizes that pane
- **THEN** only the thread pane contains the preview and its controls
- **AND** the user can still use the conversation beside it
- **AND** the image and controls stay within the pane in both appearances and at 200 percent zoom

#### Scenario: Close and resume reading

- **WHEN** the user opens a preview with a draft in the composer
- **THEN** focus moves to a preview control and the covered content cannot receive input
- **AND** Escape dismisses an open preview menu first
- **AND** Close or Escape in the normal preview with no menu open restores the same draft, selected message and reading position
- **AND** focus returns to the original thumbnail or to the same reader if the thumbnail has left the list

#### Scenario: Leave or replace a preview

- **WHEN** the user closes the preview, selects another item or leaves the reader
- **THEN** Brief stops playback and releases the previous selection's preview access
- **AND** late results cannot show the old media or change the new selection
- **AND** a cancelled attempt to leave the reader preserves the preview

#### Scenario: The file is unavailable or access ends

- **WHEN** a file is absent, its preparation fails or Brief loses permission to show it
- **THEN** Brief removes the image and offers only actions allowed for that file's current state
- **AND** the user can close the preview or select another available item
- **AND** Brief does not fetch remote content automatically

### Requirement: Acquisition policies remain independent of display
The source-sync size rule SHALL govern message attachment acquisition independently of the open view. Preparing a viewer SHALL NOT reconnect an account, prompt for a new permission, trigger a reimport or silently retry a cancelled or failed transfer.

#### Scenario: Recent WhatsApp media without opening
- **WHEN** eligible WhatsApp media below 25 MB is imported and its message has never been opened
- **THEN** its existing automatic download continues and the later detail displays the available copy

#### Scenario: Old or expired WhatsApp media
- **WHEN** a connected account's detail opens with on-demand media or retryable expired media
- **THEN** Brief shows the supported explicit action; activating it requests the file or bounded phone recovery once
- **AND** the media appears after the private copy is published, without a second request caused by polling

#### Scenario: Disconnected or permission-denied source
- **WHEN** a source account is disconnected or source access is denied
- **THEN** retained verified copies remain locally viewable
- **AND** unavailable copies retain their truthful source state without acquisition or a permission prompt

### Requirement: Unsupported media stays inspectable
Supported raster, video and audio resources and verified PDFs through their separate document boundary SHALL be viewable. HEIC/HEIF primary images and TIFF pages SHALL support local raster previews; SVG SHALL support static raster previews without delivering source SVG to a renderer. MP3, M4A/AAC, Ogg/Opus, WAV and FLAC SHALL support native playback or a local compatible derivative. Common AVI, MKV, WMV, FLV, MPEG and 3GP video and unsupported MP4/MOV codecs SHALL support bounded local remuxing or transcoding when their streams are decodable. Support SHALL NOT promise every encrypted, malformed or unsupported feature within a container. HTML, raw SVG, embedded web players and arbitrary document types SHALL NOT be admitted to the viewer. Unsupported codecs, malformed files, resource limits and resource failures SHALL have a visible fallback without hiding source metadata or deleting the private copy. Existing Retry, Cancel and Reveal actions SHALL remain available according to source state. Preview conversion SHALL preserve original bytes, filenames and metadata, SHALL NOT change successful acquisition state, and SHALL NOT imply OCR, transcription, retrieval extraction or a new attachment download size cutoff.

#### Scenario: Unsupported image or video
- **WHEN** an attachment uses an image or video format neither the installed renderer nor its permitted local conversion can decode
- **THEN** Brief reports that it cannot display the format and retains the applicable Reveal action
- **AND** it preserves the original bytes and successful acquisition state

#### Scenario: Media-only message
- **WHEN** a message contains a supported photo or video with no body text
- **THEN** the media is displayed independently of the existing truthful body-empty notice

#### Scenario: Active document disguised as an image
- **WHEN** source markup references an SVG, HTML file, remote web player or unrelated local file
- **THEN** that markup gains no decoder resource through the media viewer
- **AND** only a separately authorized verified SVG attachment can produce a static raster preview, without executing scripts or resolving external resources

#### Scenario: Phone photo and scan
- **WHEN** a verified HEIC/HEIF photo or multi-page TIFF is selected and fits the preview budgets
- **THEN** the selected image/page appears as a local raster preview with supplied navigation for other primary images/pages
- **AND** the reader identifies any preview-resolution limitation while Reveal selects the original

#### Scenario: Static SVG
- **WHEN** a verified self-contained SVG is selected
- **THEN** a static raster preview appears without script execution, animation, remote requests or unrelated filesystem reads
- **AND** an SVG requiring prohibited external resources instead receives a visible unsupported fallback

#### Scenario: Video normalization
- **WHEN** a selected decodable video has an unsupported container or codec
- **THEN** a compatible local preview is prepared within the conversion budgets and played with supplied controls without autoplay
- **AND** preview failure does not mark the acquired original as failed or start a new download

### Requirement: Resource lifetime follows current source ownership

Media resources, document windows and derivative preparation SHALL refer only to verified attachments owned by the displayed authorized retained source record/version. Verified source deletion SHALL preserve already-held Brief-owned bytes under this authority; it SHALL not trigger a new download. Delete from Brief, pending account deletion, replaced attachments and unowned or purged versions SHALL lose resource access, close affected document windows and cancel affected preparation. Historical versions SHALL retain access only to their exact still-owned verified copies, never silently substitute newer bytes. Late preparation or transfer replies SHALL NOT display another selection's media or publish a stale derivative. Source indexing and stored personal, work or ambiguous context SHALL NOT gate local media viewing. Leaving a detail SHALL stop its playback, close its PDF windows and release its leases; preparation with no remaining current lease SHALL terminate its actual decoding/conversion work promptly.

#### Scenario: Deleted or replaced while open

- **WHEN** a WhatsApp message is deleted from Brief, an attachment is replaced or its account enters deletion while media is open
- **THEN** the affected media is removed, playback stops, PDF windows close, affected conversion is cancelled and subsequent requests for its old resource are refused

#### Scenario: Rapid selection changes

- **WHEN** the user selects another record before the previous record's media response returns
- **THEN** the previous preparation is cancelled, its late response is discarded and its resource access is released without altering the newly selected record
- **AND** decoding/conversion with no other current lease stops instead of continuing in the background

#### Scenario: Indexing and contexts

- **WHEN** retrieval is unavailable or indexing and the user opens retained personal, work and ambiguous Content
- **THEN** each detail can display its permitted local copies without an LLM call or context reclassification

#### Scenario: Shared conversion lease

- **WHEN** two live details share a current conversion and one detail closes
- **THEN** the closed detail loses its authority while the remaining detail can finish the shared conversion
- **AND** closing the last detail terminates unfinished work

#### Scenario: Deleted at source with copied file

- **WHEN** a supported record is proven deleted at source after its attachment was acquired
- **THEN** its authorized retained-record reader can still display the verified held copy with Deleted at source without acquiring a missing file

### Requirement: Local previews have bounded disposable storage
Local preview preparation SHALL have finite input, decoded-pixel/page, output-byte, concurrency, queue, elapsed-time and managed-disk budgets. Preparation SHALL NOT block body reading, lists or source acquisition. A limit or failure SHALL be reported as a preview state separate from source acquisition. Completed previews SHALL be reusable only for the same verified original version and preview policy/decoder version. Cached bytes SHALL confer no access authority, SHALL never replace the original, and SHALL be removable without damaging source records. Incomplete work SHALL be cleaned after interruption. Account deletion, source retention removal and attachment removal SHALL revoke access and clean related previews and staging without allowing late work to recreate deleted data. Kept disconnected copies SHALL remain eligible for local previews without reconnecting.

#### Scenario: Reopen and invalidate cache
- **WHEN** a detail reopens with an unchanged verified original and preview policy
- **THEN** a completed preview is reused under fresh current authority without another conversion
- **AND** replacement of the original or a policy/decoder-version change prevents reuse of the old preview

#### Scenario: Large or slow conversion
- **WHEN** a preview exceeds a budget or its deadline
- **THEN** preparation stops, incomplete output is removed and the detail reports a preview limitation with the original's applicable Reveal action
- **AND** body reads and acquisition continue independently with no new download cutoff

#### Scenario: Disconnect and delete
- **WHEN** one account is disconnected with kept copies and another account enters deletion during a conversion
- **THEN** the kept account's authorized previews remain locally available without reconnecting
- **AND** the deleting account loses access immediately, its conversion terminates and late completion cannot recreate its cached files

#### Scenario: Interrupted conversion
- **WHEN** Brief restarts after a conversion was interrupted
- **THEN** incomplete staging is removed, completed current previews can be reused only after ownership checks, and no media preparation starts before a detail requests it

### Requirement: Obsidian embedded media is shown from the vault
A live Obsidian note's detail SHALL show the images and videos its body embeds (`![[file]]`) in the same library gallery as other sources, in embed order, beside the Markdown. The Markdown SHALL keep a labelled reference where each embed sits.

Brief SHALL read each displayed file directly from the vault, only while that note's detail is open. It SHALL NOT make a private copy, so connecting a vault adds no attachment storage to Brief.

A file SHALL be displayed only when all of these hold:
- the embed resolves to a single file in the same vault;
- the file is not excluded by Obsidian's Excluded files;
- its path stays inside the vault without passing through a symbolic link or, on Windows, an unverified reparse point/junction;
- its verified platform file identity (device/inode on macOS; volume/file identity on Windows), size and modification time still match what the last check recorded;
- it meets the same image and video type policy as other sources.

Embedded files that cannot be displayed (for example PDF, HEIC or CSV) SHALL be listed with a Reveal action that shows the original file in the operating system file manager. Viewing SHALL never write to the vault.

Media SHALL be unavailable, with the reason shown and the note's text still readable, when:
- the note is removed;
- the vault is unavailable, replaced or blocked by the operating system;
- the account is disconnected with data kept;
- the file changed since the last check, until the next check records it.

#### Scenario: Embedded screenshot
- **WHEN** a live note embeds `![[diagram.png]]` and the file is in the vault
- **THEN** the note's gallery shows the image with the library's zoom and fullscreen, and the body still shows a labelled reference at the embed

#### Scenario: Embedded video
- **WHEN** a live note embeds a supported video
- **THEN** the gallery offers it with native playback controls and it does not autoplay

#### Scenario: No copy is made
- **WHEN** a vault with 200 MB of embedded images is connected and its notes are opened
- **THEN** Brief's private file folders gain no copy of those images

#### Scenario: Non-displayable embed
- **WHEN** a note embeds `![[report.pdf]]`
- **THEN** the detail lists `report.pdf` with Reveal, which shows the original file in the operating system file manager, and nothing is decoded

#### Scenario: Image edited after the last check
- **WHEN** the user edits an embedded image in another app while the note is open in Brief
- **THEN** that image shows as changed and unavailable until the next check, and then displays the new version

#### Scenario: Vault blocked or disconnected
- **WHEN** the operating system blocks the vault, or the user disconnects it with Keep
- **THEN** the note's text stays readable and each embedded file shows why it cannot be displayed, without a permission prompt or a reconnection

#### Scenario: Symbolic link or escape
- **WHEN** an embed resolves to a path that is a symbolic link, or passes through one, to a file outside the vault
- **THEN** no resource access is granted and the file is shown as unavailable

#### Scenario: Windows junction escape

- **WHEN** an embed resolves through a Windows junction or reparse point that cannot be verified as contained in the connected vault
- **THEN** no media grant is issued, the file is unavailable and the vault is not written or privately copied

### Requirement: Ask live thread panes use live-detail media authority

Current Content deliberately opened beside Ask SHALL use the same verified source-specific live-detail attachment and media actions as the shared Inbox and Content reader for Gmail, Apple Mail, iMessage, WhatsApp and Slack. Authority SHALL come from the displayed authorized retained source record/version and its exact attachment ownership, never from an answer, citation URL, hover excerpt or saved source copy. Existing source acquisition policies SHALL remain unchanged; opening surrounding context alone SHALL not bulk-request files or authorize offscreen/collapsed media. Supported visible selected or explicitly expanded live details SHALL reuse existing media grants and controls. Closing, replacing or invalidating a thread pane SHALL stop playback, release its grants and cancel unowned preparation using the existing source/account lifecycle fences. Ask answers, citation previews and frozen saved copies SHALL remain inert and SHALL NOT provide media URLs or attachment bytes.

#### Scenario: Live image beside frozen evidence

- **WHEN** a user opens a cited live message with a verified local image beside Ask
- **THEN** the shared reader may display the image through current live-detail authority while its frozen hover preview and Sources copy remain inert

#### Scenario: Collapsed or offscreen context

- **WHEN** an email thread contains collapsed image-bearing emails or chat history contains offscreen attachments
- **THEN** grouping alone grants no media or bulk file acquisition for those records

#### Scenario: Closing during preparation

- **WHEN** a thread is closed or replaced while media prepares or plays
- **THEN** that reader's leases are released, playback stops and preparation without another current lease ends; a late result cannot appear in the replacement thread

#### Scenario: Removed source fallback

- **WHEN** a record is proven deleted at source and the user opens only its citation's frozen version view
- **THEN** sent attachment facts remain inspectable but the copy supplies no decoder resource, current media URL or file bytes

#### Scenario: Purged record while media is open

- **WHEN** Delete from Brief is accepted for an open cited record
- **THEN** its grants are revoked, playback and PDF windows close, owned conversion work is cancelled and late work cannot recreate the deleted media

### Requirement: Development fixtures acquire benign decodable media
In a development build, with a source's own development fixture on, a test-only media corpus option SHALL make that fixture acquire benign, decodable files. The files SHALL be generated synthetic images, audio, video and PDFs, plus inert text, HTML and command files, each with declared bytes and a declared digest. The corpus SHALL include two files with different bytes but the same readable name, and one attachment the fake source cannot supply. The files SHALL pass through the source's normal acquisition, verification, readable naming, media and file-action paths, so no stored row is rewritten. The option SHALL be ignored when the source fixture is off and in packaged builds. It SHALL NOT be a product setting or control, and SHALL NOT change any real source's acquisition.

#### Scenario: Valid media through a fixture
- **WHEN** a development build runs with the Gmail fixture and its media corpus option on, and the user opens the corpus message
- **THEN** its photo, audio, video and PDF are acquired, verified and viewable with the library controls, and each saved copy's digest equals the declared file's

#### Scenario: Same readable name, different bytes
- **WHEN** the corpus delivers two different PDFs that are both named `report.pdf`, in one message and in two messages within the same minute
- **THEN** each keeps a distinct readable name in its account folder, and Reveal, Save a copy and View PDF each act on that attachment's own bytes

#### Scenario: Attachment the source cannot supply
- **WHEN** the corpus lists an attachment that the fake source answers as not found
- **THEN** the detail shows that attachment's real failed or unavailable state with only its supported actions, and no file is fabricated

#### Scenario: Option without its fixture
- **WHEN** the media corpus option is set but its source fixture is off, or the build is packaged
- **THEN** no corpus file is acquired and real acquisition is unchanged

### Requirement: Embedded PDFs keep the isolated document boundary

The embedded viewer SHALL use only the verified selected PDF. Its document bytes and private path SHALL stay outside the Brief renderer. The current PDF limits, permission denials and link policy SHALL also apply to embedded viewing.

#### Scenario: Open the full PDF viewer

- **WHEN** the user selects Open PDF in Knowledge
- **THEN** the full viewer opens the exact verified file through its own isolated document access
- **AND** the file pane stays available to return to

#### Scenario: Preview cannot safely load

- **WHEN** the document is malformed, exceeds a preview limit or the embedded renderer fails
- **THEN** the preview ends and Knowledge shows the applicable fallback and available verified file actions

#### Scenario: The file or preview loses its owner

- **WHEN** the user closes the file pane, opens the source message, changes to another file or loses access to the current copy
- **THEN** Brief releases the embedded document access and refuses requests from the old viewer
- **AND** completion from the old viewer cannot replace the current preview
