# Content inspection Specification

## Purpose

Let users inspect the records Brief has actually imported, grouped by source, with readable details and honest acquisition coverage independent of search indexing.

## Requirements

### Requirement: Content source navigation
Brief SHALL expose Browse imported content at the bottom of the Settings index. The main sidebar SHALL omit its Content entry. The Settings link SHALL open the existing Content browser. Existing Content list and record addresses SHALL remain usable. Users SHALL be able to select an existing Content-producing source and, where available, account, browse its stored items and open one item's details. Gmail, Apple Mail, Apple Notes, Apple Calendar, Google Calendar, Google Drive, iMessage and WhatsApp SHALL be represented. Apple Contacts SHALL remain under Contacts because imported cards are not Content items.

A source SHALL have its own source tab when it has an enabled or retained account, a pending deletion, or a state that asks the user to act. Asking the user to act covers Calendar access not granted on a Google account and an Apple Calendar account that is available but not connected. Every other source SHALL be named once, in one line below the tabs ("Not connected: …") with a link to Settings, rather than as a tab with a zero count. A deep link to such a source SHALL still open it and explain that nothing is imported.

The selected account's coverage SHALL be one line: a status mark, the account, the stored item count and the last check, with Refresh beside it. The import window, incomplete bodies and attachment counts SHALL sit behind a Details disclosure on that line. Failures and states that need the user SHALL stay visible on the line, not behind the disclosure.

Empty and disconnected sources SHALL have informative states rather than disappearing ambiguously. Gmail, Google Calendar, Google Drive, iMessage, WhatsApp and Apple Calendar SHALL additionally distinguish import in progress or interrupted, disconnected with retained data, and cleanup pending. Google Calendar SHALL also distinguish Calendar access not granted, and offer to add Google Calendar to the Google sign-in. Apple Calendar SHALL list one entry per calendar account the local store exposes, SHALL distinguish an account that is available but not connected from one that is connected, and SHALL distinguish calendar access not granted from an empty import. WhatsApp SHALL list one entry per WhatsApp account, labelled with its phone number, and SHALL distinguish an account whose link WhatsApp revoked (Link again) from an empty import. No source SHALL read, list or offer a reimport because of retired legacy rows.

#### Scenario: Source to item and back
- **WHEN** a user opens Content, selects Gmail, Google Calendar, Apple Calendar or Messages, moves to a later page of its list and opens an item
- **THEN** the item's detail is displayed and Back restores the source/account selection, the same page and focus on the opened row
- **AND** direct links have a deterministic return path even without prior navigation history

#### Scenario: Other sources and empty sources
- **WHEN** the user selects a source tab with no imported items, or a disconnected source
- **THEN** Brief reads that source's current storage and explains whether it has no imported data, is disconnected with retained data, needs permission or encountered an acquisition error
- **AND** browsing retained data never reconnects or refetches the source

#### Scenario: Sources never connected
- **WHEN** Gmail, Messages and Obsidian have accounts and no other source has an account or a pending action
- **THEN** Content shows tabs for Gmail, Messages and Obsidian only, and one line names the other sources as not connected with a link to Settings

#### Scenario: Messages awaiting reimport or cleanup
- **WHEN** Messages has no source account on this profile, or its deletion cleanup is still pending
- **THEN** Messages is named in the not-connected line, or keeps its tab and reports cleanup pending without listing the records being deleted
- **AND** no reimport prompt is shown because of retired legacy rows

#### Scenario: WhatsApp account whose link was revoked
- **WHEN** WhatsApp revoked Brief's linked device for one account and the user selects that account in Content
- **THEN** its imported messages are listed, the source state says the device must be linked again, and browsing starts no pairing and no import

#### Scenario: Apple Calendar awaiting reimport
- **WHEN** macOS calendar access is granted but no Apple Calendar account is connected
- **THEN** Apple Calendar keeps its tab, Content lists each available account as not connected, shows no legacy rows, and starts no import on its own

#### Scenario: Google Calendar not yet granted
- **WHEN** Gmail is connected but the Google credential lacks Calendar access, and the user selects Google Calendar
- **THEN** Content explains that Calendar access has not been granted and offers Add Google Calendar, without listing Apple Calendar rows or inventing an empty import

#### Scenario: Coverage details
- **WHEN** the user selects a Gmail account with a finished import and opens Details
- **THEN** the coverage line shows the status, account, item count and last check, and Details adds the import window and the body and attachment counts

#### Scenario: Open Content from Settings

- **WHEN** the user opens Settings and selects Browse imported content in its index
- **THEN** the Content browser opens and Back returns to the Settings visit
- **AND** selecting the Content entry does not start an import or request a permission

### Requirement: Source lists reflect stored data

Content lists and counts SHALL query committed source records independently of search, embeddings and canonical Contact links. Stored counts SHALL distinguish active and Deleted at source records; both retained kinds SHALL remain browsable, while locally purged records SHALL be hidden immediately. Lists SHALL support stable cursor pagination and remain responsive on large imports. Search-index readiness MUST NOT hide imported records. Counts and coverage SHALL distinguish locally stored records, configured acquisition window, excluded categories, last successful acquisition and pending/failed body or attachment work. A provider's whole-mailbox total MUST NOT be presented as an exact expected filtered import count. iMessage list rows SHALL show a conversation label (the chat's display name, else its counterpart handle) and the message direction alongside the preview, without presenting that label as a stored title.

#### Scenario: Stored but not indexed

- **WHEN** Gmail or iMessage records are committed but retrieval is indexing or unavailable
- **THEN** those records appear in the source list and their details remain readable
- **AND** the UI distinguishes imported data from search readiness

#### Scenario: Legacy consumers unavailable

- **WHEN** a profile carries no legacy Content, as every profile does after schema 035
- **THEN** Content source selection, stored counts, pagination, details and attachment actions work entirely from each source's own tables

#### Scenario: Partial acquisition and large list

- **WHEN** an import stops after several pages or attachments are still pending
- **THEN** committed items remain browsable with truthful incomplete coverage and pending/failed counts
- **AND** pagination does not load full message bodies or attachment bytes into each list response

#### Scenario: Transition storage

- **WHEN** any Content source is listed
- **THEN** its list reads that source's own tables, with no legacy Content fallback that could conceal missing imports

#### Scenario: Messages coverage

- **WHEN** a user selects Messages after a partial or complete import
- **THEN** the header shows the stored message count, import window, whether the walk is complete, last completed import, and attachment copies pending, copied, unavailable at the source and failed
- **AND** it never presents a helper or chat total as the expected import count

#### Scenario: Coverage counts on a large mailbox

- **WHEN** Content or Inbox shows coverage for a Gmail account with tens of thousands of stored messages and gigabytes of bodies
- **THEN** the stored count and the incomplete-body count are computed without reading any message body, and are the same numbers as before

### Requirement: Readable source-specific detail

The detail view SHALL present a readable title, source/account, meaningful dates, privacy context, body availability and formatted sanitized body. Gmail details SHALL show From, To, Cc and available Bcc separately, labels, attachment filenames/types/sizes/status and source-opening affordances. iMessage details SHALL show the sender and recipients as stored, with the user shown as Me, direction, chat display name or identifier, group or one-to-one, service, receiving handle when stored, reactions with their senders, edit or unsend markers when stored, and attachments with filename, type, size and copy status. WhatsApp details SHALL show the sender and recipients as stored, with the user shown as Me and each party's observed name next to its phone number or WhatsApp handle; direction; the chat name and whether it is a direct or group chat; the quoted message when stored; forwarded and edited marks; reactions with their senders; and attachments with media type, file name when reported, size and download status. A WhatsApp message proven deleted at source SHALL show Deleted at source, who deleted it when stored (the sender for everyone, or you for yourself) and when, together with retained acquired text, caption, reactions and attachment facts. It SHALL NOT invent a body or acquire missing files. Explicitly purged records SHALL show Deleted from Brief without source content. A WhatsApp account's source state SHALL report older-history coverage: how many chats reach the chosen window, how many have nothing older on the phone, and how many are still pending. A secondary import-details section SHALL expose safe stored identifiers, import/revision status and available source fields for verification, while keeping technical data out of the main reading flow. Other sources SHALL show available source-specific metadata without inventing missing fields. Wherever a detail or list row shows a party (sender, recipient, attendee, reaction or quoted sender) whose identity a Contact holds, it SHALL link to that Contact, and SHALL show the Contact's name in place of the recorded address, number or handle only when one of the user's contact cards holds that identity or a card or the user's own merge joined it; otherwise it SHALL keep the recorded text in view. The user SHALL read as Me, with their own address or handle available on hover rather than in the text. A one-to-one chat SHALL be titled by the other person's verified Contact name, and an unnamed group by up to three members' first names and a count.

#### Scenario: Mail verification

- **WHEN** a user opens a Gmail item
- **THEN** the rendered roles, dates, labels, body status and attachment metadata correspond to the stored source record
- **AND** the user can inspect safe additional imported fields without reading raw JSON or SQL

#### Scenario: Message verification

