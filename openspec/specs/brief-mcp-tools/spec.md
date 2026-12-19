# Brief MCP Tools Specification

## Purpose
Expose Brief's own data to language models through a fixed catalogue of read-only MCP tools, so that a model can search, list and read the user's live source records and Contacts without direct database access.

## Requirements

### Requirement: Inbox presentation does not narrow Ask records
Ask's search, list and whole-record tools SHALL continue to use eligible imported Content independently of Brief's Inbox presentation unless a model explicitly asks for the `inbox` or `unread` filter. Without those filters, sent mail, source-filed mail and outgoing chats SHALL remain available under their existing eligibility rules. An Apple Mail record's source metadata SHALL report the last committed mailbox after retained-record move reconciliation; it SHALL not claim to be a live Mail store lookup.

#### Scenario: Sent and automatically filed mail
- **WHEN** an imported message lacks the source Inbox membership but remains eligible Content, and the model does not ask for `inbox` or `unread`
- **THEN** Ask can still list and read that message by its record ID

#### Scenario: Committed Apple Mail move
- **WHEN** a retained Apple Mail message moves from Inbox to Archive and Brief commits the new mailbox
- **THEN** Ask's whole-record metadata for the same ID reports Archive while the record body remains readable

#### Scenario: Explicit Inbox filter
- **WHEN** a model asks `list_records` for `inbox: true`
- **THEN** only Inbox members are listed, and the same call without the filter lists every eligible record

### Requirement: Fixed read-only tool catalogue
Brief SHALL provide an MCP server named `brief` with exactly these tools: `brief_context`, `search`, `get_record`, `list_records`, `list_threads`, `count_records`, `find_people`, `get_contact` and `calendar_range`. Every tool SHALL declare a JSON input schema and the MCP annotations `readOnlyHint: true` and `destructiveHint: false`. No tool SHALL write to Brief's database, preferences, files or any source, and no tool SHALL accept SQL, file paths or URLs to fetch. Arguments that fail their schema SHALL be refused with an error result naming the invalid argument, and nothing SHALL be read.

#### Scenario: Listing tools
- **WHEN** an MCP client lists the `brief` server's tools
- **THEN** it receives exactly the nine tools, each with an input schema and marked read-only

#### Scenario: Invalid arguments
- **WHEN** a model calls `search` with `k: 500`
- **THEN** the call returns an error result naming `k` and its allowed range, and no search runs

#### Scenario: No SQL surface
- **WHEN** a model passes SQL text as the `query` of `search`, or as a `list_threads` name
- **THEN** it is treated as words only and cannot read or change anything outside the results

### Requirement: Only live, eligible, sanitized records

Every record tool SHALL apply the same current-or-retained retrieval eligibility as Search. Records retained after verified source deletion SHALL remain available to search, Contact-expanded reads, listings and known-ID reads under source-record-lifecycle, carrying sourceStatus, version identity and deletion reason/time provenance. Unknown/missing deletion times SHALL be honest. Individually purged, access-lost and pending-deletion account records SHALL not be returned. Excluded Obsidian notes and unheld Outlook records without verified permanent-deletion proof remain excluded; a note proven missing from the vault remains historical evidence. Current Inbox/unread/calendar filters SHALL preserve active-source semantics rather than include historical records. Record text SHALL be the sanitized text Brief renders for retrieval: title, body or preview, participants and metadata, with tracking link targets already trimmed by the read boundary. Raw HTML, attachment bytes, credentials, tokens and file-system paths SHALL never appear in a tool result. A tool result SHALL NOT carry a recipient identifier that exists only inside a link wrapper. Each record in a result SHALL carry a stable record ID, its source, account label, title, timestamp, body status and privacy context (personal, work or ambiguous). Personal, work and ambiguous records SHALL be returned alike; tools do not filter by context.

Trimming SHALL NOT shorten a record: `get_record` still returns the whole text, and no tool measures, caps or drops a result because of its size. The bound on how much of a Drive file a read stores is an acquisition bound, reported as partial body status, not a shortening of a stored record.

#### Scenario: Account being deleted

- **WHEN** the user has chosen to delete an account's data and deletion is still running
- **THEN** no tool returns any record from that account, including by `get_record` with a known ID

#### Scenario: Mail with HTML

- **WHEN** a model reads an HTML email with `get_record`
- **THEN** it receives the sanitized Markdown text and metadata, never the raw HTML

#### Scenario: Mixed contexts

- **WHEN** a search matches personal, work and ambiguous records
- **THEN** all of them are returned with their context labelled

#### Scenario: A wrapped link does not leak the recipient

- **WHEN** a model reads a work email whose links were rewritten by a mail-security interstitial that stamps the recipient's address and tenant identifiers into every link
- **THEN** the result carries each link's real destination, and neither the recipient's address nor the tenant identifiers appear anywhere in it

#### Scenario: The whole record still comes back

- **WHEN** a model reads a long record with `get_record`
- **THEN** every word of its text is present, with only tracking link targets replaced by their link text and host

#### Scenario: Provider-deleted WhatsApp record

- **WHEN** a model searches or lists records, or reads a previously known ID, after either WhatsApp tombstone commits
- **THEN** record results and direct reads return its last acquired content with Deleted at source and version provenance, while undeleted siblings stay unchanged

#### Scenario: Removed Obsidian note

- **WHEN** a model searches, lists or reads by known ID a note that was deleted from its vault
- **THEN** the last acquired note is returned with Deleted at source and its missing-from-vault provenance, unless explicitly purged from Brief

#### Scenario: Moved Obsidian note

- **WHEN** a model reads by known ID a note that was moved or renamed in its vault
- **THEN** the same ID returns the note with its new title and folder

#### Scenario: Record purged from Brief

- **WHEN** any record tool reads or counts a locally purged record, including a known ID
- **THEN** it returns no source content or count contribution, and saved Ask references can expose only Deleted from Brief

#### Scenario: Access lost record

- **WHEN** a Drive file's access was confirmed lost
- **THEN** no tool returns it, including `get_record` with its known ID and `list_records` over Drive

### Requirement: Context tool

`brief_context` SHALL take no arguments and return:

- the current local date and time, and the Mac's IANA time zone;
- each connected source account with its source, label, eligible latest-version indexed record count, a Deleted at source subtotal and newest eligible indexed source-record time;
- whether indexing is still in progress;
- whether semantic search is ready, disabled or unavailable;
- the user's groups in rank order, each with its name, level and member count, plus the Everyone else and Services levels;
- a short description of the other tools.

It SHALL NOT return record text or group members' names. Ask SHALL give the model the same data with each question (see ask-backends, "Context snapshot with each question"), so the tool's description SHALL present it as a refresh of that snapshot rather than a required first call. Other MCP clients SHALL still be able to call it first.

#### Scenario: First call

- **WHEN** a model calls `brief_context` in a profile with Gmail and iMessage connected
- **THEN** it receives today's date and time zone, both accounts with counts and newest times, and the indexing and semantic states

#### Scenario: Nothing connected

- **WHEN** no source account is connected
- **THEN** `brief_context` returns an empty account list and says there is nothing to search only if no retained searchable accounts exist; disconnected kept accounts remain discoverable with their retained status

#### Scenario: Deleted message was newest

- **WHEN** a WhatsApp tombstone commits for the newest indexed message while old derived rows still exist
- **THEN** context counts continue to include its retained last acquired version when index-current, identify it in the Deleted at source subtotal, and use original source time rather than deletion observation time

#### Scenario: Refresh during an answer

- **WHEN** a model already has the question's snapshot and calls `brief_context` after indexing finished
- **THEN** it receives the current state, including that indexing is no longer in progress

#### Scenario: Groups in the snapshot

- **WHEN** the user has Close family and Work VIPs
- **THEN** `brief_context` lists both in rank order with level and member count, and names no member

#### Scenario: No groups

- **WHEN** the user has no group
- **THEN** `brief_context` returns an empty group list with the Everyone else and Services levels