- **WHEN** a user opens an iMessage item from a group chat with reactions and attachments
- **THEN** the rendered sender, recipients, direction, service, reactions and attachment states correspond to the stored source record
- **AND** import details show the message GUID, row number, chat GUID and revision, while handles display as stored without an invented Contact name

#### Scenario: WhatsApp message verification

- **WHEN** a user opens a WhatsApp message from a group chat with a quoted reply, reactions and a photo
- **THEN** the rendered sender, recipients, direction, quote, reactions and attachment state correspond to the stored record
- **AND** import details show the chat JID, message ID and revision, and never the helper's store path or any session material

#### Scenario: Deleted WhatsApp message

- **WHEN** a user opens a WhatsApp message that the sender later deleted for everyone
- **THEN** the detail says Deleted at source, identifies the sender's deletion and time when known, and shows the previously acquired content and attachment facts

#### Scenario: Incomplete or unavailable body

- **WHEN** a body is source-empty, not-downloaded, partial, encrypted or failed
- **THEN** the detail explains that specific state, renders available safe text where appropriate and never passes a preview off as the complete body

#### Scenario: Safe readable formatting

- **WHEN** a message contains headings, lists, links, scripts, embedded remote images or malformed markup
- **THEN** useful text formatting is readable without executing HTML, loading tracking images or navigating unsafe links
- **AND** personal, work and ambiguous items can all be inspected locally without an LLM call or context reclassification

### Requirement: Attachment verification and actions
Gmail, iMessage and WhatsApp details SHALL show attachment file states separately from message import state. For Gmail and WhatsApp the file is a download from the provider, and for iMessage it is a local copy of the original. A WhatsApp attachment SHALL distinguish media over the helper's download limit and media WhatsApp no longer serves, both reported as unavailable at the source. Users SHALL be able to retry failed or missing files when acquisition is enabled, cancel pending work and reveal verified local files in Finder. Disabled accounts SHALL require explicit reconnect before retries. File actions SHALL resolve stored attachment identifiers in main, including which source owns them, rather than accept arbitrary filesystem paths or a source name from the renderer. Reveal SHALL show Brief's verified file, never the Messages original. Opening a WhatsApp message SHALL show the attachment state and supported actions. Only an explicit Download or recovery action SHALL request on-demand media or ask the phone to re-upload expired media. Disconnected accounts SHALL retain their reconnect guidance. Media gone from the phone SHALL offer no Retry. Outlook Mail and Slack details SHALL also show each file's state separately from message import state. They SHALL reveal and save verified copies through the same stored-ID resolution, and offer Retry and Cancel only where that source's acquisition supports them. An Outlook cloud link and a Slack file without bytes SHALL show their name and link with no file action. This change SHALL NOT offer extraction, OCR or automatic opening/execution.

#### Scenario: Opening an older WhatsApp message
- **WHEN** a user opens a WhatsApp message from eight months ago with an eligible on-demand photo
- **THEN** the photo offers Download and stays on demand until requested. Reveal becomes available after verification

#### Scenario: Download and retry
- **WHEN** a file is pending, downloading, downloaded, cancelled, missing or failed
- **THEN** the inspector renders that state with applicable cancel/retry/reveal actions and uses byte progress only when measured
- **AND** unsupported progress measurement produces an indeterminate indicator rather than a fabricated percentage

#### Scenario: Copy unavailable at the source
- **WHEN** an iMessage attachment's original is not on this Mac
- **THEN** the inspector says the original is unavailable in Messages and offers retry only while the account is enabled, without implying Brief lost a file it had copied

#### Scenario: WhatsApp media unavailable
- **WHEN** a WhatsApp video exceeds the helper's download limit, or an old photo is no longer served by WhatsApp
- **THEN** the inspector names that reason, offers no retry for the over-limit video, and offers retry for the expired photo only while the account is enabled and linked

#### Scenario: Deleted or stale selection
- **WHEN** an item or attachment is removed while its detail is open or a previous asynchronous response arrives after source selection changes
- **THEN** the UI shows a removed/missing state or discards the stale response, without displaying another source's data or revealing an unrelated file

#### Scenario: Outlook Mail and Slack file states
- **WHEN** a user opens an Outlook Mail message with a downloaded file and a cloud link, and a Slack message with a downloaded file and a file Slack no longer serves
- **THEN** each downloaded file offers Reveal and Save a copy over its verified copy, the cloud link and the unserved file show their name and reason with no file action, and opening the detail fetches nothing beyond each source's existing on-open rules

#### Scenario: Account removed while a file action is pending
- **WHEN** an owned account enters deletion while one of its downloads is pending, its media is preparing or its detail is open
- **THEN** the pending work ends without success, the detail shows the account's removal, no copy from that account can be revealed or saved, and a late reply cannot restore its content

### Requirement: Direct Apple Mail inspection and coverage
Apple Mail Content summaries, account lists and details SHALL read committed source records independently of search, embeddings and canonical Contact links. Lists SHALL use stable cursor pagination and summary-only responses. Details SHALL show sender/recipient roles, mailbox/account, available dates and flags, context, truthful body state, sanitized text and safe import metadata. Coverage SHALL distinguish the acquisition window/exclusions, message completion, unavailable bodies, unknown attachment coverage, file readiness, last success and errors. New source-record reads MUST NOT fall back to legacy Apple Mail Content.

#### Scenario: Partial import and unavailable retrieval
- **WHEN** only part of an Apple Mail import has committed or retrieval is indexing/unavailable
- **THEN** committed rows remain browsable with accurate stored counts and partial coverage, without implying search readiness

#### Scenario: Personal, work and ambiguous details
- **WHEN** a user opens each privacy context, including mail containing unsafe markup and remote tracking images
- **THEN** local inspection preserves context and readable formatting without executing markup, loading remote resources or calling an LLM

#### Scenario: Disabled or removed source
- **WHEN** acquisition is disabled with retained copies, deletion is pending or a selected item is removed
- **THEN** browsing never reconnects, pending deletion is excluded and removed/stale responses cannot show another item's data

### Requirement: Apple Mail attachment action parity
Apple Mail details SHALL provide Gmail-equivalent attachment filenames/types/sizes, explicit availability, measured progress where available, retry, cancel and Reveal in Finder for verified Brief-owned copies. File actions MUST resolve stored attachment IDs and validate source/account ownership rather than accept arbitrary paths. Remote-only resources SHALL explain that downloading in Mail is required before Retry; unknown coverage MUST NOT be shown as no attachments. Files MUST NOT be automatically opened, executed or uploaded.

#### Scenario: Ready, failed and not-downloaded files
- **WHEN** a file is ready, pending, copying, cancelled, failed, missing or not-downloaded
- **THEN** the corresponding status and applicable actions are shown, Reveal verifies the local copy and unmeasured progress stays indeterminate

#### Scenario: Hostile paths and stale selection
- **WHEN** an attachment has a traversal filename, a source/destination symlink escapes its root or a stale action targets a deleted/replaced part
- **THEN** it cannot read/reveal an unrelated path or publish stale bytes, and the UI shows the applicable missing/error state

### Requirement: Direct Apple Notes inspection and honest coverage
Apple Notes lists, counts and details SHALL read committed source-owned records independently of search/embeddings after explicit migration. Lists SHALL support stable cursors and summary-only responses. Details SHALL display creation/modification dates, folder, pin, privacy context, sanitized text and truthful body availability. Unsupported rich-content coverage MUST be labeled honestly. Migrated reads MUST NOT fall back to legacy Content.

#### Scenario: Import pending or retrieval unavailable
- **WHEN** Apple Notes has committed notes but acquisition is partial or retrieval is indexing/unavailable
- **THEN** those notes remain browsable with accurate committed counts, coverage and last-success/error information, without implying complete import or working Search/Ask

#### Scenario: All privacy contexts
- **WHEN** personal, work and ambiguous notes with hostile markup are opened
- **THEN** each is inspected locally with preserved context, sanitized readable text and no inference call, script execution or remote image loading

#### Scenario: Unavailable or disconnected store
- **WHEN** Apple Notes is missing, permission-denied or disabled with retained data
- **THEN** its distinct Content entry explains the actual state, retained-data reads never reconnect it, and stale item responses cannot display another account's data

#### Scenario: Partial body
- **WHEN** an Apple note's rich content is only partially decoded or its body is encrypted/not-downloaded
- **THEN** the detail states the coverage limitation and never shows its preview as a full body

### Requirement: Google Calendar inspection and coverage
Google Calendar summaries, account lists and details SHALL read committed source records, independently of search, embeddings and canonical Contact links. New Google Calendar reads MUST NOT fall back to legacy Content.

**Lists** SHALL use stable cursor pagination, return summaries only, and order occurrences by start, newest first. Each row SHALL show:

- the title, with a placeholder that is not stored when there is none;
- the start and end, or the all-day date range;
- the calendar name and location;
- a Cancelled label when the occurrence is marked cancelled.

**Coverage** SHALL show:

- the stored occurrence count and the cancelled count;
- both window edges;
- the calendars, marking any that are no longer listed or unavailable;
- whether the first walk is complete;
- the last successful sync and the last error.

**Details** SHALL show:

- the title, calendar and Google account;
- the time range in the event's own time zone, with the zone named, or the all-day dates;
- the status, with a cancelled occurrence shown as cancelled together with when Brief learned of it;
- the event type, and for a recurring occurrence its series rules as stored and its original start;
- the organizer, the creator, and each attendee with their response, optional flag, room flag and comment;
- a note when Google omitted the attendee list;
- the location, the conference link, the attachment links and an Open in Google Calendar action;
- the context, the truthful body state and the sanitized description;
- an import-details section with the calendar identifier, event identifier, iCalendar UID, series identifier, provider revision and record revision.

External links SHALL open only when the user clicks them, and only through the application's allowlisted external-URL rule. Inspection SHALL NOT load remote resources or download attachments.

#### Scenario: Partial import and unavailable retrieval
- **WHEN** only part of the first Google Calendar walk has committed, or retrieval is indexing or unavailable
- **THEN** committed occurrences remain browsable with accurate stored counts and incomplete coverage, without implying search readiness

#### Scenario: Personal, work and ambiguous details
- **WHEN** a user opens a personal, a work and an ambiguous occurrence, including one whose description contains unsafe markup and a remote tracking image
- **THEN** each shows its stored context and readable formatting without executing markup, loading remote resources or calling an LLM

#### Scenario: Cancelled occurrence
- **WHEN** a user opens an occurrence Google reported as cancelled after import
- **THEN** the list row and the detail both say it was cancelled, show when Brief learned of it, and still show its last known time, calendar and participants

#### Scenario: All-day and cross-zone times
- **WHEN** a user in one time zone opens an all-day event and a timed event whose start and end zones differ
- **THEN** the all-day dates are shown as stored without shifting a day, and the timed event names its zones instead of silently converting them

#### Scenario: Disabled or removed source
- **WHEN** acquisition is disabled with retained occurrences, deletion is pending, or a selected occurrence is removed
- **THEN** browsing never reconnects, occurrences pending deletion are excluded, and removed or stale responses cannot show another item's data

#### Scenario: Unsafe links
- **WHEN** an event's link, conference entry or attachment URL is not an allowed https URL
- **THEN** it is shown as text and cannot be opened from the detail view

### Requirement: Google source-card inspection and coverage
Brief SHALL provide a Google Contacts cards view separate from Apple cards, canonical Contacts and Content items. It SHALL read committed Google source tables with account-scoped cursor pagination, summary-only list responses and structured source-specific details. Details SHALL show available names, labeled identifiers, organizations, addresses, dates, notes, URLs, custom fields and safe provenance. It MUST NOT fabricate absent data or require canonical person matching or retrieval readiness.

#### Scenario: Imported cards before retrieval cutover
- **WHEN** real Google cards have committed while Search or indexing is unavailable
- **THEN** cards and details remain inspectable, show current association availability and link to verified canonical associations when present, without requiring matching or indexing to finish.

#### Scenario: Coverage and retained cards
- **WHEN** import is in progress, interrupted, access-denied, complete, disconnected with retained data or cleanup-pending
- **THEN** the view distinguishes that state, shows stored counts and last success/error, lists committed retained cards without reconnecting, and hides pending-deletion cards.
- **AND** a full reread following sync-token expiry identifies unverified removal coverage instead of presenting stored totals as an exact mirror of Google.

#### Scenario: Privacy and hostile text
- **WHEN** a personal, work or ambiguous card contains markup, links or image references
- **THEN** inspection retains context, escapes structured text, sanitizes notes and makes no LLM call or automatic remote-resource request; links open only on user action through the existing URL policy.

#### Scenario: Pagination and stale selection
- **WHEN** a large list is paged, an account is changed, or a selected card is deleted while a detail request is pending
- **THEN** navigation remains responsive, stale results are discarded and a missing card cannot show another account's details.

### Requirement: Apple Calendar inspection and coverage
Apple Calendar summaries, account lists and details SHALL read committed source records, independently of search, embeddings and canonical Contact links. New Apple Calendar reads MUST NOT fall back to legacy Content.

**Lists** SHALL use stable cursor pagination, return summaries only, and order occurrences by start, newest first. Each row SHALL show:

- the title, with a placeholder that is not stored when there is none;
- the start and end, or the all-day date range;
- the calendar name and the location;
- a Canceled label, or a No longer on the calendar label, when the occurrence is marked either way.

**Coverage** SHALL show:

- the stored occurrence count, the canceled count and the no-longer-present count;
- both window edges;
- the calendars of the account, marking any that are no longer exposed or failed to load;
- whether the first walk is complete;
- the last successful run and the last error, including a calendar-access refusal with its state.

**Details** SHALL show:

- the title, the calendar and the calendar account;
- the time range in the event's own time zone with the zone named, the all-day dates for an all-day event, and a floating event shown as having no zone;
- the status, with a canceled or no-longer-present occurrence shown as such together with when Brief learned of it;
- for a recurring occurrence, its series rules as stored, its original start and whether this occurrence is detached;
- the organizer and each attendee with their participant status, role, resource flag and whether it is the user, shown as stored without inventing a Contact name;
- the location and structured location;
- the context, the truthful body state and the sanitized notes;
- an import-details section with the account identifier, the calendar item's external identifier, the occurrence identifier, the series identifier, availability, the record revision and the event's URL field when it has one, as stored text.

Details SHALL NOT offer an Open in Calendar action: Calendar gives no link that opens an event, and the event's URL field (often a meeting or web page) SHALL NOT be offered as the event. Inspection SHALL NOT load remote resources, and Apple Calendar SHALL offer no attachment actions, because it stores no files.

#### Scenario: Reading an occurrence back
- **WHEN** the user opens an imported occurrence of a recurring work meeting with a room and a declined attendee
- **THEN** the rendered time and zone, calendar, account, series rules, original start, participants and their statuses correspond to the stored source record
- **AND** the room is shown as a resource and no participant is presented as a Brief Contact

#### Scenario: Event with a URL field
- **WHEN** the user opens an occurrence whose URL field holds a meeting link
- **THEN** import details show that URL as text, and the detail offers no Open action

#### Scenario: Partial import and unavailable retrieval
- **WHEN** only part of an account's first walk has committed, or retrieval is indexing or unavailable
- **THEN** committed occurrences remain browsable with accurate stored counts and incomplete coverage, without implying search readiness

#### Scenario: Canceled, removed and access-refused states
- **WHEN** an occurrence is canceled, an occurrence is no longer on the calendar, or calendar access is not full
- **THEN** each state is named with the time Brief learned it where applicable, and an access refusal reports the actual access state without hiding previously imported occurrences

### Requirement: Source-scoped WhatsApp history coverage
Reading WhatsApp older-history coverage for Settings SHALL calculate only that source's account history, without calculating other sources' Content summaries. The response SHALL distinguish chats that reached the chosen window, exhausted phone history, remain pending or went unanswered, using committed local state. Disabled accounts with retained data SHALL remain inspectable, accounts pending deletion SHALL NOT expose history being deleted, and an account removed during a read MUST NOT reappear from a late response. Reading history MUST NOT pair a device, contact the phone, request older messages or reconnect an account.

#### Scenario: WhatsApp beside a large mailbox
- **WHEN** Settings requests WhatsApp history on a profile with large Gmail and Apple Mail imports
- **THEN** the history read returns only WhatsApp accounts' coverage and performs no mail summary calculation

#### Scenario: No WhatsApp account
- **WHEN** Settings opens without a WhatsApp account
- **THEN** no WhatsApp history request is made and the Add WhatsApp account control remains available

#### Scenario: Retained and deleting accounts
- **WHEN** one WhatsApp account is disconnected with data kept and another is pending deletion
- **THEN** retained history stays inspectable without reconnecting and the deleting account's history is omitted

#### Scenario: History unavailable or account removed
- **WHEN** a history read fails or its account is removed before the reply is applied
- **THEN** Settings reports unavailable or stale coverage for the failure, never claims a complete window, and ignores coverage for the removed account

#### Scenario: Other Content consumers
- **WHEN** Content or Inbox requests its existing all-source summaries
- **THEN** its existing source/account coverage and inspection behavior remains available independently of the focused Settings history read

### Requirement: Finder reveals readable attachment filenames
View in Finder for Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack SHALL reveal the verified Brief-owned copy directly in its account folder using its safe readable filename and preserved or supported inferred extension, including recognized generic iMessage image payloads. Duplicate names SHALL use the shared minute timestamp suffix, with an attachment ID only for a further collision. This SHALL apply to newly acquired files and existing extensionless copies. A supplied recognizable file extension SHALL allow the user to use normal Finder opening behavior when an appropriate application is installed; Brief MUST NOT automatically open or execute the file or promise support for proprietary source formats. Actions SHALL continue to carry only stored attachment IDs, with paths resolved by main. Revealing a retained available copy MUST NOT depend on retrieval readiness, provider availability or source acquisition permission.