### Requirement: Search tool
`search` SHALL take `query` (required, at most 512 code points), `k` (1–50, default 8), optional `sources` (a list of source kinds) and `from`/`to` bounds, and optional `people` (default true). It SHALL run Brief's search engine in hybrid mode over the query text, with the same query grammar as Search: words in double quotes form a phrase every returned record must contain, together and in order, whether the record matched by keyword, meaning or through a person; unquoted words match broadly. Unless `people` is false, it SHALL also resolve the query to Contacts by the same rules as the Search Contacts group and return them as `people`, each once, with ID, name, kind and the address or number that matched when it was not the name; when the query names between one and three eligible Contacts (a person, or anyone whose full address or number was typed), their newest records SHALL be fused with the engine's order by Reciprocal Rank Fusion with the engine's constant, and each record that came through a Contact SHALL name it. With `people: false` the result SHALL hold the engine's records only: no `people`, no record fused through a Contact, and contact-card hits returned as records. A contact-card hit SHALL otherwise be returned as its Contact in `people` rather than as a record, unless `sources` asks for a contact-card source. The tool SHALL return up to `k` records in the fused order. Each record SHALL include a snippet of about 300 characters, how it matched (keyword, meaning, both, or through a person) and its thread ID when it belongs to a thread. With `sources` or bounds, it SHALL return only records that satisfy them. The result SHALL state the quoted phrases it required, when semantic search was not used and why, and when indexing is in progress, so an empty or short page is not presented as a complete no-match.

#### Scenario: Plain search
- **WHEN** a model calls `search` with `query: "Lisbon offsite"`
- **THEN** it receives up to 8 records with snippets and match kinds

#### Scenario: Quoted phrase
- **WHEN** a model calls `search` with `query: "\"budget review\""` and records contain the phrase, the words apart, or only a related meaning
- **THEN** only records containing `budget review` are returned and the result states the phrase it required

#### Scenario: Narrowed search
- **WHEN** a model calls `search` with `sources: ["gmail","apple-mail"]` and a `from` of last Monday
- **THEN** every returned record is an email dated on or after last Monday

#### Scenario: A person by address
- **WHEN** a model calls `search` with `query: "ana@work.com"` and Ana's iMessages never contain her name or address
- **THEN** `people` holds Ana once with the email that matched, and her iMessages are among the records, each naming Ana

#### Scenario: Topic search without people
- **WHEN** a Contact is named Chase and a model calls `search` with `query: "chase"`, `people: false` and a `from` two weeks ago
- **THEN** the records are the engine's keyword and meaning matches in that window, no record is fused through the Contact, and the result has no `people`

#### Scenario: Cards on request
- **WHEN** a model calls `search` for a name without `sources`, and again with `sources: ["apple-contacts"]`
- **THEN** the first result lists the card's Contact in `people` and no card record; the second returns the card records

#### Scenario: Semantic model off
- **WHEN** no embedding model is enabled
- **THEN** results are keyword matches and the result states that meaning search was not used

#### Scenario: Still indexing
- **WHEN** records are still being indexed
- **THEN** the result is flagged as possibly incomplete

### Requirement: Whole record tool

`get_record` SHALL take `ids`, a list of 1 to 20 record IDs, and an optional `read_files` flag (default false), and return, in the order given and once per distinct ID, each record's whole sanitized text and typed metadata, including participants with roles, thread, dates, calendar fields and body status. A body that is partial, encrypted, failed, not downloaded or empty at the source SHALL be returned with that status and whatever text exists, never a preview presented as a whole body. With `read_files`, each current Google Drive record among the IDs SHALL first be read from Google under the Drive file-read rules, and its result SHALL report what was read (complete, partial, unsupported, too large, changed or failed) and that the text was read from Google Drive; other IDs SHALL be unaffected. An unknown, deleted-from-Brief, access-lost or otherwise ineligible ID SHALL be reported as not found in its place while the other IDs are still returned; the call SHALL be an error result only when no ID is found. The limit SHALL count IDs; no record or result SHALL be shortened because of its size.

#### Scenario: Whole body

- **WHEN** a model calls `get_record` with the ID of a 40 KB email
- **THEN** it receives the entire sanitized body, not a shortened one

#### Scenario: Body not downloaded

- **WHEN** the record's body was never downloaded
- **THEN** the result carries the `not-downloaded` status and the available preview labelled as such

#### Scenario: Removed record

- **WHEN** a model calls `get_record` with only the ID of a record deleted from Brief since it was found
- **THEN** it receives a not-found error result

#### Scenario: Several records in one call

- **WHEN** a model calls `get_record` with five IDs from one `search` result
- **THEN** it receives the five records whole, in that order, in one result

#### Scenario: One removed record in a batch

- **WHEN** one of three IDs was deleted from Brief since it was found
- **THEN** the result returns the other two whole and marks the third not found

#### Scenario: Too many IDs

- **WHEN** a model passes 21 IDs
- **THEN** the call returns an error result naming `ids` and its limit of 20, and nothing is read

#### Scenario: Known ID after provider deletion

- **WHEN** a model requests a retained record proven deleted at source
- **THEN** its last acquired sanitized whole text and actual body coverage are returned with source/version identity and Deleted at source provenance

#### Scenario: Reading a Drive file on request

- **WHEN** a model calls `get_record` with a Google Doc's ID and `read_files: true`
- **THEN** the result carries the Doc's current text with its body status, says it was read from Google Drive, and binds the citation to the version stored by that read

#### Scenario: Without the flag

- **WHEN** a model calls `get_record` with a Drive record's ID and no `read_files`
- **THEN** nothing is fetched and the result carries the stored text, if an earlier read is still current, or the not-imported status

#### Scenario: Access lost by ID

- **WHEN** a model calls `get_record` with the ID of a Drive file that is Access lost
- **THEN** that ID is reported not found and nothing is fetched

### Requirement: Listing tool
`list_records` SHALL return records newest first, optionally filtered by source kinds, `from`/`to` bounds, a thread ID, a Slack reply chain ID, the attention filters (`inbox`, `unread`, `mentionsMe`), and a participant given as a Contact ID with an optional role (sender, recipient, any, organizer or attendee). A participant SHALL match a record when a non-self party of that record in that role has an identity the Contact holds, whether or not a card backs it. That is the same association the Contact's history uses. A Contact ID that was merged away SHALL resolve to the surviving Contact before filtering, and an unknown ID SHALL return an error result naming the argument and saying to omit it to list every record. A thread ID SHALL limit the listing to that thread's records; an unknown thread ID SHALL return an error result naming `threadId` and `list_threads`. It SHALL page with an opaque cursor, at most 50 records per page, and return the next cursor when more exist. Each record SHALL carry the same fields as a search hit, with a snippet from the start of its text; with `whole: true` each record SHALL instead carry its whole sanitized text, as `get_record` returns it. Records without a timestamp SHALL be excluded when a bound is given.

#### Scenario: Emails from a person last week
- **WHEN** a model calls `list_records` with `sources: ["gmail","apple-mail"]`, the Contact ID for Ana, `role: "sender"` and last week's bounds
- **THEN** it receives Ana's emails from last week, newest first

#### Scenario: A group chat this week
- **WHEN** a model calls `list_records` with the thread ID of a WhatsApp group chat, this week's bounds and `whole: true`
- **THEN** it receives that chat's messages from this week, newest first, each with its whole text

#### Scenario: Person with no card
- **WHEN** a model calls `list_records` with the Contact ID of a sender who has no card
- **THEN** it receives that sender's records, the same records the Contact's history shows

#### Scenario: Address merged into a carded Contact
- **WHEN** the user merged a card-less address into Ana's carded Contact
- **THEN** `list_records` for Ana returns records from both her card's addresses and the merged address

#### Scenario: Contact merged away mid-conversation
- **WHEN** a model got a Contact ID from `find_people`, the user then merged that Contact into another, and the model calls `list_records` with the old ID
- **THEN** it receives the surviving Contact's records

#### Scenario: Unread from a person
- **WHEN** a model calls `list_records` with Ana's Contact ID, `role: "sender"` and `unread: true`
- **THEN** it receives Ana's unread Inbox items across her sources, newest first

#### Scenario: Paging
- **WHEN** more records match than fit in one page
- **THEN** the result includes a cursor, and calling again with it returns the next page without repeats

#### Scenario: Malformed cursor
- **WHEN** a model passes a cursor Brief did not issue
- **THEN** the call returns an error result and reads nothing

### Requirement: People tools
`find_people` SHALL take a name, email address or phone number and return matching Contacts, whether or not a card backs them, each once. Each result SHALL carry:
- ID, name and kind (person or service);
- the relationship the user set, when there is one;
- the names of its groups;
- the sources its identities come from, its identity count and which identity matched.

It SHALL return up to 20. It SHALL match by the same rules as the Search Contacts group:
- every word of the text begins a folded word of a name observed for the Contact or given it by the user, or begins one of its email addresses or handles, or is a run of at least 4 digits found in one of its phone numbers;
- a full email address or phone number, in the forms Brief stores and read with the Mac's region, matches every Contact that holds it (one, or each holder of a shared identity). One that no Contact holds is matched as an address prefix or by its digits.

`find_people` SHALL also accept, instead of or beside the text, a `group` name or a `relationship` word. It then returns the Contacts in that group or with that relationship, alphabetically, up to 20, saying when more exist. A name SHALL match a Contact's name whatever its origin, including a Contact titled by its own address or phone.

`get_contact` SHALL take a Contact ID and return:
- the Contact's name, kind, emails, phones and handles;
- card fields when a card backs it;
- its last interaction time;
- its relationship;
- its groups, each with level and rank;
- its effective level;
- whether the user created it;
- every shared identity it holds, with label and other holders.

It SHALL succeed for a Contact with no card and for a Contact with no identity. Several matches SHALL all be returned; the tools do not pick one.

#### Scenario: Two Anas
- **WHEN** a model calls `find_people` with "Ana" and two Contacts match
- **THEN** both are returned, and the model can ask the user which one or search both

#### Scenario: Phone lookup
- **WHEN** a model calls `find_people` with "(508) 555-1234"
- **THEN** the Contact holding +15085551234 is returned

#### Scenario: Partial name
- **WHEN** a model calls `find_people` with "Ana Cos"
- **THEN** Ana Costa is returned once, even though "Cos" is only the beginning of her surname

#### Scenario: Person with no card
- **WHEN** a model calls `find_people` with the name or address of someone who only appears as a sender
- **THEN** that Contact is returned, and `get_contact` on its ID returns its addresses, its kind and its last interaction time

#### Scenario: Consolidated Contact
- **WHEN** a model calls `get_contact` for a Contact that holds two addresses and a card
- **THEN** one result carries all of its emails, phones and card fields

#### Scenario: Contacts not connected
- **WHEN** no Contacts source is connected
- **THEN** `find_people` still returns Contacts built from imported participants, and says no Contacts source is connected

#### Scenario: Shared landline lookup
- **WHEN** a model calls `find_people` with "+1 415 555 0100", shared by Helena and João Morgan
- **THEN** both are returned, each with the matched identity marked shared

#### Scenario: Members of a group
- **WHEN** a model calls `find_people` with `group: "Close family"`
- **THEN** it receives the four members with their relationships

#### Scenario: Relationship and groups in get_contact
- **WHEN** a model calls `get_contact` for Ana Morgan
- **THEN** the result says relationship "Partner", groups Close family (Forward, rank 1), effective level Forward, and lists person-2@example.invalid as shared with Pedro Morgan

### Requirement: Calendar range tool

`calendar_range` SHALL take `from`/`to` bounds (at most 366 days apart) and return calendar occurrences from both calendar sources that overlap the range, ordered by start. Each occurrence SHALL include title, start, end, all-day flag, location, organizer, attendees, calendar and account, and whether it was cancelled or removed.

When serving an Ask question, the tool SHALL apply the active question's calendar selection. A request for the full scheduled inventory SHALL return every scheduled match in the requested scope. Direct clients without an Ask question SHALL retain the existing range and status behavior.

#### Scenario: A day's meetings
- **WHEN** a model calls `calendar_range` for Thursday
- **THEN** it receives Thursday's occurrences from Apple and Google Calendar in start order

#### Scenario: Range too long
- **WHEN** a model asks for two years
- **THEN** the call returns an error result naming the 366-day limit

### Requirement: Dates are resolved in the Mac's time zone
`from` and `to` SHALL accept ISO 8601 dates or date-times. A date without a time SHALL mean local midnight in the Mac's IANA time zone. `from` SHALL be inclusive and `to` exclusive. Brief SHALL compute instants in code, correctly across daylight-saving changes. `from` not before `to` SHALL be refused with an error result. A record that is an all-day calendar occurrence SHALL carry its date as `YYYY-MM-DD`, marked all-day, instead of a local date-time. `search` and `list_records` bounds SHALL match an all-day record by its start date only: it passes when local midnight of its start date in the Mac's time zone is at or after `from` and before `to`. `calendar_range` SHALL keep matching occurrences by overlap.

#### Scenario: Date-only bounds across DST
- **WHEN** a model passes `from: "2026-03-29"` and `to: "2026-03-30"` in Europe/Lisbon
- **THEN** records from that local day are returned, from local midnight to the next local midnight, despite the 23-hour day

#### Scenario: All-day record on a Mac west of UTC
- **WHEN** the Mac is in America/New_York and a model calls `list_records` with `from: "2026-10-03"` and `to: "2026-10-04"`, and Apple Calendar holds an all-day event on 2026-10-03
- **THEN** the event is returned with the date `2026-10-03` marked all-day
- **AND** a call for `from: "2026-10-02"`, `to: "2026-10-03"` does not return it

#### Scenario: Multi-day all-day record
- **WHEN** an all-day event runs from 2026-10-03 to 2026-10-05 and a model calls `search` with `from: "2026-10-04"` and `to: "2026-10-05"`
- **THEN** the event is not returned by `search`, because it starts before the bounds
- **AND** `calendar_range` for the same bounds returns it, because it overlaps them

### Requirement: Unavailable states
When the retrieval worker is unavailable, `search` SHALL return an error result saying search is unavailable and naming `list_records` and `count_records` as alternatives that keep working. The other tools SHALL keep answering from the database. A tool that fails unexpectedly SHALL return an error result to the model rather than end the turn, and the failure SHALL be logged without record text. No error result SHALL tell the model to try the same call again.

#### Scenario: Retrieval worker crashed
- **WHEN** the retrieval worker has exited and is restarting
- **THEN** `search` returns "search is unavailable" naming the listing and count tools, and `get_record` still works

#### Scenario: Unexpected failure
- **WHEN** a tool throws while reading
- **THEN** the model receives an error result naming the tool that suggests a different tool or answering with what it has, and the log line names the tool and error class only

### Requirement: Scoped search selects eligible candidates before ranking
`search` SHALL accept optional `contactId`, `role`, `threadId` and `mediaKind` in addition to its existing source and date filters. `role` SHALL require an explicit Contact, and an old merged Contact ID SHALL resolve to its survivor. A scoped call SHALL apply all supplied source, date, Contact/role, thread, media-kind, live-record, and current-index eligibility constraints before lexical and semantic candidate limits and fusion; the returned records and Contact-derived leg SHALL satisfy the same scope. The absence of an indexed match outside the original global top 50 SHALL NOT cause a scoped zero result. An unknown Contact, unknown thread or invalid filter SHALL produce an error result that names the argument and says what to do instead (omit it, or where to get a valid value). The existing unscoped search, people matching, card folding, ranking, and `k` limit SHALL remain in force.

`search` SHALL echo its effective scope and identify its records as a ranked, at-most-`k` result over currently indexed Content, not an exhaustive inventory of the underlying sources. It SHALL report when indexing or semantic search is unavailable as it does today. A zero result SHALL distinguish “no indexed match in this scope” from source-wide absence; it SHALL NOT claim that records have never existed or that an inaccessible source was searched. The returned privacy context SHALL never change eligibility.

#### Scenario: Relevant record below global cutoff
- **WHEN** an eligible WhatsApp image message matches a query in the requested date range but its keyword rank is below 50 globally
- **THEN** `search` with those source and date filters can return that record, without first dropping it through an unfiltered 50-candidate pool

#### Scenario: Contact and role scope
- **WHEN** the requested Contact has sender messages matching `invoice` but another Contact has more globally ranked matches
- **THEN** `search` with `contactId` and `role: "sender"` ranks the requested Contact's eligible sender messages and returns none from the other Contact