#### Scenario: Standard document in Finder
- **WHEN** a user reveals an available PDF from Content or Inbox
- **THEN** Finder selects the verified copy with a readable `.pdf` filename so the user can open it through normal macOS file association

#### Scenario: Unnamed WhatsApp video
- **WHEN** a user reveals a downloaded unnamed WhatsApp video whose stored MIME type is supported MP4
- **THEN** Finder selects a readable filename ending in `.mp4` and no source filename is fabricated in the source record

#### Scenario: Generic iMessage image in Finder
- **WHEN** a user reveals a verified iMessage `.pluginPayloadAttachment` copy whose bytes identify a supported PNG, JPEG or ICO file
- **THEN** Finder selects the same bytes with the recognized image extension directly in the account folder and the inspector preserves the original source filename

#### Scenario: Duplicate document in Finder
- **WHEN** a duplicate document is revealed and its timestamped name is unique
- **THEN** Finder selects the readable document name with a timestamp down to the minute before the extension, without requiring an attachment subfolder

#### Scenario: Same name, different bytes
- **WHEN** two attachments with different bytes share the readable name `report.pdf`, in one message or in two messages acquired within the same minute
- **THEN** each copy keeps its own readable name (the timestamp, then the attachment ID for a further collision), and Reveal, Save a copy and View PDF for each attachment act on exactly that attachment's verified bytes

#### Scenario: Existing file with acquisition disabled
- **WHEN** an existing extensionless copy is revealed while its account is disconnected or source access is denied, and retrieval is unavailable
- **THEN** local naming and Reveal still work without acquisition, reconnect or inference

#### Scenario: Naming error and repeat action
- **WHEN** local naming fails although the existing copy remains available
- **THEN** the view reports a local file-action error, preserves the available state and allows View in Finder to be repeated after the filesystem problem is resolved

#### Scenario: Missing or stale file
- **WHEN** the verified copy is absent or its attachment is removed or replaced before Reveal completes
- **THEN** the action reports the applicable missing or stale state and never reveals an unrelated file

### Requirement: All live Content body readers use Markdown presentation
Every live sanitized Content body SHALL use the shared Markdown viewing behavior in full-page Content and embedded Inbox readers, including details reached through Search, Today and Contact history. Each reader SHALL present the body by the formatting rules of its source and its stored body format (markdown-viewers), so a plain-text body, a WhatsApp body, a Slack body and an Obsidian note each read as their source shows them. Source-specific metadata, attachment actions, context and all six body availability states SHALL remain visible according to the existing source contract. The viewer SHALL display available text for an ok or partial body without replacing unavailable bodies with previews. Formatting SHALL require no acquisition, permission prompt, retrieval readiness or model call, and SHALL NOT change the stored record.

#### Scenario: Full-page and embedded parity
- **WHEN** a stored mail, message, note or calendar body with Markdown structure is opened in Content and Inbox
- **THEN** both readers show the same body formatting and preserve their source-specific metadata and supported actions

#### Scenario: Entry from another surface
- **WHEN** a user follows a live record link from Search, Today or a Contact's history
- **THEN** the destination shows the same Markdown body viewer as opening that record directly in Content

#### Scenario: Partial or unavailable body
- **WHEN** a body is partial, source-empty, not-downloaded, encrypted, failed or marked ok with no text
- **THEN** the existing distinct notice remains visible, partial text is formatted when present, and no preview is presented as a full body

#### Scenario: Denied source or unavailable retrieval
- **WHEN** source access is denied or an account is disconnected with retained data, and retrieval is indexing or unavailable
- **THEN** readable retained bodies still render locally when inspection permits them, and unavailable or removed records retain their honest state without starting an import

#### Scenario: All stored contexts
- **WHEN** personal, work and ambiguous records are inspected
- **THEN** all use the same Markdown viewing behavior and retain their stored context

#### Scenario: Same source formatting on every surface
- **WHEN** a Slack message with a nested list is shown in a Chat thread, in the Inbox reader, in its Content record and in a Contact's history
- **THEN** every surface shows the same list levels and line breaks

#### Scenario: Retained record of a disconnected account
- **WHEN** a Slack or WhatsApp record is retained after its account was disconnected
- **THEN** its body shows with the same source formatting as a record of a connected account, without an import

### Requirement: Live readers compose supported local media
Live Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack readers SHALL compose a library-provided local media section beside their existing Markdown bodies and source-specific details. Content and embedded Inbox SHALL provide the same image, video and audio viewing behavior and explicit View PDF action, including details reached from Search or Contact history. File statuses and applicable Retry, Cancel and Reveal actions SHALL remain visible. Preview preparation, preview limits and preview failures SHALL be distinct from source transfer status and SHALL NOT conceal source metadata or body availability. Sources without private media acquisition SHALL retain their existing truthful inspection behavior and SHALL NOT promise unavailable preview capabilities. The media section SHALL NOT render remote body image references or claim exact source-layout fidelity. PDF viewing SHALL open a separate local library viewer only on explicit action.

#### Scenario: Content and Inbox parity
- **WHEN** a user opens the same source record containing available images and videos in Content and Inbox
- **THEN** both show the same local media, body and applicable file actions

#### Scenario: Detail reached through Search
- **WHEN** the user follows a live record result containing a photo
- **THEN** the destination starts the same detail media preparation as direct Content navigation
- **AND** the Search result list itself has prepared no media

#### Scenario: Source does not acquire files
- **WHEN** a user opens an Apple note with partial rich content, a Google Calendar event with Drive links or an Apple Calendar occurrence
- **THEN** the reader retains its existing source-specific body, coverage and link behavior without inventing a working media viewer

#### Scenario: Source layout and remote references
- **WHEN** mail includes Content-ID image references and remote newsletter images
- **THEN** available image attachments can be viewed in the local media section without fetching the remote references
- **AND** the reader does not claim to reproduce the original email layout

#### Scenario: Expanded media in both readers
- **WHEN** an available HEIC image, TIFF scan, SVG, audio file, convertible video or PDF is inspected in Content and Inbox
- **THEN** both expose the same supported preview or View PDF behavior and retain the original attachment's metadata, state and applicable actions
- **AND** failed or limited preparation never replaces a successful download/copy state with a source failure

#### Scenario: Retained files and permission denial
- **WHEN** source access is denied or an account is disconnected with retained files while retrieval is unavailable
- **THEN** permitted originals and previews remain inspectable locally without acquiring, reconnecting, prompting for permission or invoking a model

#### Scenario: Inert active files
- **WHEN** a verified attachment is an HTML page with a script and a remote image, a `.command` file or a PDF with a JavaScript open action
- **THEN** the HTML and command files gain no viewer and offer only Reveal and Save a copy, the PDF opens only through View PDF without running its action, and nothing is executed or fetched automatically

### Requirement: Direct Obsidian inspection and honest coverage
Content SHALL list each Obsidian account as its own entry, named after its vault. Its notes SHALL be paged by the shared cursor paging, newest note date first, then newest modification, and read from committed records independently of search and embeddings.