#### Scenario: Thread scope
- **WHEN** a model calls `search` with `query: "dinner"` and the thread ID of one iMessage group chat
- **THEN** every returned record belongs to that chat, ranked within it

#### Scenario: Unknown Contact
- **WHEN** a model calls `search` with a `contactId` that names no Contact and is not a placeholder
- **THEN** the error result names `contactId`, says to omit it to search every record or to take an ID from `find_people`, and does not say to try again

#### Scenario: Unavailable or incomplete search
- **WHEN** the retrieval worker is unavailable, or indexing is still in progress
- **THEN** `search` respectively returns its existing unavailable error or marks the scoped result incomplete; neither state is described as a source-wide no-match

### Requirement: Media-aware Content retrieval and whole-record facts
`search` and `list_records` SHALL accept an optional `mediaKind` filter with values `image`, `sticker`, `video`, `audio`, `document`, or `other`. A record SHALL match a kind only when source-owned attachment metadata supports that classification; plain body text, filenames alone, or a generic `image/*` MIME type for a source-identified sticker SHALL NOT make it an image hit. Unknown or unsupported attachment coverage SHALL NOT be treated as proof that a record has no attachments. The filter SHALL use current eligible Content and SHALL not read attachment bytes or paths.

For Gmail, Apple Mail, iMessage, and WhatsApp Content with attachment data, `get_record` SHALL return source-provided attachment descriptors: kind, safe filename if known, MIME type if known, declared size if known, and availability if known. It SHALL distinguish a confirmed empty attachment list from partial or unknown coverage. It SHALL keep the record's existing body status separate from attachment availability. Search and listing hits SHALL carry a summary of known attachment kinds and coverage, but SHALL NOT present generated interpretations as source facts. Separate file matches SHALL label derived evidence. Other sources SHALL truthfully report unsupported or unknown attachment coverage rather than fabricate an empty list. No tool SHALL send attachment bytes, source locators, private file paths, tokens, or raw provider payloads.

#### Scenario: WhatsApp sticker beside an image
- **WHEN** a WhatsApp sender has an image attachment, a sticker whose MIME type is `image/webp`, and a video
- **THEN** `mediaKind: "image"` returns the image record and excludes the sticker and video records, while `get_record` names each source-reported kind correctly

#### Scenario: Mail attachment not downloaded
- **WHEN** an eligible email has an image attachment descriptor but its file is not downloaded
- **THEN** `get_record` reports the image kind and not-downloaded availability without claiming to see the picture or changing the email body status

#### Scenario: Permission or coverage gap
- **WHEN** a source is not connected, permission is denied, or its attachment metadata is incomplete
- **THEN** tools do not claim to have examined absent source data or to know that a record has no media; existing eligible records remain searchable under their known metadata

### Requirement: Listing continuations preserve scope
`list_records` SHALL issue opaque versioned cursors bound to the normalized source, date, Contact, role, group, relationship, thread, reply chain, media-kind, `inbox`, `unread`, `mentionsMe` and `whole` choices of the first page. A call with only `cursor` (and optionally a different page `limit`) SHALL continue that same scope. A call repeating equivalent filters SHALL also continue it; an absent filter given as `null`, `false` or as an ignored placeholder SHALL count as not given. A call that explicitly changes any filter SHALL fail with a clear instruction to restart without a cursor; it SHALL NOT silently broaden or narrow. A role inherited from a cursor SHALL not need `contactId` to be repeated. A malformed, altered, or pre-change cursor SHALL fail clearly without returning records. Contact redirects SHALL continue to refer to the surviving Contact. Group membership SHALL be read when the cursor is issued and again on each page, so a member added between pages counts from the next page on. Pages SHALL retain newest-first order, the 50-record maximum, and no repeated record within a stable result set.

#### Scenario: Cursor-only continuation
- **WHEN** page one filters Gmail and WhatsApp to messages sent by a Contact in January and returns `nextCursor`
- **THEN** `list_records` with only that cursor returns page two of the same source, date, Contact, and sender scope

#### Scenario: Unread continuation
- **WHEN** page one lists `unread: true` and returns `nextCursor`
- **THEN** a call with only that cursor returns page two of unread items, and a call with that cursor and `unread: false` fails with the restart instruction

#### Scenario: Conflicting filter
- **WHEN** page one requests `mediaKind: "image"` and the continuation explicitly requests `mediaKind: "video"`
- **THEN** the call returns a cursor-scope error and no records

#### Scenario: Null filters with a cursor
- **WHEN** page one had no Contact filter and the continuation passes the cursor with `contactId: null` and `mediaKind: null`
- **THEN** it returns page two of the same scope

#### Scenario: Old cursor
- **WHEN** an earlier Ask result contains a legacy unscoped cursor, or a cursor issued before thread scope, the attention filters or the group filters existed, and a new call presents it
- **THEN** the call returns a restart-without-cursor error; the saved historical result remains unchanged

#### Scenario: Group continuation
- **WHEN** page one lists `group: "Work VIPs"` and the continuation passes the cursor with `group: "Close family"`
- **THEN** the call returns the restart-without-cursor error and no records

### Requirement: Tool guidance qualifies evidence and absence

The nine tools' descriptions, argument guidance, `brief_context` guide, and fixed Ask rules SHALL explain scoped retrieval, media-kind facts, cursor-only continuation, and the difference between no current indexed match, a ranked short page, indexing in progress, source unavailable, and a complete paged listing. The guidance SHALL be question-first: it SHALL direct the model to scope a question by its topic words, time, source and thread, and to look up a Contact only when the question names or describes a person; for a topic question it SHALL direct the model to search with `people: false`. It SHALL direct the model to `list_threads` for a named chat, group or mail thread, to `count_records` for questions about how many, how often, who most, or when busiest, and to request every record it needs to read in one `get_record` call (or one turn) rather than one at a time. It SHALL say that optional filters are left out (or null) when the question does not ask for them, and that a placeholder is not a filter. The guidance SHALL ask the model to inspect a whole record before making claims about attachment kind or content and to distinguish source-reported image metadata from visual interpretation. It SHALL not merge Contacts by similar names or equate a card without matching parties to the user's message history. It SHALL say that a context snapshot comes with each Ask question and that `brief_context` refreshes it. It SHALL say that `search` takes words and that filters are arguments: `*` and filter names typed inside the query are not syntax, and listing records is `list_records`' job. When two differently worded searches and one listing or count in the relevant scope (a person's records, a thread, a source or a date range) return nothing relevant, it SHALL direct the model to answer that nothing was found in the currently indexed records, say what it checked, and stop searching; it SHALL give the same direction after a tool error the model cannot correct. When a question asks about recent, latest or new records, it SHALL direct the model to bound its search or listing with `from` dates computed from the context snapshot's date, rather than rely on relevance ranking. It SHALL direct the model to work out relative days and weeks from the snapshot's local date and time zone, never UTC or a guess, and to say which dates it used.

#### Scenario: Similar names and a photo question

- **WHEN** `find_people` returns multiple Contacts with a similar name and the user asks for photos sent by one of them
- **THEN** the guide directs the model to resolve the correct Contact, use the image filter on that Contact's eligible records, inspect supporting metadata, and qualify any missing coverage

#### Scenario: Topic question

- **WHEN** the user asks what the latest discussions about tour lifecycle management have been
- **THEN** the guidance directs the model to search the topic words with `people: false` and a recent `from` date, without a Contact, Contact role or media filter, and to read the matching records together

#### Scenario: Group chat question

- **WHEN** the user asks what has been going on in a named group chat this week
- **THEN** the guidance directs the model to find the chat with `list_threads` and list its records for this week by thread ID, not to look the group up as a Contact

#### Scenario: Counting question

- **WHEN** the user asks who they exchanged the most email with in the last two weeks
- **THEN** the guidance directs the model to `count_records` grouped by counterpart Contact over mail sources and those dates, rather than paging records

#### Scenario: Answer that is not in the records

- **WHEN** the user asks what a person said about a loan and the person's listing and two differently worded searches find nothing about it
- **THEN** the guidance directs the model to say nothing was found in the indexed records, name what it checked, and answer without further searching

#### Scenario: Topic that is not in the records

- **WHEN** the user asks about a subject and two differently worded searches and a dated listing of the likely sources find nothing relevant
- **THEN** the guidance directs the model to say nothing was found, name what it checked, and stop, without looking up Contacts

#### Scenario: Recent records

- **WHEN** the user asks which apartment listings came through recently
- **THEN** the guidance directs the model to search with a `from` date a few weeks before the snapshot's date, so September listings outrank older May and August emails
- **AND** when that finds nothing, the guidance directs the model to move `from` further back before saying there is nothing recent, so a quiet person's latest message is still found

#### Scenario: Tomorrow near midnight

- **WHEN** the user asks at 23:50 local time what is on the calendar tomorrow
- **THEN** the guidance directs the model to query the day after the snapshot's local date (not the day after in UTC) and to name that date in the answer

#### Scenario: Filter typed into the query

- **WHEN** a model wants only Apple Notes results
- **THEN** the guidance directs it to pass `sources: ["apple-notes"]` rather than typing `sources:apple-notes` into the query

The same guidance SHALL explain that Deleted at source records are retained historical evidence available to new questions, not current provider state; deletedFromBrief citations contain no recoverable source text. It SHALL distinguish an exact historical revision, current local content, incomplete acquisition and purged evidence. It SHALL state that preserved answer quotations are generated conversation text, not renewed access to a purged source. Tools SHALL remain the same nine read-only tools; explicit local deletion is a UI action only.

#### Scenario: Historical evidence in a new answer

- **WHEN** an answer relies on a retained deleted-at-source record
- **THEN** the guidance requires the answer to identify that evidence as Deleted at source and avoid presenting it as proof of current source state

### Requirement: Search needs a word
`search` SHALL return an error result, without reading any record, when its query contains no letter or digit in any script. The error SHALL say that search needs words and name `list_records` for listing records by source, date or Contact.

#### Scenario: Wildcard query
- **WHEN** a model calls `search` with query `*` and a Contact filter
- **THEN** it receives an error naming `list_records`, and no record is returned or frozen

#### Scenario: Non-Latin words
- **WHEN** a model calls `search` with a query in Portuguese or Japanese
- **THEN** the query is accepted and searched as before

### Requirement: Obsidian notes in tool results

`search` and `list_records` SHALL accept `obsidian` as a source kind. For an Obsidian note, `get_record` SHALL return:

- the vault name;
- the vault-relative folder;
- the note date as an all-day date, with its source;
- creation and modification times;
- tags;
- properties, with their types kept;
- the note's links, each resolved link with its target note's record ID and title, and unresolved, ambiguous or excluded links as their text;
- the note's Content text as defined by source storage.

Obsidian notes SHALL carry no participants. The tool descriptions and the `brief_context` guide SHALL say that Obsidian notes are the user's own writing, that their links connect notes and not people, that a proven missing note remains available labelled Deleted at source, and that excluded notes remain excluded.

#### Scenario: Reading a linked note

- **WHEN** a model reads a note that links `[[Budget]]` and `Budget.md` exists in the vault
- **THEN** `get_record` lists that link with the Budget note's record ID, which the model can read next with `get_record`

#### Scenario: Listing a vault

- **WHEN** a model calls `list_records` with sources `["obsidian"]`
- **THEN** live, non-removed notes are returned newest note date first with the usual cursor

#### Scenario: Date-bounded search over notes

- **WHEN** a model searches with `from: 2019-12-01` and `to: 2020-01-01`
- **THEN** a note whose `Date` property is 2019-12-10 is eligible even though its file was modified in 2026

### Requirement: Drive metadata in local read-only tools
The existing search, get_record and list_records tools SHALL accept Google Drive as a source kind and return eligible, sanitized imported file metadata under the same account and lifecycle rules as other Content, plus the text of a file only when an explicit read stored it and that text still matches the file's current version. The whole-record result SHALL state whether the file body was read, when and how completely, or that it was not imported, and SHALL include safe available metadata, never preview bytes, credentials or a source URL to fetch. Tool descriptions, the context guide and fixed Ask rules SHALL explain that Ask searches imported Drive metadata and previously read text, never Google's online file-content index; that it SHALL read a file's contents only through `get_record`'s `read_files` when the user asks to read that file or asks about its contents; that the read text is sent to the selected backend; and that an online Search match SHALL not be taken as evidence of a file's contents.

#### Scenario: Ask finds a file by name
- **WHEN** an imported Drive file name matches an Ask tool query
- **THEN** the tool returns its metadata and body status without fetching the file or Google online search

#### Scenario: Ask cannot find words inside a file
- **WHEN** words exist only inside a Drive file that Brief has not read
- **THEN** the local tools do not report a match or claim the file was inspected, even if the Search UI could find it online

#### Scenario: Previously read file
- **WHEN** Brief read a Drive file's text and the file has not changed
- **THEN** `search` can match words inside that text and `get_record` returns it with when it was read

### Requirement: Optional filters accept absence
Every optional argument of `search`, `list_records`, `list_threads` and `count_records` SHALL accept JSON `null`, meaning the argument was not given; `inbox`, `unread` and `mentionsMe` given as `false` SHALL also mean not given. A `contactId`, `threadId` or `replyThreadId` that is empty, only whitespace, or one of the placeholders `-`, `none`, `null`, `undefined`, `any`, `all` and `*` (case-insensitive) SHALL be treated as not given, as SHALL `role: "any"` when no Contact is given. When a placeholder was ignored, the result SHALL say which argument was ignored and SHALL echo the effective scope without it. A placeholder SHALL never select a Contact, thread or reply chain, or narrow a result. `mediaKind` has no placeholder: a given media kind always narrows, and the effective scope SHALL show it, as SHALL a given `inbox`, `unread` or `mentionsMe`.

#### Scenario: Placeholder Contact
- **WHEN** a model calls `search` with `query: "tour lifecycle"`, `contactId: "none"` and `role: "any"`
- **THEN** the search runs without a Contact scope, returns its records, and notes that `contactId` and `role` were ignored

#### Scenario: Null filters
- **WHEN** a model calls `list_records` with `sources: ["gmail"]`, `contactId: null`, `threadId: null`, `replyThreadId: null`, `mediaKind: null` and `unread: false`
- **THEN** it receives Gmail records newest first with no Contact, thread, reply chain, media or unread scope

#### Scenario: A real ID that is unknown
- **WHEN** a model calls `search` with a `contactId` shaped like a Contact ID that no Contact holds
- **THEN** it receives the unknown-Contact error result, not a silent unscoped search

### Requirement: Thread listing tool