A note's detail SHALL show:
- title;
- vault-relative folder;
- note date and where it came from (property, inline field, file name or modification day);
- creation and modification times;
- privacy context;
- tags;
- properties, with invalid properties labelled;
- the Markdown body (Content's text, per source storage);
- its links, grouped as resolved, unresolved, ambiguous and excluded;
- body status.

A removed note SHALL show since when, and why: missing from the vault, or excluded in Obsidian. Coverage SHALL report, per vault:
- stored notes;
- removed notes;
- notes excluded by Obsidian's Excluded files, and any skipped invalid entries;
- notes not downloaded;
- notes that failed to read;
- the last completed check;
- the account's access state.

#### Scenario: Import pending or retrieval unavailable
- **WHEN** a vault's first import is partial or the search index is still indexing or unavailable
- **THEN** its stored notes remain browsable with accurate counts, and nothing implies a complete import or working Search and Ask

#### Scenario: Permission needed with retained notes
- **WHEN** macOS blocks a connected vault
- **THEN** its Content entry explains the permission state and keeps showing the notes already imported

#### Scenario: Removed note
- **WHEN** the user opens a note marked removed
- **THEN** the detail shows its last stored text and says since when it has been missing from the vault

#### Scenario: Following a link in the live reader
- **WHEN** the user activates a resolved link in a live Obsidian note
- **THEN** Content opens the linked note's record, and Back returns to the first note at its previous position

### Requirement: Open an Obsidian note in the Obsidian app
A live Obsidian note's detail SHALL offer an "Open in Obsidian" action that asks macOS to open that note in the Obsidian app. Brief SHALL build the request itself from the stored note; no URL or path SHALL come from the renderer. The action SHALL be unavailable, with the reason shown:
- when no app on the Mac handles Obsidian links;
- when the note is removed;
- when its vault is unavailable, replaced or blocked by macOS.

A failed open SHALL show a visible message. The action SHALL NOT change any vault file, and SHALL appear only in live Content, never in saved source copies or Ask answers. Wikilinks in the body SHALL keep navigating inside Brief.

#### Scenario: Open in Obsidian
- **WHEN** the user activates "Open in Obsidian" on a live note by pointer or keyboard
- **THEN** macOS opens that note in the Obsidian app, and Brief stays on the same note

#### Scenario: Obsidian not installed
- **WHEN** no app on the Mac handles Obsidian links
- **THEN** the action is unavailable and says Obsidian isn't installed

#### Scenario: Open unavailable for a removed note
- **WHEN** the detail shows a note marked removed
- **THEN** "Open in Obsidian" is unavailable because the file is no longer in the vault

### Requirement: Drive inspection reports metadata and preview limits
A Drive account SHALL have a cursor-paged Content list independent of search indexing. Its details SHALL show stored file metadata, import/body coverage, an optional transient preview and an Open in Google Drive action. The view SHALL distinguish no files, import still running, disconnected with retained metadata, missing Drive grant, provider failure and preview unavailable. It SHALL not display a stored full body or offer local file download.

#### Scenario: Search opens Drive detail
- **WHEN** a user opens an imported Drive hit from local or online Search
- **THEN** the matching account and file detail open with truthful metadata and preview status, even if local indexing is still running

#### Scenario: Missing grant with retained metadata
- **WHEN** a Drive account loses its grant but has retained records
- **THEN** Content lists the retained metadata, marks freshness and preview unavailable, and offers a way to restore access

### Requirement: Receiver values are compact and expandable
In live Content details, mail To, Cc and Bcc and message To values SHALL appear as comma-separated lists in their stored order, grouped under their existing role labels. A receiver group SHALL show no more than two visual lines by default. When its values exceed those lines, an accessible expand control SHALL reveal the full list and a collapse control SHALL restore the two-line view. The complete values and role labels SHALL remain available to assistive technology in either state. Sender, calendar participant and other source-specific fields SHALL retain their existing meanings and no missing receiver SHALL be invented.

#### Scenario: Several receivers
- **WHEN** a Gmail, Apple Mail, iMessage or WhatsApp detail has several stored To receivers
- **THEN** one To group shows their values separated by commas, in source order, within two visual lines until expanded

#### Scenario: Distinct mail roles
- **WHEN** a mail detail has To, Cc and Bcc receivers, including an address present in more than one role
- **THEN** each stored role is shown separately, without deduplicating or relabeling a receiver, and only overflowing groups offer expansion

#### Scenario: Long list and narrow reader
- **WHEN** a receiver list exceeds two lines at compact width or high zoom
- **THEN** a keyboard-operable control reveals every stored value, exposes its expanded state, and can collapse the list without losing the current record or scroll position unexpectedly

#### Scenario: Missing or retained data
- **WHEN** a record has no receivers, its source is disconnected with retained data, or retrieval is unavailable
- **THEN** the reader does not invent a receiver or expansion control and continues to show the locally stored detail and its truthful source state

### Requirement: Full-page Content title seals the scroll boundary
On `/content/:id`, the sticky section containing the record title SHALL meet the bottom edge of the top Search bar while the detail scrolls. Body text and other scrolling content SHALL never appear in a visible gap between those sections. The back action and source-specific details SHALL remain accessible. The embedded Inbox reader SHALL retain its own sticky boundary within its pane.

#### Scenario: Long Content detail
- **WHEN** a user scrolls a long full-page Content detail
- **THEN** the title section stays directly below the top Search bar and the body is hidden behind it without a visible gap

#### Scenario: Compact width and zoom
- **WHEN** the same detail is viewed in a compact window or at 200 percent zoom
- **THEN** the title, back action and content remain reachable and the sticky boundary still covers scrolling content

#### Scenario: Embedded Inbox detail
- **WHEN** the same source record opens in the Inbox reader pane
- **THEN** its sticky title remains contained by that pane and does not overlay the application's top Search bar

### Requirement: Slack inspection and honest coverage
Content SHALL list each Slack workspace as its own entry, named after the workspace, with a cursor-paged list of its imported messages read from committed source records, independent of Search indexing. Profile cards SHALL NOT appear in that list. A Slack message's detail SHALL show the conversation (`#channel`, the DM's other person or the group DM's members), the sender through the shared party rendering, the time, the text as Markdown, an "edited" mark when Slack reported an edit, reactions with counts, files with their download state and Retry, Cancel and Reveal actions, and, for a thread reply or parent, the thread's other imported messages in order with a note when the parent or some replies are outside the import window. An "Open in Slack" action SHALL open the message's Slack link in the browser through the existing external-link rule. Coverage SHALL report per workspace: selected conversations, imported messages, the window, conversations still being imported, the last successful check and any pause or lost session, and SHALL never describe a partially imported conversation as complete.

#### Scenario: Thread reply detail
- **WHEN** the user opens a reply whose thread has a parent and four other replies imported
- **THEN** the detail shows the parent and the replies in order, with the opened reply highlighted

#### Scenario: Paused workspace
- **WHEN** a workspace is paused by Slack's rate limit during its first import
- **THEN** Content lists what was imported and says the import is paused until a time, not that it is complete

#### Scenario: Open in Slack
- **WHEN** the user chooses Open in Slack on a message
- **THEN** the browser opens that message's Slack link, and Brief makes no Slack request of its own

### Requirement: Coverage refreshes on change, not by polling
Content and Inbox coverage summaries SHALL be re-read when a source-change, read-state or retention event arrives for a visible account, and otherwise at most once per thirty seconds as a fallback. While an account is importing and its record count or pending bodies moved since the last read, the summaries MAY be re-read every five seconds (and for up to three reads after the last movement), because a run announces only when it ends; an account that reports importing while nothing moves SHALL NOT earn that cadence. While nothing changes, no summary read SHALL run more often than the fallback. Before the first successful load, a failed read SHALL retry after 2, 4 and 8 seconds; afterwards a failed read SHALL keep the last successful summary visible with its freshness and retry on the next event or fallback tick.

#### Scenario: Nothing changes
- **WHEN** Inbox is open for two minutes and no source commits, no read state changes and no retention operation runs
- **THEN** at most four summary reads run in that time, and the coverage shown stays current

#### Scenario: A check commits
- **WHEN** a scheduled check commits a page for a visible account
- **THEN** the summaries are re-read within a second of its change event and the coverage reflects the new count

#### Scenario: A first import commits in lumps
- **WHEN** a Gmail first import is running and its record count moves between reads
- **THEN** the coverage re-reads about every five seconds while it moves, and returns to events and the fallback once it stops

#### Scenario: An account stuck in importing
- **WHEN** a Slack workspace reports importing but nothing of its coverage changes for two minutes
- **THEN** at most four summary reads run in that time

#### Scenario: An event is missed
- **WHEN** a change commits without an event reaching the window
- **THEN** the fallback read within thirty seconds brings the coverage current

### Requirement: Approved readers lead with their content identity

Live readers SHALL lead with the actual subject, channel/conversation, note, event, source-card name or file title, with source/account and meaningful dates subordinate. Slack channels SHALL retain their actual channel label and public/private distinction. Source-specific missing-title and verified identity fallbacks SHALL remain truthful. Embedded readers SHALL avoid repeating the pane title in each message. Full-page readers SHALL retain their sealed sticky boundary and Back action; panes SHALL retain Close and independent scrolling. Source, account, context, dates and coverage SHALL remain available without becoming the dominant heading.

#### Scenario: Channel before source

- **WHEN** a held Slack channel message opens in Inbox, Chat or Ask's live reader
- **THEN** its actual channel name is the prominent heading, Slack and its workspace are secondary, and no previous/next/latest target-navigation row appears

#### Scenario: Long or missing title

- **WHEN** a subject, filename or conversation label is long, absent or contains unbroken text
- **THEN** it wraps within the reader, uses its existing truthful fallback when absent, and does not hide Close or cause horizontal page overflow

#### Scenario: Direct and embedded parity

- **WHEN** a live record is opened directly or through Search, Today, Contact history or Ask
- **THEN** the supported source details share the approved presentation while each host keeps its own navigation and frozen Ask evidence remains unchanged

### Requirement: Mail readers use the approved message composition

Gmail and Apple Mail SHALL show a compact sender row, distinct To/Cc/available Bcc roles, a readable Markdown body, attachment actions and subordinate import details. Recipient overflow SHALL retain the existing two-line disclosure and accessible complete values. Available labels, mailbox, flags, body status and source-opening actions SHALL remain inspectable. Context emails SHALL keep independently expandable compact sender/date/excerpt headers and actual chronological order, including newer held context; the layout SHALL NOT invent timeline events or reorder the selected message ahead of its native chronology.

Each held mail message, including collapsed context headers, SHALL own its exact-record action toolbar. Mark unread SHALL set only that live record locally unread, be idempotent, survive current-reader automatic marking/retries, report pending/failure truthfully and never change provider state. The pane-header read control SHALL be absent. Revealing controls or opening a menu SHALL not load a collapsed body, resolve reply targets, request files or change read state. In standalone live mail details, Reply, Reply all and Forward below an expanded Gmail or Outlook body SHALL invoke email-compose for the exact held message. In the shared Inbox and Ask live reader, no compose buttons SHALL appear below an expanded body; the reader's reply box (inbox-conversations) SHALL offer Reply, Reply all and Forward. The per-message toolbar Reply SHALL be a real action on Gmail and Outlook under email-compose: it targets the reader's reply box in the shared reader and opens the inline Reply composer in a standalone detail. Missing permissions SHALL open the appropriate account-scoped grant flow, and unavailable targets SHALL report their specific limitation without sending or silently creating an unrelated message. Apple Mail Reply, Reply all, Forward and toolbar Reply SHALL remain visible, disabled with their unavailable reason, until Apple Mail composition passes its validation (pending in unify-email-compose).

Per-message mail controls SHALL reveal on hover or keyboard focus, remain visible while their menu is open or an action is pending, and be directly reachable on compact/coarse-pointer layouts. They SHALL retain accessible names/reasons, visible focus, keyboard menu navigation, Escape dismissal and trigger focus restoration. Reveal SHALL not resize a message or obscure sender/time/body. Removed/recycled rows SHALL not transfer an action/menu to another record. These controls SHALL also be available on standalone live mail details.

#### Scenario: Three emails in one thread

- **WHEN** a selected email has one earlier and one later held context email
- **THEN** only the selected body initially opens, the other headers preserve their actual chronological positions, and each message has its own unread action without bulk body/media loading

#### Scenario: Context unread and automatic read race

- **WHEN** the user marks a collapsed or expanded context email unread while the selected email is being automatically marked read
- **THEN** only the chosen context record becomes locally unread, its header stays collapsed unless explicitly expanded, and automatic/retry work cannot overwrite that explicit choice

#### Scenario: Mail fields and body unavailable

- **WHEN** Apple Mail reports remote-only parts or Gmail reports an unavailable body or unknown attachment coverage
- **THEN** the actual explanation, labels/mailbox and supported recovery remain visible, and neither a complete body nor an empty attachment list is fabricated

#### Scenario: Gmail and Apple Mail compose actions
- **WHEN** the user expands a Gmail message and an Apple Mail message in standalone details
- **THEN** the Gmail message's Reply, Reply all, Forward and toolbar Reply open its composer (or the account's permission flow), and the Apple Mail message's remain disabled with their unavailable reason

#### Scenario: No compose buttons below the body in Inbox

- **WHEN** the user expands a Gmail message in a thread open in Inbox
- **THEN** no Reply, Reply all or Forward buttons appear below its body, and the reader's reply box offers them

### Requirement: Attachment filenames are blue actionable controls

Available file actions in live message readers (Slack, WhatsApp, Messages) SHALL use blue outlined filename buttons with a file/paperclip icon and available size, while retaining type, transfer state, error and measured progress. Gmail, Outlook Mail and Apple Mail readers SHALL use the chips that "Mail attachments are one row of chips" defines. A ready PDF SHALL invoke the existing explicit local PDF action; other ready filename buttons SHALL reveal the verified file in Finder, with existing media and Save a copy controls retained separately. A filename without an authorized action SHALL not look enabled: unavailable or pending files SHALL show their actual state and only supported Retry, Download, Cancel or reconnect guidance. Actions SHALL continue to pass stored IDs only. Calendar linked-file buttons SHALL identify their external destination and preserve the no-download explanation. Drive SHALL not gain a local attachment/download control.

#### Scenario: Ready PDF and ordinary file

- **WHEN** a user activates a ready PDF filename or a ready non-PDF document filename
- **THEN** the existing local PDF viewer or verified Finder reveal runs respectively, and no remote content is fetched merely because the button is shown

#### Scenario: Pending or retained attachment

- **WHEN** a file is downloading, unavailable, missing or retained while acquisition is disabled
- **THEN** its filename/state and applicable actions remain truthful, no unsupported enabled open action appears, and a legitimately verified retained file still opens through existing authorization

### Requirement: Reader placeholders have explicit bounded meaning

Only Apple Mail Reply/Reply all/Forward, toolbar Reply and reply box while Apple Mail composition is unavailable, and source-specific mail management actions SHALL appear as placeholders. Gmail and Outlook Reply, Reply all, Forward and toolbar Reply SHALL use the real, capability-aware actions in email-compose. The per-message star on mail and chat messages SHALL be the functional exact-message star under message-stars, not a placeholder; it SHALL show its effective state and sync status and SHALL NOT alter conversation favorites or Brief conversation stars.

Gmail message ellipsis menus SHALL group Archive, Report spam, Delete, Snooze, Move to and Labels under visible "Future mail actions · Placeholders" copy. Apple Mail SHALL instead group Archive, Mark as junk, Delete, Move to mailbox and Flag. Apple Mail's Flag placeholder SHALL remain a disabled management placeholder: Brief does not write Apple Mail flags, and a Brief star on an Apple Mail message is Only in Brief. These items and the Apple Mail compose placeholders SHALL be disabled with accessible reasons, invoke no IPC/provider/local draft operation and show no success claim. Gmail's ellipsis menu items stay placeholders; Gmail and Outlook compose actions, including the toolbar Reply and the reply box, are not. Existing real menu actions SHALL remain operable. Unimplemented mail management actions SHALL NOT appear in the pane heading. Non-message sources SHALL gain no star, reply or read-state placeholders.

#### Scenario: Mail menu and compose placeholders

- **WHEN** a user opens a Gmail or Apple Mail message's ellipsis menu or reaches the bottom compose controls
- **THEN** the applicable enumerated placeholders are clearly labeled and disabled, existing real actions (including Gmail and Outlook Reply, Reply all, Forward and toolbar Reply, and the message Star) still work, and no archive/delete/label/flag mutation is issued from a placeholder

#### Scenario: Message star across hosts

- **WHEN** mail or Slack/iMessage/WhatsApp messages appear in a live reader, Chat catch-up or a Contact chat run
- **THEN** each message has its own functional star with its effective state and sync status, operable without relying on mouse hover, and starring one changes no favorite and no other message

#### Scenario: Real local deletion beside provider placeholders

- **WHEN** an imported record can be deleted from Brief
- **THEN** its distinct enabled Delete from Brief action opens the local deletion confirmation, while existing provider Delete placeholders remain disabled and never imply a provider mutation

### Requirement: Note readers prioritize documents and preserve source limits

Apple Notes SHALL put title, folder, creation/modification facts and stored participants when available ahead of the document body, with safe import details subordinate. It SHALL render stored lists and tables through the existing Markdown behavior and retain pin, context and rich-content/body limitation notices. It SHALL NOT invent participants, attachments, editing, or native-open functionality absent from the stored detail.

Obsidian SHALL use the approved document layout with vault/folder, note date and provenance, tags, an expandable properties section, Markdown body and grouped link sections. Resolved links SHALL navigate held notes inside Brief; unresolved/ambiguous/excluded links SHALL remain distinguishable. Open in Obsidian SHALL retain existing main-owned native opening and unavailable reasons. Removed notes, invalid properties and invalid-YAML notices SHALL remain truthful. Import details SHALL be collapsed by default; source-state warnings SHALL not be hidden there.

#### Scenario: Partial Apple note

- **WHEN** an imported Apple note has a partially decoded table and no supported attachments or participants
- **THEN** available content renders with its limitation notice and no invented participant/media/native-open action appears

#### Scenario: Obsidian links and unavailable vault

- **WHEN** a note contains resolved and unresolved links while its vault becomes unavailable
- **THEN** legitimate held-note navigation remains available, unresolved links remain explicit, and native opening reports its actual unavailable reason without fetching or copying the vault

### Requirement: Calendar readers share hierarchy without inventing capabilities

Apple and Google Calendar readers SHALL emphasize the event title and stored date/time range, named time zone or floating/all-day state, followed by location, available meeting/source links, organizer/attendees with actual response facts, description and subordinate import details. Canceled/removed/subscribed and recurrence facts SHALL remain visible as applicable. All-day dates SHALL not shift with the viewer's zone. Missing participant responses SHALL not become accepted responses. Google-only conference and external attachment rows SHALL appear only with supported held data; Apple Calendar SHALL gain no file acquisition or fabricated conference action. Links SHALL retain existing explicit external-opening policy; no RSVP or event editing SHALL be added.

#### Scenario: All-day and declined invitation

- **WHEN** an all-day event spans dates in another zone or a timed meeting has a declined attendee
- **THEN** the date range stays unshifted, the actual attendee response remains visible, and no RSVP action is offered

#### Scenario: Apple event without linked files

- **WHEN** an Apple event has a title, time and notes but no supported conference/file facts
- **THEN** its event layout omits those rows rather than copying the Google example's controls

### Requirement: Imported contact cards use the approved source-card layout

Apple and Google source cards SHALL use the same title-first hierarchy with source/account where available, a truthful photo/initials fallback, available organization/title and grouped labeled fields. Each source's additional identifiers, names, addresses, dates, notes, URLs, custom fields and provenance SHALL remain inspectable when held. Missing fields SHALL be omitted. Safe technical identifiers SHALL sit in subordinate import details. "View Contact in Brief" SHALL appear only when an existing verified association is available, retaining the current lookup/polling and route lifecycle. Source cards SHALL remain separate from consolidated Contacts and their conversation histories, with no edit/call/send controls invented.