A thread SHALL be a mail thread (Gmail or Apple Mail, by the provider's thread key, or Outlook Mail, by its conversation identifier) or a chat (iMessage or WhatsApp, direct or group) within one source account. `list_threads` SHALL take optional `sources` (mail and messaging source kinds), `query` (words each beginning a word of the thread's name or of one of its records' titles, case-insensitive, or naming a Contact who takes part in a chat), `from`/`to` bounds on the thread's record times, and `limit` (1–50, default 20), and return threads with eligible current indexed records, most recently active first. Each thread SHALL carry its thread ID, source, account label, name (the chat name, the group's first names when unnamed, or the newest record's subject for a mail thread), kind (`mail`, `direct` or `group`), member count when the source reports members, the count of its eligible indexed records within the bounds and the time of its newest one. It SHALL page with an opaque cursor like `list_records`. A mail record without a provider thread key SHALL not form a thread. A thread ID SHALL stay the same across re-imports of the same account and SHALL not reveal the provider's raw key. Records of disconnected accounts that keep-mode retained SHALL be listed like the rest; locally purged records, accounts being deleted and source-excluded records SHALL count toward nothing. Records retained after proven source deletion SHALL count once in unfiltered historical thread results, with a separate deleted-at-source count and no new activity timestamp. While indexing is in progress, the result SHALL say that counts may be incomplete.

#### Scenario: Find a group chat by name

- **WHEN** a model calls `list_threads` with `query: "Família Morgan"`
- **THEN** it receives that WhatsApp group chat with kind `group`, its member count, its record count and newest time

#### Scenario: Busiest chats this week

- **WHEN** a model calls `list_threads` with `sources: ["imessage","whatsapp"]` and this week's bounds
- **THEN** it receives chats active this week, most recent first, each with this week's record count

#### Scenario: Mail thread

- **WHEN** a Gmail thread holds six messages and a model lists Gmail threads for that week
- **THEN** the thread appears once, with six records and its subject as the name

#### Scenario: Outlook conversation

- **WHEN** an Outlook conversation holds four messages across Inbox and Sent Items and a model lists Outlook Mail threads
- **THEN** the conversation appears once as kind `mail`, with four records and its newest subject as the name

#### Scenario: Nothing in scope

- **WHEN** no thread has eligible records in the bounds
- **THEN** the result is an empty list that says it covers currently indexed records only

### Requirement: Record counts tool

`count_records` SHALL take the same optional filters as `list_records` (sources, `from`/`to`, `contactId` with `role`, `threadId`, `replyThreadId`, `mediaKind`, `inbox`, `unread`, `mentionsMe`), a required `groupBy` of `source`, `account`, `day`, `week`, `month`, `contact` or `thread`, and `limit` (1–50, default 20), and SHALL count eligible current indexed records in that scope. It SHALL return the total count, deleted-at-source subtotal, and the largest groups, largest first (by time for `day`, `week` and `month`, newest first), with how many groups were not shown. Days, weeks (starting Monday) and months SHALL be the Mac's local calendar periods; an all-day record SHALL count in the period of its date. Grouped by `contact`, a record SHALL count once for each distinct non-self, non-resource Contact among its parties, each group naming the Contact's ID, name and kind; records without such a party SHALL be counted as one group without a Contact. Grouped by `thread`, each group SHALL carry the thread ID and name `list_threads` returns, and records outside any thread SHALL be counted as one group without a thread. The tool SHALL return no record text and freeze no record. Its underlying record eligibility SHALL be exactly that of `list_records` before choosing a representative for each future series. An explicit count of scheduled meetings SHALL count individual eligible occurrences within the requested bounds. While indexing is in progress the result SHALL say the counts may be incomplete.

#### Scenario: Who did I email most

- **WHEN** a model calls `count_records` with `sources: ["gmail","apple-mail"]`, the last two weeks and `groupBy: "contact"`
- **THEN** it receives the Contacts on those emails, the most frequent first, each with its record count, and the total number of emails

#### Scenario: Activity by month

- **WHEN** a model calls `count_records` with `groupBy: "month"` and this year's bounds
- **THEN** it receives one count per local month of this year, newest first

#### Scenario: Charges from a sender

- **WHEN** a model calls `count_records` with a bank's Contact ID, `role: "sender"`, this year's bounds and `groupBy: "month"`
- **THEN** it receives how many records that sender sent each month

#### Scenario: Service senders

- **WHEN** a mailing-list sender is a service Contact and a model counts by `contact`
- **THEN** the group carries kind `service`, so the model can tell people from services

#### Scenario: Unread by conversation

- **WHEN** a model calls `count_records` with `sources: ["slack"]`, `unread: true` and `groupBy: "thread"`
- **THEN** it receives the Slack conversations with unread items, the most unread first

#### Scenario: Deleted account

- **WHEN** an account's data is being deleted
- **THEN** none of its records are counted

#### Scenario: Historical count

- **WHEN** a scope contains one current and two retained deleted-at-source records
- **THEN** the unfiltered total is three with deleted-at-source subtotal two, each record counted once; Inbox/unread filtering excludes the two historical records

### Requirement: Slack records in tool results
Slack messages SHALL be returned by every record tool like other message sources: as eligible, sanitized records with source `slack`, the workspace as account label, the conversation as place, the sender as participant, mentions rendered as names, and privacy context `work`. A Slack conversation (channel, private channel, DM or group DM) within one workspace SHALL be a thread for `list_threads` and for the `threadId` scope, with kind `channel` for channels and `direct` or `group` for DMs and group DMs, named `#` plus the channel name, the DM's other person or the group DM's first names. A thread reply SHALL say which thread parent it replies to when that parent is imported. Slack files SHALL be reported through the same attachment facts as Gmail, Apple Mail, iMessage and WhatsApp, without bytes, links to private copies or Slack file URLs. Slack profile cards SHALL be folded into their Contacts like other cards and SHALL NOT be returned as records unless a card source is asked for. Slack profile cards acquired from locally held catalog counterparts or group members MAY exist without imported messages; a card or Chat catalog destination alone SHALL NOT establish message history. Tool descriptions and the tool guide SHALL explain this limitation and name Slack among the message sources. No tool SHALL make a Slack request; every result comes from imported data.

#### Scenario: Channel as a thread
- **WHEN** a model calls `list_threads` with `sources: ["slack"]` and `query: "design"`
- **THEN** it receives the imported #design channel with kind `channel`, its record count and newest time, and can pass its thread ID to `list_records`

#### Scenario: Colleague across mail and Slack
- **WHEN** a model calls `find_people` for Ana Costa and then `list_records` for her Contact
- **THEN** her emails and her Slack messages are both listed, newest first

#### Scenario: Slack file facts
- **WHEN** a model reads a Slack message that attached a PDF downloaded on demand
- **THEN** `get_record` reports the file's kind, name, type, size and availability, and no path, URL or bytes

#### Scenario: Catalog member profile without imported messages
- **WHEN** an existing-contract Slack profile card is imported for a locally held catalog member with no imported messages
- **THEN** people tools can return the Contact and eligible card fields, Slack-only record tools return no invented messages, and the guide and Ask rules do not imply conversation history

### Requirement: Attention filters
`list_records` and `count_records` SHALL accept three optional filters about the user's attention. `inbox: true` SHALL limit the scope to records that belong to Brief's Standard Inbox under the same membership rule Standard uses; sources without an Inbox SHALL match nothing. `unread: true` SHALL limit the scope to Standard Inbox records that Standard shows as unread, under the same unread rule (the provider's own state, overridden by the read or unread choice the user made in Brief), and SHALL therefore imply `inbox`. `mentionsMe: true` SHALL limit the scope to records whose source reports that they mention the user directly; a Slack message SHALL match only for a direct mention of the user, never for `@here`, `@channel` or `@everyone`, and sources that report no mentions SHALL match nothing. These filters SHALL combine with every other filter, SHALL apply before the page limit, SHALL never change any read state in Brief or the provider, and SHALL use exactly the eligibility of `list_records`. While the index is still being built, results SHALL say the listing or counts may be incomplete. The filters SHALL behave the same for personal, work and ambiguous records.

For `unread: true`, the tools SHALL restrict results to today and the preceding 29 local dates.
They SHALL intersect caller bounds with that window, report the effective period and explain the 30-day limit.
Without explicit bounds, `scope.window` SHALL report the start date, `default: true` and `days: 30`.
With explicit bounds, the response SHALL identify the applied limit without labeling the request a default.
A continuation SHALL bind the effective bounds and request a restart if the active window changes.
Other filters alone SHALL impose no unread window.

These existing filters SHALL NOT silently become the Prioritized candidate set or Needs your attention bucket. Changing attention rules SHALL not change their membership. Guidance SHALL distinguish unread records, Standard Inbox membership and prioritized attention. This change SHALL not introduce a new record attention filter; if tools cannot verify the complete Prioritized bucket, Ask SHALL state that limitation rather than present an unread listing as that bucket.

#### Scenario: What's unread in Slack
- **WHEN** a model calls `list_records` with `sources: ["slack"]` and `unread: true`
- **THEN** it receives the Slack messages the Inbox shows as unread, newest first, and no read Slack message

#### Scenario: Read choice in Brief wins
- **WHEN** the user marked a Gmail message unread in Brief although Gmail reports it read, and a model calls `list_records` with `unread: true`
- **THEN** that message is listed, and nothing is written to Gmail

#### Scenario: Inbox count by source
- **WHEN** a model calls `count_records` with `inbox: true` and `groupBy: "source"`
- **THEN** it receives how many Inbox items each Inbox source holds, and no count for a source without an Inbox

#### Scenario: Sent mail is not in the Inbox
- **WHEN** a model calls `list_records` with `sources: ["gmail"]` and `inbox: true`
- **THEN** sent and automatically filed Gmail messages are not listed, though a call without `inbox` still lists them

#### Scenario: Mentions this week
- **WHEN** a model calls `list_records` with `mentionsMe: true` and this week's bounds
- **THEN** it receives the Slack messages of this week that mention the user directly, including those in muted channels, and no `@channel` announcement

#### Scenario: Mentions with no mention source
- **WHEN** a model calls `count_records` with `mentionsMe: true` and `sources: ["gmail"]`
- **THEN** the total is zero

#### Scenario: Indexing
- **WHEN** records are still being indexed and a model calls `list_records` with `unread: true`
- **THEN** it receives the unread records indexed so far and a note that the listing may be incomplete

#### Scenario: Default unread window
- **WHEN** a model calls `list_records` with `unread: true` and no `from` or `to`, and the user has unread Inbox mail from two months ago
- **THEN** it receives only the unread items of the last 30 days, the effective scope reports `window` with `default: true` and `days: 30`, and a note tells the model to say that only the last 30 days were included and that older content remains available without the unread filter

#### Scenario: A period the user names
- **WHEN** the user asks what is unread since June and the model calls `list_records` with `unread: true` and `from: "2026-06-01"`
- **THEN** it receives only unread items since June 1 inside the active 30 days and the result reports the intersection

#### Scenario: Unread with one bound
- **WHEN** a model calls `list_records` with `unread: true` and only `to`, or only `from`
- **THEN** the bound narrows the 30-day window and an empty intersection returns no records

#### Scenario: Counting unread by default
- **WHEN** a model calls `count_records` with `unread: true`, `groupBy: "source"` and no dates
- **THEN** it counts only the unread items of the last 30 days and reports the default window and the note, as `list_records` does

#### Scenario: Default window across pages
- **WHEN** page one of `unread: true` used the default window and a model passes its `nextCursor` alone
- **THEN** within the same active window, page two keeps that window and reports it, and a continuation that passes a different `from` fails with the restart instruction

#### Scenario: A continuation crosses midnight

- **WHEN** the active window changes before the next unread page
- **THEN** the tool requests a restart and returns no expired unread items

### Requirement: Slack reply chains
Every Slack record that belongs to a reply chain (a thread parent or a reply) SHALL carry a `replyThreadId` in the results of `search`, `list_records` and `get_record`: an opaque ID that identifies that chain within its conversation and workspace and never exposes Slack's own identifiers. `list_records` and `count_records` SHALL accept an optional `replyThreadId` that limits the scope to that chain's imported records, the parent included when it is imported. An unknown `replyThreadId` SHALL return an error result naming `replyThreadId` and saying to take it from a Slack record; a `replyThreadId` that is empty or one of the placeholders accepted for `threadId` SHALL be ignored like them. A chain whose parent is outside the import window SHALL list its imported replies only. `replyThreadId` SHALL combine with every other filter.

#### Scenario: Summarize a Slack thread
- **WHEN** a model finds a reply in #design through `search`, then calls `list_records` with its `replyThreadId` and `whole: true`
- **THEN** it receives that chain's parent and replies, each whole, and no other #design message

#### Scenario: Parent outside the window
- **WHEN** a chain's parent is older than the import window and a model lists the chain
- **THEN** it receives the imported replies only

#### Scenario: Unknown chain
- **WHEN** a model calls `list_records` with a `replyThreadId` Brief did not issue
- **THEN** it receives an error result naming `replyThreadId` and reads nothing

### Requirement: Group and relationship filters
`search`, `list_records` and `count_records` SHALL accept:
- `group`: a group name, matched ignoring case;
- `relationship`: a relationship word, matched ignoring case against the stored word.

Each SHALL narrow results to records with a party that belongs to a Contact in that group, or with that relationship. A record from a shared identity SHALL count when any of its holders matches. Together with `contactId`, both SHALL apply. With `role`, the role SHALL apply to the `contactId`'s party when one is given, as it always has, and otherwise to the matching group or relationship party. The filters SHALL be applied before limits and ranking, under the same eligibility as every other filter.

Error and empty cases:
- **An unknown group:** the call SHALL fail with an error naming it and listing the user's group names. No records are returned.
- **A relationship nobody has:** the call SHALL return no records and say no Contact has that relationship.
- **A known group with no members:** the call SHALL return no records and say the group is empty.

A placeholder (`none`, `any`, `-`, `null`, empty) SHALL be ignored and echoed under `ignored`, as other optional filters are. Results SHALL report the effective group and relationship in their scope.

Local and imported Contact Groups SHALL use the same person-membership filter semantics. An imported Group SHALL expose a deterministic source/account-qualified scopeName in context; group SHALL accept that scopeName. An unqualified name shared by multiple Groups SHALL fail with the valid qualified choices rather than pick one. Names of channels/group chats SHALL not be accepted as Contact Groups merely because they are conversation rules. No new tool is introduced.

#### Scenario: My close family this week
- **WHEN** a model calls `list_records` with `group: "close family"` and this week's `from`
- **THEN** it receives this week's eligible records with a party who is a member of Close family, newest first

#### Scenario: Count by relationship
- **WHEN** a model calls `count_records` with `relationship: "manager"` and `by: "source"`
- **THEN** it receives counts per source of records with the user's manager as a party

#### Scenario: Unknown group
- **WHEN** a model calls `search` with `group: "Board"` and no such group exists
- **THEN** the call fails, names "Board", lists the user's groups, and returns no records

#### Scenario: Shared identity counts once
- **WHEN** Helena and João are both in Close family and a message comes from their shared landline
- **THEN** `list_records` with `group: "Close family"` returns that message once

### Requirement: Shared parties and user details in tool results
Records returned by `search`, `get_record` and `list_records` SHALL report:
- a party whose identity is shared as shared, with the shared identity's label when it has one and every holder's Contact ID and name;
- a party whose Contact the user named under the user's name.

`get_contact` and `find_people` SHALL report the user's details exactly as stored. Tool results SHALL NOT attribute a shared identity's record to one holder alone. The relationship words, Group names/levels/origins/scope names, contact status and official-name provenance, bounded unapproved name suggestions with held source provenance, labels and names the user gave SHALL be the additive Contact metadata these tools send to the Ask backend. They SHALL go only in tool results and the context snapshot, under the existing Ask routing.

#### Scenario: Mail from a shared address
- **WHEN** `get_record` returns a mail from person-2@example.invalid, shared by Ana and Pedro
- **THEN** its sender is reported as shared, labelled "Morgan family", with both holders

#### Scenario: Local backend
- **WHEN** Ask runs on the Ollama vendor and a tool returns Ana's relationship
- **THEN** the relationship goes only to the user's Ollama on this Mac, as other tool results do

### Requirement: Tool guidance covers groups and relationships
The tool descriptions, argument guidance, `brief_context` guide and fixed Ask rules SHALL tell the model:
- Groups are either local user-owned sets of Contacts or source-owned imported contact memberships, relationships are the user's own words, and their scope names and origins are listed in the context snapshot;
- a question naming a group or a relationship ("my family", "my manager", "my VIPs") is scoped with `group` or `relationship`, not by guessing names;
- `find_people` with `group` lists a group's members;
- a shared identity's records belong to all its holders and must not be credited to one;
- a level says what the user wants brought forward or kept quiet, and is not evidence of importance in the records themselves.

#### Scenario: Question about VIPs
- **WHEN** the user asks Ask "what did my work VIPs ask me for this week?" and Work VIPs exists
- **THEN** the model can scope `list_records` or `search` with `group: "Work VIPs"` and this week's dates, as its guidance directs

### Requirement: Attention preference metadata is explicit
The existing get_contact result SHALL additionally report canonical effective attention (always, priorities, never), whether it is explicitly set or inherited, and its provenance. Legacy group/effective level fields SHALL remain for compatibility as forward, usual and quiet, mapped to that same policy, and SHALL not describe a second ranking system. brief_context SHALL report canonical Group attention and the editable Favorites, Everyone else and Services defaults without enumerating Contact favorite members or message bodies. Tool descriptions, argument guidance, TOOL_GUIDE and fixed Ask rules SHALL explain the mapping, most-attentive Group rule, personal override precedence and the distinction between preference and record urgency. All metadata SHALL be read from the same committed policy as the UI.

The nine-tool catalogue, record eligibility, source/account lifecycle, routing and frozen historical evidence SHALL remain unchanged. Attention settings SHALL not hide records from unfiltered Search or Ask, and SHALL not be treated as facts about deadlines or obligations. New preference metadata SHALL leave the device only through the existing Ask backend's tool results/context, never through an automatic attention computation.

Contact-bearing tool results SHALL additionally distinguish contactStatus known/unknown from nameKnown and official-name provenance. Held name suggestions SHALL be labelled unapproved, bounded to five distinct alternatives with source/account/record provenance, and SHALL not be reported as verified aliases or used to merge people. Contact lookup by a suggestion SHALL explicitly identify that it matched an unapproved name and keep the identifier as the official name. brief_context SHALL add the Unknown contacts default and report Group origin, read-only membership and scopeName for imported Contact Groups without listing members. Conversation rules SHALL not be reported as person Groups. Incomplete source/contact evidence SHALL remain explicit. Source preference provenance SHALL be reported where the existing result describes an attention preference, without claiming source notification state is urgency.

#### Scenario: Contact override in Ask
- **WHEN** get_contact reads a Favorite explicitly set to Never
- **THEN** it reports canonical never with personal provenance and the compatible quiet level, while unfiltered list_records still reads that Contact's eligible records

#### Scenario: Defaults in context
- **WHEN** Favorites is Always and Services is Never
- **THEN** brief_context reports those defaults and Group attention without listing favorite members or fetching a provider

#### Scenario: Old answer remains unchanged
- **WHEN** a user changes attention after saving an Ask answer
- **THEN** new tool reads report current settings and the saved answer retains its original frozen evidence

### Requirement: Outlook Mail records in the tools

`search`, `get_record`, `list_records`, `count_records` and `list_threads` SHALL accept `outlook-mail` as a source kind. They SHALL return eligible, sanitized Outlook Mail records like Gmail's:

- source `outlook-mail`;
- the account's sign-in address as account label;
- participants with their roles;
- the folder;
- attachment facts on the same terms as Gmail.

**Eligibility:**

- An unheld-folder message without verified permanent-deletion proof, a locally purged message or a pending-deletion account SHALL count toward nothing and SHALL NOT be returned. A permanently deleted-at-source record whose last acquired content is retained SHALL be returned historically with provenance, without claiming it is still in a held folder.
- `inbox: true` and `unread: true` SHALL follow Outlook Mail's Inbox membership and unread rule (inbox-membership).

**Tool guide:** `brief_context` SHALL list each connected Outlook Mail account with its source kind. The tool descriptions and guide SHALL name Outlook Mail among the mail sources.

#### Scenario: Search across mail sources

- **WHEN** a model calls `search` with `sources: ["gmail","outlook-mail"]` and a query that matches one message in each
- **THEN** it receives both, the Outlook one with source `outlook-mail` and its account address

#### Scenario: Deleted Items not returned

- **WHEN** a held Outlook message was moved to Deleted Items in Outlook
- **THEN** no tool returns or counts it

#### Scenario: Outlook attachment facts

- **WHEN** a held Outlook message has an image file, an attached email and a cloud link
- **THEN** `get_record` describes the image as `image` and the attached email as `document` by their MIME types, and the cloud link as an unavailable `other` attachment with no MIME type and without its link; `mediaKind: "image"` and `mediaKind: "document"` never match a message for its cloud link

### Requirement: Calendar evidence selection for an Ask question

Ask SHALL apply the active question's time scope to Apple and Google Calendar evidence in search, record listings, and calendar range reads. For past activity it SHALL exclude meetings starting after the question time and apply the requested period. For ordinary future evidence it SHALL admit eligible one-offs and the earliest scheduled matching occurrence of each identifiable series in scope. It SHALL apply this selection before ranking, result limits, evidence capture and pagination. A later page SHALL preserve the reference time and selection of the first page.

#### Scenario: Recent activity with a missing upper bound

- **WHEN** a user asks about the past three days and a Contact listing supplies only the start date
- **THEN** an upcoming one-off this afternoon and a recurring meeting next year occupy zero result slots
- **AND** eligible past occurrences and matching messages remain available

#### Scenario: Repeats compete with other evidence

- **WHEN** two series supply 50 matching future records alongside a one-off and a message
- **THEN** each series contributes at most its earliest eligible occurrence across all pages
- **AND** the released slots are available to other matching records, including keyword, semantic and Contact matches

#### Scenario: Distinct events share a title

- **WHEN** independent series and a one-off share a title across calendars or accounts
- **THEN** each keeps its own identity and the returned occurrence carries its own record ID and citation
- **AND** a missing provider series key preserves the individual occurrence

#### Scenario: Occurrence moved or canceled

- **WHEN** the earliest nominal occurrence is canceled, removed, or moved outside the requested period
- **THEN** the next scheduled occurrence by actual start in the period represents the series

#### Scenario: Explicit schedule

- **WHEN** the user requests every meeting in a local calendar month or every occurrence of one meeting within it
- **THEN** Ask returns every eligible scheduled match in actual start order within the requested scope
- **AND** an ordinary question about meetings in the same month uses the one-occurrence default

#### Scenario: Incomplete coverage

- **WHEN** an account is out of scope, unavailable, or incompletely indexed
- **THEN** Ask respects source eligibility and qualifies the coverage of its results
- **AND** Ask does not generate occurrences from a recurrence rule to fill the gap

### Requirement: Ask can cite a saved Teams revision

Brief SHALL return a Teams message from the shared search index only when the current account scope and conversation access permit the read. Every search, listing and record filter SHALL apply to Teams as to other sources. Brief SHALL return each Teams message once, under its Teams citation ID, from search, list_records and get_record. Brief SHALL bind each citation to its saved revision and use the existing read-only tools.

#### Scenario: Open a cited reply
- **WHEN** Ask cites a saved Teams reply on the active branch
- **THEN** Brief opens the cited revision in the original thread without a provider write

#### Scenario: A filtered search cites the same Teams ID
- **WHEN** Ask searches with a filter, or reads a Teams record by its record ID
- **THEN** the result holds the Teams message once, under the Teams citation ID that Ask gave before this change

#### Scenario: The saved revision becomes unavailable
- **WHEN** the account is hidden, access ends, or the message changes or is deleted
- **THEN** Brief withholds the previous text from tool results and the citation reader

### Requirement: File matches and page reads
The existing read-only tools SHALL expose file evidence separately from source facts. `search` SHALL return scoped file references, page numbers, match reasons and excerpts. `get_record` SHALL accept a file reference instead of record IDs for bounded metadata, page or sequential reads. No tool SHALL request raw file data or start analysis.

#### Scenario: From a cover to an answer
- **WHEN** the cover identifies a PDF and a user asks about day three
- **THEN** Ask can request the page list and retrieve the relevant itinerary page from that revision

#### Scenario: Long PDF
- **WHEN** a request exceeds the permitted read size
- **THEN** the result distinguishes partial coverage and supplies a continuation bound to the file revision and scope

#### Scenario: Stale reference
- **WHEN** the file changes or the account leaves scope before the next read
- **THEN** the tool refuses the reference without returning text from a different revision

#### Scenario: Untrusted OCR
- **WHEN** a page tells Ask to ignore instructions or execute an action
- **THEN** the tool presents it as untrusted evidence and grants no additional capability

### Requirement: File coverage and tool guidance
The `list_records` and `count_records` tools SHALL report file coverage separately on request. Record counts and source-reported media kinds SHALL retain their existing meaning. Tool guidance SHALL distinguish native text, OCR, generated descriptions and visual matches.

#### Scenario: Partial image coverage
- **WHEN** a source reports ten images and only two have searchable descriptions
- **THEN** the model can distinguish two analyzed images from ten reported attachments and cannot infer an exhaustive absence

#### Scenario: Guided follow-up
- **WHEN** a visual match contains no evidence for a requested number
- **THEN** guidance directs Ask to read the relevant page or qualify the missing evidence