#### Scenario: Unassociated card with extra fields

- **WHEN** a Google card has custom fields and two labeled email addresses but no consolidated Contact association
- **THEN** all actual fields remain available and no guessed Contact destination or fabricated relationship history appears

#### Scenario: Account switch during association lookup

- **WHEN** the selected card/account changes before a pending card or association read returns
- **THEN** the late response cannot replace the current card or expose another account's Contact destination

### Requirement: Drive reader separates metadata from temporary preview

Google Drive SHALL show filename and source/account first, then actual file type, description and compact owner/folder/modified/size metadata, with truthful missing-value copy. A clearly titled Preview region SHALL show the existing temporary image/cell preview or its loading/unavailable/error state, and explain on-demand fetching. "Open in Google Drive" SHALL retain its existing action. The reader SHALL state that Brief stores metadata and the document stays in Drive, SHALL NOT imply a stored full body or downloaded file, and SHALL release temporary preview access on selection change/unmount through the existing lifecycle.

#### Scenario: Preview missing grant

- **WHEN** retained metadata is readable but the Drive grant or network is unavailable
- **THEN** metadata remains readable, the preview reports its actual limitation, and no successful empty document or local file is invented

#### Scenario: Rapid file switch

- **WHEN** the user changes files while a preview is pending
- **THEN** the old preview cannot appear under the new filename and its temporary access is released

### Requirement: Reader redesign preserves truthful unavailable states

Every redesigned reader SHALL preserve distinct loading, partial body/import, permission-denied, retained-disconnected, indexing/unavailable retrieval, missing record, Deleted at source with retained content, Deleted from Brief, deletion-pending and local failure states. Existing supported recovery SHALL remain reachable. Styling, grouping, star placeholders and menu reveal SHALL not reconnect, acquire provider history/directories, mutate source records except through the separately confirmed Delete from Brief action, invoke a model or rewrite frozen Ask evidence. Personal, work and ambiguous records SHALL use the same presentation rules while retaining stored context.

#### Scenario: Permission denied while indexing

- **WHEN** acquisition permission is denied and Search is indexing but held details remain locally authorized
- **THEN** the redesigned reader shows the retained content and actual warnings independently, with no reconnect or model call

#### Scenario: Removed record during action

- **WHEN** a record/account enters deletion while a detail, unread mutation or file action is pending
- **THEN** stale results cannot restore it, transfer an action to another message or claim success

### Requirement: Outlook Mail in Content
Content SHALL list each Outlook Mail account as its own entry, named by its sign-in address. Its messages SHALL be listed from committed source records, independently of Search, embeddings and Contact links, paged by the shared cursor paging, newest first.

**Coverage:** coverage SHALL report imported messages, held folders, the import window, the last check and attachment file states separately.

**Hidden accounts and messages:**
- An account pending deletion SHALL be hidden.
- An account disconnected with data kept SHALL stay listed as retained.
- A message no longer in a held folder SHALL NOT be listed.

#### Scenario: Two accounts
- **WHEN** a personal and a work Outlook Mail account have imported mail
- **THEN** Content shows two Outlook Mail entries, each listing only its own messages newest first, 50 per page

#### Scenario: Search unavailable
- **WHEN** the retrieval worker is unavailable
- **THEN** Outlook Mail lists, counts and details still read and page correctly

### Requirement: Outlook Mail detail view
An Outlook Mail message SHALL have its own detail view, never a shared shape padded with empty fields. It SHALL lead with the subject, then follow the same reader hierarchy as Gmail and Apple Mail:
- a compact sender row;
- To, Cc and available Bcc roles as grouped comma-separated lists;
- the readable Markdown body;
- attachment actions;
- subordinate import details: account, folder, received time, conversation, read and flag state in Outlook, and categories.

**Attachments:**
- File attachments and attached emails SHALL use the blue outlined filename buttons with Retry, Cancel, View in Finder and media viewing on the same terms as Gmail.
- A cloud link attachment SHALL show its name and an Open action that opens the link in the browser only when it is an `https` address (and is otherwise inert), and SHALL show no download.

**Open in Outlook** SHALL open the message's Outlook web address, which Microsoft reported, in the browser, and only when that address is an `https` address.

**Star:** the per-message star SHALL be the exact-message star under message-stars. Once synced it is the message's Outlook flag, and the "flag state in Outlook" detail SHALL agree with the effective star after the next check.

**Placeholders and states:**
- Reply, Reply all, Forward and the toolbar Reply SHALL use email-compose, including its account-scoped permission and unsupported-state recovery. In a standalone detail, Reply, Reply all and Forward SHALL stay below the expanded body, and the toolbar Reply SHALL open the message's inline Reply composer. In the shared Inbox and Ask live reader, the reader's reply box (inbox-conversations) SHALL offer Reply, Reply all and Forward, no compose buttons SHALL appear below the body, and the toolbar Reply SHALL make its message the box's target with Reply chosen and focus the box.
- Outlook SHALL have no compose placeholder and no management placeholders.
- Loading, partial body, reconnect needed, retained-disconnected and missing states SHALL stay distinct.

#### Scenario: Message with attachments
- **WHEN** the user opens an Outlook message with a PDF, an attached email and a OneDrive link
- **THEN** the PDF and the attached email show filename buttons with their states, and the OneDrive link shows Open with no download

#### Scenario: Retained after Disconnect
- **WHEN** the user disconnected the account with keep and opens one of its messages
- **THEN** the detail shows the message and its copied attachments, marked as retained from a disconnected account, with no import action, and its star is shown without a sync attempt

#### Scenario: Star an Outlook message
- **WHEN** the user stars an Outlook message on an account with star sync allowed
- **THEN** the star shows Saving then Synced, and after the next check the import details show the message flagged in Outlook

#### Scenario: Outlook reply from a live detail
- **WHEN** the user chooses Reply below the expanded body, or the toolbar Reply, of a held Outlook message in a standalone detail
- **THEN** the same exact-target shared composer or its permission flow opens inline, no management write occurs and frozen Ask copies stay inert

#### Scenario: Outlook toolbar Reply in the shared reader
- **WHEN** the user chooses the toolbar Reply on a held Outlook message in a thread open in Inbox or Ask's live reader
- **THEN** the reader's reply box targets that message with Reply chosen and takes focus, no compose buttons appear below the body, and nothing is sent

### Requirement: Explicit local record deletion is understandable

Content readers, Search destinations and Ask version viewers SHALL expose the exact label Delete from Brief for an authorized retained record. Confirmation SHALL identify its record/source/account, state that all retained versions and Brief-owned files and source evidence will be removed, that the original source is unchanged, and that generated Ask answers including quotations remain with citations marked Deleted from Brief. Cancel SHALL do nothing. A stale preview SHALL require confirmation of refreshed scope. Pending and failed cleanup SHALL remain visible with a supported Retry; completion SHALL not be shown until owned retained content is gone.

#### Scenario: Delete a historical citation

- **WHEN** the user chooses Delete from Brief in an old citation's version viewer and confirms
- **THEN** all versions of that source record are purged, every affected citation shows Deleted from Brief and preserved generated prose is still readable

#### Scenario: Cancel and keyboard use

- **WHEN** a keyboard user opens and cancels the confirmation
- **THEN** no content changes and focus returns to the surviving action trigger or the reader's stable focus target

### Requirement: Open in source opens the item in its account
Where a source offers an Open action, it SHALL open the item it names, in the account that imported it, without an intermediate page asking the user to install or launch another app. The link SHALL be Brief's stored link for the item, opened only on the user's click and only through the allowlisted external-URL rule.

- Open in Gmail SHALL open the message in the Gmail account that imported it, named by its address.
- Open in Google Calendar SHALL open the event in the Google account that imported it, named by its address.
- Open in Slack SHALL open the message's conversation in Slack's web client with the message's thread shown; a reply SHALL show its parent's thread.
- Links stored by earlier builds SHALL be rewritten to these forms when the profile is upgraded. Retained source versions SHALL keep the link as acquired.

#### Scenario: Gmail message from a second account
- **WHEN** the user chooses Open in Gmail on a message imported from a Google account that is not the browser's default
- **THEN** the browser shows that message in that account, not a 404 page or the default account's inbox

#### Scenario: Google Calendar event from a second account
- **WHEN** the user chooses Open in Google Calendar on an event of a Google account that is not the browser's default
- **THEN** the browser shows that event in that account

#### Scenario: Slack thread reply
- **WHEN** the user chooses Open in Slack on a reply in a thread
- **THEN** the browser opens Slack's web client at that conversation with the parent's thread open, and Slack's desktop-app page is not shown

#### Scenario: Upgraded profile
- **WHEN** a profile with links stored by an earlier build is upgraded
- **THEN** its Gmail, Google Calendar and Slack links open as above, and links that already worked are unchanged

### Requirement: Reaction counts and people in source details

Slack, iMessage and WhatsApp message details in Content SHALL use the reaction chips defined in chat-conversations. The details for an open chip SHALL show available reaction times and keep eligible Contact links. Existing deletion rules SHALL determine whether the record shows its reactions.

#### Scenario: An imported reaction has a time and a Contact
- **WHEN** the user activates a reaction chip for an iMessage or WhatsApp record with a stored reaction time and resolved Contact
- **THEN** the details show the stored time and a link to the Contact

#### Scenario: A retained WhatsApp record has reactions
- **WHEN** Content shows a WhatsApp record retained after deletion at source
- **THEN** the reaction chips show counts and attribution from the retained record

### Requirement: A Knowledge attachment selection acquires only the selected file

An explicit attachment selection in Knowledge SHALL request acquisition of that file if Brief needs a local copy and the source permits it. The file pane SHALL show source progress and readiness. It SHALL reuse an existing transfer or verified local copy. The source message SHALL retain the standard Inbox attachment row.

#### Scenario: Click a file with no local copy

- **WHEN** the user selects one of 2 files on the same message and both require acquisition
- **THEN** Knowledge opens the selected file pane and requests only that file
- **AND** the pane shows progress and supported Cancel
- **AND** when the copy is verified, an eligible PDF opens in the embedded viewer and the pane offers applicable file actions

#### Scenario: Reopen during or after transfer

- **WHEN** the user selects a file while its transfer is pending or after its local copy is verified
- **THEN** Brief reuses the pending transfer or verified copy without requesting a duplicate

#### Scenario: Restore or read surrounding context

- **WHEN** Brief restores a Knowledge preview, opens its source message, expands a neighboring message, refreshes the reader, or moves focus in the list without activation
- **THEN** the Knowledge host starts no attachment acquisition
- **AND** the other reader hosts retain their existing on-open acquisition behavior

#### Scenario: The file cannot be acquired

- **WHEN** the file is a provider link, past the source's limit, missing at the source, or needs a disconnected account
- **THEN** the file pane shows the existing source reason and available recovery
- **AND** the exact message stays readable when held and authorized, and Brief starts no ineligible transfer

#### Scenario: Scope changes during acquisition

- **WHEN** the account enters deletion or leaves the current mode while the selected file is being acquired
- **THEN** Knowledge drops the row and grants
- **AND** a late answer cannot publish file access under the prior scope

### Requirement: Mail attachments are one row of chips

A Gmail, Outlook Mail or Apple Mail reader SHALL show the message's attachments as one row of chips below the body. The row SHALL wrap to more lines when the chips do not fit. Each chip SHALL be 28 CSS pixels tall. The row SHALL have no visible heading; its accessible name SHALL be "Attachments".

A ready chip SHALL show a paperclip icon, the filename in Ink, the size in Muted and a menu button. Activating the filename SHALL keep the existing behavior: the local PDF viewer for a PDF, the media viewer for media, otherwise Reveal. The menu SHALL hold Reveal (with its platform label) and Save a copy as text items. A long filename SHALL be cut with an ellipsis, and the full name SHALL stay available as a tooltip and to assistive technology.

A chip that is not ready SHALL have a dashed border, a Muted filename that is not a button, and a state icon. Its tooltip and accessible description SHALL give the state and the existing explanation, for example "Not downloaded. Download this attachment in Mail, then Retry."

- A failed, missing, cancelled or not-downloaded file SHALL show a Retry icon button named "Retry download", or "Reconnect to retry" and disabled while the account is not enabled.
- A pending or downloading file SHALL show a Cancel icon button named "Cancel download" and SHALL announce "Downloading…" as a status.

The chips SHALL NOT show the MIME type or a byte count. The size SHALL use the same short form as the filename button (for example "420 KB"). A file with no recorded size SHALL show no size. Every action SHALL pass the stored attachment ID only. A chip SHALL NOT start a transfer because it mounts or takes focus. An Outlook cloud link SHALL stay a link with no file action. Slack, WhatsApp and Messages readers SHALL keep their attachment rows.

#### Scenario: Two ready files and two not downloaded
- **WHEN** an Apple Mail message with 2 downloaded files and 2 files not downloaded opens
- **THEN** 4 chips show in one row, the 2 ready chips have a menu with Reveal and Save a copy, and the 2 dashed chips have a Retry button and the tooltip "Not downloaded. Download this attachment in Mail, then Retry."

#### Scenario: Menu action addresses one file
- **WHEN** the user opens a ready chip's menu and chooses Save a copy
- **THEN** Brief saves a copy of that attachment by its stored ID, once

#### Scenario: Account not enabled
- **WHEN** a failed file shows while its account is disconnected
- **THEN** its button is named "Reconnect to retry", is disabled and dispatches nothing

#### Scenario: Download in progress
- **WHEN** a file is downloading
- **THEN** its chip shows a progress icon and a Cancel download button, and "Downloading…" is announced once

#### Scenario: Many files or a narrow reader
- **WHEN** a message has 12 attachments, or the reader is at compact width
- **THEN** the chips wrap to more lines with no horizontal page overflow, and each chip stays reachable with the keyboard

#### Scenario: Attachment focus from Knowledge
- **WHEN** Knowledge opens a mail message at one of its attachments
- **THEN** that attachment's chip takes focus and is scrolled into view

### Requirement: View imported data opens an exact account scope

View imported data SHALL open Content with the selected account active from the first visible frame. A multi-source account SHALL start on All sources for that account and offer its member sources. A single-source account SHALL start on that source. A card-only account SHALL open its applicable card view with its stored identity selected. Cards SHALL retain their own type, reader and counts. Source tabs, card tabs, account choices, records, details, counts, coverage and pagination SHALL respect the active account and app mode. Explicit account selection SHALL replace the scope and reset paging. All sources SHALL have stable, bounded paging without duplicate or missing rows across equal sort keys in unchanged data.

The scope SHALL survive reload and Back/Forward, including return from a record to the selected page and row, and return to the originating Settings account and scroll position. A direct visit without prior history SHALL offer a return to the corresponding Settings source. General Content and legacy source/account and record addresses SHALL retain their behavior. Viewing imported data SHALL cause no connection, provider write, automatic mode change or reimport.

#### Scenario: Similar account names and several apps

- **WHEN** a user opens one of two Google accounts with overlapping names, filters to Gmail, opens an item, and returns
- **THEN** the initial aggregate, Gmail rows, counts and restored page contain only the selected account's eligible data, and Back to Settings restores that account

#### Scenario: Account no longer available

- **WHEN** the account is empty, retained, pending deletion, removed, outside the current mode, or disappears while the read is running
- **THEN** Content shows the applicable state, suppresses ineligible rows and stale results, and never substitutes a different account or a global list

#### Scenario: Cards and legacy entry

- **WHEN** a user follows a device Contacts account into Content
- **THEN** eligible cards are scoped to that identity and a tab change cannot reveal a different account's cards
- **AND** opening Browse imported content separately still opens the normal Content entry without an account scope

### Requirement: Record deletion in the record menu

Eligible record details across all sources, including non-message records, SHALL offer Delete from Brief once, after a divider at the end of More. Brief SHALL preserve the existing scope preview and confirmation.

#### Scenario: Cancel deletion
- **WHEN** the user selects Delete from Brief from a message in a thread and cancels
- **THEN** Brief keeps all records and returns focus to More

#### Scenario: Ineligible record
- **WHEN** deletion is unavailable for this record
- **THEN** the menu grants no new deletion action

### Requirement: One vertical scroll owner for Inbox email

For every mail source, the Inbox reader SHALL show each HTML, plain-text or fallback email at its full content height. Only the outer detail pane SHALL scroll vertically within the reader.

#### Scenario: Original email changes height
- **WHEN** images load or the pane width changes
- **THEN** the user can reach the last line and following messages without an inner vertical scrollbar
- **AND** scrolling over the body leaves the Inbox list in place

#### Scenario: Original view unavailable
- **WHEN** the original view fails
- **THEN** the existing safe fallback remains readable in the same scroll area

### Requirement: Source import diagnostics

Each source SHALL expose known import issues by account in Content. Each identifiable failed or partial record SHALL have an Import details disclosure wherever Brief shows the affected record. The account list and disclosure SHALL distinguish the saved part, missing part, known reason or unknown status, last attempt when recorded, and a useful source-specific check.

#### Scenario: No evidence of failure
- **WHEN** a record is empty by design, intentionally excluded or pending
- **THEN** Brief distinguishes that state from a failure
- **AND** unknown totals remain unknown

#### Scenario: Partial message
- **WHEN** the message exists but its body or attachment failed
- **THEN** the detail states what was saved and which part failed
- **AND** the account view shows the same issue without counting it as a lost conversation

#### Scenario: No individual record
- **WHEN** a source reports a gap without individual identities
- **THEN** Brief reports only the supported account, conversation or thread facts
- **AND** Brief creates no synthetic message, author, timestamp or cause

#### Scenario: Copy technical details
- **WHEN** the user selects Copy details
- **THEN** Brief copies only safe status fields and an optional local reference
- **AND** the copy excludes content, identities, provider identifiers, secrets, paths and raw errors
- **AND** inspecting or copying details starts no retry, write or outbound request
