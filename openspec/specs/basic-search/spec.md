# Basic Search Specification

## Purpose
Search every eligible source record with a faithful TypeScript port of sqlite-rag-mcp: paragraph chunks, FTS5 keyword search, optional local Nomic vectors fused by Reciprocal Rank Fusion, a truthful lexical fallback, and durable indexing off the main process.

## Requirements

### Requirement: One index document per eligible source record
The engine SHALL index every eligible record of all registered eligible source kinds, including Google Drive directly from the source tables through the existing sanitized retrieval reader, without Markdown files, legacy Content, canonical Contacts or QMD. Each record SHALL become one index document whose text is, in order: its title, its body (or its preview when no body is available), its participants and its searchable metadata fields. The body SHALL be the sanitized body as the read boundary produces it, with tracking link targets already trimmed, so no chunk, snippet or vector is spent on a link the reader would never use. It SHALL NOT include raw provider payloads or attachment bytes. The document's title SHALL be the record's title, or a source-appropriate fallback when it has none. A record whose text is empty SHALL be indexed with no chunks and report as indexed.

#### Scenario: All eight source kinds
- **WHEN** each source kind has eligible imported records
- **THEN** each record is indexed under its own stable source record, account and kind, and a matching query can return it and open its source-specific detail or card view

#### Scenario: Drive metadata without file content
- **WHEN** an imported Drive file has a name and description but no imported body
- **THEN** its name and permitted metadata can match locally, its body remains unavailable, and its local snippet contains no file-content claim

#### Scenario: Preview-only and long records
- **WHEN** one record has only a preview and another has a body far longer than one chunk
- **THEN** the first is indexed from its preview and keeps its body status, and the second is covered by as many chunks as it needs, with no text silently dropped

#### Scenario: Source cards stay separate
- **WHEN** two Apple cards and a Google card hold the same phone number
- **THEN** they are three index documents and a query for that number can return all three, never merged

#### Scenario: A snippet carries words, not link addresses
- **WHEN** a query matches a marketing message whose body is mostly per-recipient tracking addresses
- **THEN** its snippet shows the message's words around the match, and no tracking address occupies the snippet

#### Scenario: Words inside a trimmed link are still findable
- **WHEN** a query uses a word that appeared as the text of a link whose address was trimmed
- **THEN** that record can still match on the word, because a link's text is kept

### Requirement: Paragraph-aware chunking with overlap
Document text SHALL be split into chunks along blank-line paragraph boundaries, each up to about 800 tokens, where a token is approximated as 4 characters. Each new chunk SHALL begin with about the last 100 tokens of the previous one. A single paragraph longer than the limit SHALL remain one chunk. Chunking SHALL be deterministic: the same text always yields the same chunks.

#### Scenario: Chunk boundaries
- **WHEN** a document has paragraphs totaling several times the chunk size
- **THEN** it yields several chunks, each ending at a paragraph boundary, with each later chunk starting with the tail of the one before it

#### Scenario: Unchanged text
- **WHEN** a record is re-imported with identical indexed text
- **THEN** its chunks and vectors are left as they are and nothing is re-embedded

### Requirement: Lexical search that never fails on input
A lexical query SHALL be lowercased and stripped of diacritics. It SHALL be split on whitespace, and each word SHALL be reduced to its ASCII letters and digits and matched as a prefix. A word that contains punctuation between its letters or digits SHALL also be matched as the exact sequence of those pieces, with its last piece as a prefix, so an address, a hyphenated number or a reference typed as written finds the text that contains it. Unquoted words SHALL be joined with OR, so a chunk matching any word is a candidate and chunks matching more words rank higher by BM25. Words between a balanced pair of double quotes (straight or typographic) SHALL form a quoted phrase: its words, reduced the same way, matched as whole words, together and in that order, with diacritics folded. Every quoted phrase in a query SHALL be required; unquoted words beside a phrase SHALL only affect ranking. An unbalanced quote SHALL be treated as punctuation, so a phrase still being typed searches broadly until its closing quote. Other punctuation and words such as AND, OR, NOT or NEAR MUST NOT act as search syntax. A query with no usable word SHALL return no results, never an error. The index SHALL fold diacritics the same way, so `sao` matches `São`.

#### Scenario: Punctuation and operators
- **WHEN** the query is `"unbalanced AND (`, `---`, `e-mails*` or `NOT OR`
- **THEN** a result list (possibly empty) is returned and no error is raised

#### Scenario: Any word ranks
- **WHEN** the query is `budget review` and one record contains both words while another contains only `budget`
- **THEN** both are returned and the record with both ranks higher

#### Scenario: Quoted phrase required
- **WHEN** the query is `"budget review"` and records contain `budget review`, `budget for the review`, `review the budget` and only `budget`
- **THEN** only the record containing `budget review` is returned

#### Scenario: Phrase beside a broad word
- **WHEN** the query is `"budget review" q3` and two records contain `budget review`, one of them also containing `q3`, while a third contains only `q3`
- **THEN** the two phrase records are returned, the one with `q3` ranked higher, and the `q3`-only record is not returned

#### Scenario: Accent-folded phrase
- **WHEN** the query is `"sao paulo office"` and a record contains `São Paulo office`
- **THEN** that record is returned

#### Scenario: Unbalanced quote while typing
- **WHEN** the user has typed `"budget rev`
- **THEN** the search behaves as the unquoted words `budget rev`, with prefixes

#### Scenario: Prefix while typing
- **WHEN** the user has typed `meet`
- **THEN** records containing `meeting` or `meetings` are returned

#### Scenario: An identifier typed as written
- **WHEN** a record's body mentions `ana@work.com` or `INV-2041`, and the user types `ana@work.com`, `ana@work.co` or `INV-2041`
- **THEN** that record is returned, although no single indexed word equals the typed text

#### Scenario: A joined form still matches
- **WHEN** a record contains `emails` and the user types `e-mails`
- **THEN** that record is still returned

#### Scenario: Non-Latin text
- **WHEN** the query consists only of CJK characters, quoted or not
- **THEN** the query yields no usable word and returns no results without error, which is an accepted limit of the ported tokenizer

### Requirement: Semantic and hybrid search with Reciprocal Rank Fusion
When the local embedding model is enabled and verified, each chunk SHALL be embedded on-device and stored in a nearest-neighbor vector index. A semantic query SHALL embed the query text and return the nearest chunks by vector distance. A hybrid query SHALL take the top `max(30, 3 × k)` chunks from both the lexical and the semantic ranking. It SHALL score each chunk as the sum, over the lists that contain it, of `1 / (60 + rank + 1)` with rank counted from zero, and return the best-scoring chunks. Each result SHALL report whether it matched lexically, semantically or both. Search requests SHALL ask for between 1 and 50 results, 8 by default.

#### Scenario: Both rankers agree
- **WHEN** a record's chunk ranks first lexically and first semantically
- **THEN** it ranks first in hybrid results and reports that it matched both ways

#### Scenario: Meaning without the words
- **WHEN** a record is about the query's topic but shares none of its words
- **THEN** hybrid search can still return it, marked as a semantic match

### Requirement: One result per record, in fused order
Search and Ask SHALL receive records, not chunks. Records SHALL be ordered by their best-ranked chunk. Each record SHALL appear once, carrying the snippet of that chunk: whitespace collapsed, cut to about 300 characters at a word boundary with an ellipsis. It SHALL also carry the record's title, source kind, account, timestamp, context, body status and revision. A record whose chunks are all outside the candidate pools SHALL NOT appear. A page MAY therefore hold fewer than k records.

#### Scenario: Long record with many matching chunks
- **WHEN** five chunks of one long note are among the top candidates
- **THEN** the note appears once, at the position of its best chunk, with that chunk's snippet

### Requirement: Lexical fallback when the model is unavailable
If the embedding model is disabled, not installed, fails verification, Ollama is not running or query embedding fails, a hybrid or semantic request SHALL return lexical results with a notice that it fell back to keyword search and why. It MUST NOT return an error or an empty "no matches" in place of lexical results. Indexing SHALL continue without vectors in that case, and the chunks SHALL be embedded once the model becomes available.

#### Scenario: Ollama not running
- **WHEN** the user searches with Ollama stopped
- **THEN** lexical results appear with a "keyword only" notice, and no model is downloaded or started

#### Scenario: Model enabled later
- **WHEN** records were indexed while the model was off and the user then enables Nomic
- **THEN** the existing chunks are embedded in the background without re-chunking, and hybrid results appear as they are embedded

### Requirement: Eligibility and currency at query time

Search SHALL include current eligible acquired records and records retained after verified source deletion under source-record-lifecycle, excluding locally purged records, records whose file access was confirmed lost, pending-deletion/disconnecting accounts and source-specific exclusions. Keep-disconnected accounts remain searchable. A deleted-at-source record SHALL use its last acquired version with Deleted at source and provenance; each record SHALL appear once regardless of version count. The indexed content/version and lifecycle generation SHALL match current authoritative state; stale completions SHALL not report old data as current. Rebuild and restart SHALL retain historical eligibility without inventing source evidence. A content edit SHALL omit obsolete indexed text until the new version is indexed. Explicit local deletion and confirmed access loss SHALL hide hits immediately; local deletion SHALL also durably remove all chunks/vectors and historical source evidence. Unindexing SHALL not be represented as evidence that an accessible source body was erased.

#### Scenario: Account deletion in progress

- **WHEN** the user deletes a source's imported data
- **THEN** its records disappear from results immediately, before physical cleanup finishes

#### Scenario: Edited record

- **WHEN** a note is edited after it was indexed
- **THEN** a search for its old text no longer returns it once the edit is committed, and its new text is findable after re-indexing

#### Scenario: Deleted message matches retained chat metadata

- **WHEN** a sender- or user-deleted WhatsApp message has stale chunks or its current revision has completed indexing and the query matches its chat name
- **THEN** all rankings can return its last acquired version with Deleted at source after current indexing, including rebuild and restart, while an undeleted sibling remains unchanged

#### Scenario: Durable deletion cleanup

- **WHEN** the background indexer processes a provider-deleted WhatsApp record
- **THEN** its last acquired text and deletion status are projected at the current lifecycle revision, active Inbox excludes it, and Ask evidence remains source-version-bound

#### Scenario: Several retained versions match

- **WHEN** a record has three versions but only its last acquired version matches the current query
- **THEN** it returns once using that version, while old citations remain bound to the versions they used

#### Scenario: Purge while a search is delayed

- **WHEN** a hit was ranked before local purge but returns after acceptance
- **THEN** it is discarded before display or model evidence capture

#### Scenario: Drive file no longer shared

- **WHEN** a Drive file whose text Brief read is confirmed Access lost while its chunks are still indexed
- **THEN** no keyword, meaning, Contact-expanded or count result includes it from that moment, including after rebuild and restart

#### Scenario: Rebuild keeps source data

- **WHEN** the derived search index is rebuilt
- **THEN** records, source files, accounts, Contacts, saved chats and lifecycle states are unchanged and results return as re-indexing completes, labelled as indexing meanwhile

### Requirement: Durable, off-main indexing with truthful status
Indexing SHALL run in the retrieval utility process, driven by the existing durable source projection queue. It SHALL resume after a crash or quit without duplicate chunks. Search requests SHALL take priority over background embedding. The engine SHALL report, per source account, how many eligible records are indexed and how many have vectors, and whether indexing is current, in progress or unavailable. Search SHALL show "Updating search index…" while indexing is in progress and MUST NOT present an incomplete index as a complete no-match result. Settings SHALL offer Rebuild index, which clears only the derived index and preserves source records, accounts, checkpoints, attachment copies, Contact associations and saved chats.

When the rule that produces a document's text changes, the derived index SHALL be cleared and every eligible record re-derived and re-embedded, without user action. This re-derivation SHALL run in the background in the retrieval process, SHALL be resumable across a quit or crash, and SHALL preserve source records, accounts, checkpoints, attachment copies, Contact associations and saved chats exactly as Rebuild index does.

#### Scenario: Crash mid-indexing
- **WHEN** the retrieval process exits while a record's chunks are being written
- **THEN** after restart that record is either fully indexed with its previous or new chunks, never partially, and indexing continues

#### Scenario: First launch after upgrade
- **WHEN** a profile upgraded from the old search index opens
- **THEN** Search shows the updating notice, lexical results appear as records are indexed, and no source data or saved chat is changed

#### Scenario: Re-derivation after a text-rule change
- **WHEN** a profile first opens a build whose text rule changed
- **THEN** the derived index is cleared, every eligible record is re-derived and queued for embedding, Search reports indexing in progress rather than a complete no-match, and no source record, account, checkpoint, attachment copy or saved chat is touched

#### Scenario: Re-derivation interrupted
- **WHEN** the app quits partway through that re-derivation and is reopened
- **THEN** it continues from where it stopped rather than starting again, and no record ends with a mix of old and new chunks

### Requirement: Search surface
The top-bar Search and the `/search` page SHALL send the query text to the engine in hybrid mode, 150 ms after typing stops and from two characters. A selected Contact can also start a Contact-only search. They SHALL show two groups: Contacts (headed "People", the sidebar's name for Contacts, shown as defined in "People in Search"), and Content. Each Content result SHALL be two lines: the first names what the record says (its title, then its snippet with the typed words marked), and the second says where it lives (its source, then the place defined below, then its people, with its date at the end). Activating a result SHALL open the record's source-specific detail. A newer query SHALL supersede an older one, so a late reply never replaces newer results. Search SHALL NOT wait on or call any model other than query embedding. Search SHALL apply filters from a selected Contact and the source tabs. Search SHALL NOT derive filters from plain text, show relevance scores or rerank with a model. The only ordering beyond the engine's is the Reciprocal Rank Fusion of the person leg defined below. The development preview SHALL let a developer force lexical, semantic or hybrid mode and see which way each result matched, and SHALL keep listing card hits as cards.

In the top-bar dropdown, the Up and Down arrow keys SHALL move a highlight through the results, and Enter SHALL open the highlighted result. If no result is highlighted, Enter SHALL open `/search` when the field has a searchable query or selected Contact. The dropdown SHALL end with a footer that offers the same two actions, "All results" (Enter) and "Ask Brief" (⌘↵), and SHALL NOT show a separate Expand button. On `/search` the dropdown SHALL NOT open. The top-bar field SHALL refine the visible results in place. The page SHALL omit the Search and Ask mode toggle. Enter alone SHALL never submit an Ask question.

#### Scenario: Typing quickly
- **WHEN** the user types `budg`, then `budget` before the first reply returns
- **THEN** only the results for `budget` are shown

#### Scenario: Metadata words
- **WHEN** the user types `from anna last week`
- **THEN** the words are searched as text like any other words, and no filter chip or labeling timer appears

#### Scenario: Engine unavailable
- **WHEN** the retrieval engine is unavailable and the user types a Contact's email address
- **THEN** the Contacts group still shows that Contact, and the Content group says search is unavailable rather than showing an empty no-match

#### Scenario: Enter opens full results
- **WHEN** the user types `offsite budget` in the top bar, no result is highlighted, and the user presses Enter
- **THEN** Brief opens `/search?q=offsite budget`, shows the same groups there, and sends no Ask question
- **AND** the top-bar field keeps focus so the user can continue typing

#### Scenario: Enter on a highlighted row
- **WHEN** the user presses Down twice in the dropdown and then Enter
- **THEN** the second result's detail opens and the dropdown closes

#### Scenario: Enter before two characters
- **WHEN** the top-bar field holds one character and the user presses Enter
- **THEN** nothing opens and nothing is searched

#### Scenario: A message has no title
- **WHEN** an iMessage from Dev Patel matches the query
- **THEN** its first line starts with "Dev Patel", never "(no title)"

#### Scenario: Indexing while showing rows
- **WHEN** records are still being indexed and some results are shown
- **THEN** the rows keep their two-line form and the status line still says the index is updating

### Requirement: One Contacts result per matched Contact
The Contacts group SHALL list each matched Contact exactly once, however many of its identities, names or cards matched the typed text. Typed text SHALL match a Contact when every word of it matches that Contact. A word matches when it is:
- the beginning of a word in any name observed for one of the Contact's identities, after case, accent and punctuation folding;
- the beginning of one of its email addresses;
- a run of at least 4 digits found in one of its phone numbers, whatever punctuation, spaces or country prefix the user typed;
- the beginning of one of its handles.

A typed full email address or phone number that one of a Contact's identities holds SHALL match only that Contact. One that no Contact holds SHALL be matched as an address prefix or by its digits, so results do not vanish while an address is still being typed. Matching SHALL read the current grouping, so a split, merge, undo or kind change applies to the next query without any re-indexing. Only Contacts with at least one identity whose source is eligible SHALL match. The user's own addresses and resource parties SHALL never produce a result. Each result SHALL say which identity matched when that was not the Contact's name (for example "email ana@work.com"). Results SHALL list people before services, then Contacts matched by a full identity before those matched by a prefix, then by most recent interaction, up to the group limit. A Contacts or Google Contacts card hit from the engine whose Contact exists SHALL NOT appear as a Content result in this surface; the card's Contact SHALL appear in the Contacts group instead, once. A card hit whose Contact is not projected yet SHALL remain a Content result that opens the card, so an indexed card never disappears while Contacts catch up.

#### Scenario: Four ways to type one person
- **WHEN** Ana Costa holds `ana@work.com`, `+14155551234` and an Apple card, and the user types `ana cos`, `ana@wo`, `(415) 555-12` or `5551234`
- **THEN** each query shows exactly one Contacts result, Ana Costa, and no Content row for either of her cards

#### Scenario: Two people share a first name
- **WHEN** Ana Costa and Ana Lima are separate Contacts and the user types `ana`
- **THEN** the Contacts group shows each of them once

#### Scenario: Card field found by the engine
- **WHEN** the user types the organization name written only on Ana Costa's Apple card
- **THEN** Ana Costa appears once in the Contacts group and her card does not appear in the Content group

#### Scenario: Card indexed before its Contact
- **WHEN** the engine has indexed a new Apple card but the Contact projection has not reached it, and the user types a word written on the card
- **THEN** the card appears in the Content group and opens its card; once the Contact exists, the same query shows the Contact instead

#### Scenario: Card-less sender
- **WHEN** a sender known only as `bob@example.test` has no card and the user types `bob@ex`
- **THEN** that sender's Contact appears once, titled by the address and marked as having no known name

#### Scenario: Decision applies at once
- **WHEN** the user splits `bob@work.com` out of Bob Smith and then types `bob@work`
- **THEN** only the new Contact holding `bob@work.com` appears, with no rebuild or re-index

#### Scenario: Own address
- **WHEN** the user types their own Google address
- **THEN** no Contact is listed for it

#### Scenario: Account being deleted
- **WHEN** a Contact's only identity comes from an account being deleted
- **THEN** that Contact does not appear

### Requirement: Records reached through a matched Contact

When the typed text matches between one and three eligible Contacts, the Content group SHALL also consider those Contacts' records as a third ranked list, beside the engine's lexical and semantic rankings. A Contact's records include eligible retained Deleted at source records and are the eligible latest-version indexed records with a non-self party whose identity that Contact holds, card or not, newest first. This list SHALL be fused with the engine's hybrid order by Reciprocal Rank Fusion with the same constant (60). A record in both lists SHALL appear once, ranked by the sum of both lists' scores, so each record appears at most once. A record that came through a Contact SHALL be labelled with that Contact's name. A matched Contact is eligible when it is listed as a person, or when the user typed one of its email addresses or phone numbers in full, whatever its kind. A service matched only by a name, a prefix or a partial phone number SHALL still appear in the Contacts group but SHALL NOT feed this list. When the text matches no eligible Contact or more than three, the Content group SHALL show the engine's results alone. The record index SHALL NOT contain Contact names or identities, and no Contact decision SHALL re-index or re-embed any record. While indexing is in progress, the Content group SHALL say so, as for engine results.

#### Scenario: A person's messages that never name them

- **WHEN** Ana Costa's only records are iMessages from `+14155551234` whose text never contains "Ana" or "Costa", and the user types `ana costa`
- **THEN** her iMessages appear in the Content group, each labelled with Ana Costa

#### Scenario: Typing a phone number

- **WHEN** the user types `415 555 1234`
- **THEN** Ana Costa appears once in Contacts and her records appear in Content, even though no record's text contains the number in that form

#### Scenario: A common first name

- **WHEN** the user types `ana` and it matches five Contacts
- **THEN** the Contacts group lists all five, and Content shows only the engine's results

#### Scenario: A service typed by its full address

- **WHEN** `alerts@mybank.com` is a service Contact and the user types `alerts@mybank.com`
- **THEN** the bank's Contact appears once in Contacts, and its newest records appear in Content, each labelled with the bank's name

#### Scenario: A service matched by name

- **WHEN** GitHub is a service Contact with thousands of notifications and the user types `github`
- **THEN** GitHub appears once in Contacts after any people who match, and Content shows only the engine's results

#### Scenario: Keyword and person agree

- **WHEN** an email from Ana also contains the words typed
- **THEN** it appears once, ranked above records found only one way

#### Scenario: Merge changes the leg at once

- **WHEN** the user merges a card-less address into Ana Costa and types `ana costa` again
- **THEN** records from that address are among Ana Costa's records in the Content group, and nothing was re-indexed

#### Scenario: Contact has a deleted WhatsApp message

- **WHEN** a matched Contact has a tombstoned WhatsApp message and an undeleted sibling
- **THEN** the Contact ranking considers the retained tombstoned message once with Deleted at source when its last acquired version is current in the index, still considers the eligible sibling, and immediately omits any record deleted from Brief

### Requirement: Local-only search in every privacy context
The existing local indexing and retrieval leg SHALL treat personal, work and ambiguous records identically and entirely on-device. Its chunk and query text SHALL reach only the loopback Ollama runtime. When Drive is connected, the separately labelled online Drive match leg MAY send the settled Search query to Google for all contexts under the Google Drive files capability; the local leg SHALL NOT send content to Google or a cloud model.

#### Scenario: Personal, work and ambiguous records
- **WHEN** records of all three contexts match a query, with or without a cloud API key configured
- **THEN** all are returned with their own context, and the local leg makes only loopback embedding requests; any separate Drive search request is labelled as online

### Requirement: Scoped MCP retrieval searches within the scope
When Ask supplies source, date, Contact/role, or media-kind constraints to the shared search engine, both lexical and semantic candidate selection SHALL use only current indexed chunks of live eligible Content satisfying those constraints before their candidate limits. Candidate fusion SHALL use the engine's existing ranking constant and at-most-`k` result contract, and collapse chunks to distinct records as before. Unscoped Search and unscoped Ask search SHALL keep their established behavior and rankings. Scoped retrieval SHALL not add an embedding call, cloud search, prompt/result cap, or privacy-context gate.

#### Scenario: Keyword match outside global pool
- **WHEN** an eligible in-range record has a keyword match but more than 50 out-of-range records rank ahead of it globally
- **THEN** scoped lexical or hybrid retrieval still considers the in-range record before applying the scoped candidate limit

#### Scenario: Semantic match outside global pool
- **WHEN** a scoped eligible vector is closer than every other vector in that scope but outside the global nearest-neighbor pool
- **THEN** scoped semantic or hybrid retrieval considers it, rather than filtering it away after global nearest-neighbor selection

#### Scenario: Global Search unchanged
- **WHEN** the same unscoped query is run before and after this change against a stable index
- **THEN** its result ordering and Contact expansion are unchanged

#### Scenario: No semantic model
- **WHEN** the semantic model is disabled or unavailable during a scoped hybrid query
- **THEN** the engine returns scoped lexical results with its existing fallback warning

### Requirement: Search distinguishes remote Drive content matches
Search SHALL present local Drive metadata hits and online Google Drive content matches with distinct evidence and availability. Its existing local as-you-type latency SHALL remain independent of the online leg. Online-only matches SHALL carry account, file identity, title and browser-opening ability, but no fabricated content snippet.

#### Scenario: Remote-only file match
- **WHEN** Google reports a file whose contents match a query but whose imported metadata does not
- **THEN** Search labels it as an online Drive match and does not claim its contents are indexed locally

### Requirement: Where a search result lives
Each Content result's second line SHALL name its source and then the place the record lives, as the user knows it. People and the date follow. The place and people SHALL come from the record's stored data and the current Contacts grouping. They SHALL NOT come from a model, a network call or the search index. The user's own identities SHALL never appear among the people; the user SHALL appear as "You" where a sender or DM counterpart is named. Names SHALL be each party's Contact name when that party belongs to a Contact, else the name the record observed, else the formatted address, number or handle. When the second line is too long, the people SHALL shorten first (to leading names plus `+N`). The source and the date SHALL NOT be cut, and the place SHALL shorten only once the people are gone and the line still does not fit; the line SHALL never overflow its row. The date SHALL show the time alone only for a record from today in the Mac's zone, "Yesterday" for yesterday, and otherwise the day (with the year when not this year). An all-day record SHALL show its date alone. The place and people for each source SHALL be:

- **iMessage and WhatsApp:** the first line starts with the sender ("You" when the user sent it), followed by a colon and the text.
  - DM: the place is "DM" when the other person sent the message, or "DM with <name>" when the user did.
  - Named group: the place is the group's name, and people is its member count ("6 people").
  - Unnamed group: the place is the first names of up to three other members, then `+N`.
- **Gmail and Outlook Mail:** the place is the mailbox's address. **Apple Mail:** the place is the account label Settings shows. For all three, people is the non-self parties, sender first.
- **Google Calendar and Apple Calendar:** the place is the calendar's name, and people is the non-self, non-resource attendees.
- **Apple Notes:** the place is the folder, or nothing when the note has none. **Obsidian:** the place is the vault. Neither has people.
- **Google Drive (local metadata):** the place is the first parent folder's name when known; else "Shared with you" when the user owns none of it; else "My Drive". People is the owners who are not the user.
- **Slack:** the first line starts with the sender ("You" when the user sent it), followed by a colon and the text.
  - Channel: the place is `#` and the channel's name, followed by "› thread" for a thread reply; people is the channel's member count when Slack reported it.
  - DM: the place is "DM" when the other person sent the message, or "DM with <name>" when the user did.
  - Group DM: the place is the first names of up to three other members, then `+N`.
- **A Contacts card still shown as a record:** the place is the card source, with no people.

#### Scenario: Named group message
- **WHEN** Dev Patel's iMessage in the group "Lisbon Offsite Crew", which has six members, matches the query
- **THEN** the row reads "Dev Patel: …" on line 1 and "Messages › Lisbon Offsite Crew · 6 people" with its date on line 2

#### Scenario: DM sent by the user
- **WHEN** a WhatsApp message the user sent to Ana Ruiz matches
- **THEN** line 1 starts "You:" and line 2 reads "WhatsApp › DM with Ana Ruiz"

#### Scenario: DM received
- **WHEN** a message Ana Ruiz sent the user in their DM matches
- **THEN** line 1 starts "Ana Ruiz:" and line 2 reads "Messages › DM", without repeating her name

#### Scenario: Slack thread reply
- **WHEN** Dev Patel's reply in a thread of the Slack channel #design matches
- **THEN** line 1 starts "Dev Patel:" and line 2 reads "Slack › #design › thread"

#### Scenario: Unnamed group
- **WHEN** a message in an unnamed iMessage group of the user, Ana, Dev, Priya, Sam and Lee matches
- **THEN** the place reads "Ana, Dev, Priya +2"

#### Scenario: Handle without a Contact name
- **WHEN** a DM counterpart's handle belongs to a Contact whose name is not known
- **THEN** the place shows the Contact's fallback title (the formatted number or address), never an empty name

#### Scenario: Several Google accounts
- **WHEN** two Gmail mailboxes are connected and a message from the second matches
- **THEN** its place is that mailbox's address

#### Scenario: Outlook Mail result
- **WHEN** an Outlook message from Dev Patel, a known Contact, to the work account `me@contoso.com` matches
- **THEN** line 2 reads "Outlook Mail › me@contoso.com · Dev Patel" with its date

#### Scenario: A merge changes the name at once
- **WHEN** a card-less number's messages show the number, and the user merges that number into Ana Ruiz and searches again
- **THEN** rows from that number show "Ana Ruiz", with no re-indexing

#### Scenario: Old message date
- **WHEN** a chat message from last Sunday and one from last year match
- **THEN** the first shows the day and time, and the second shows its date with the year, never the time alone

#### Scenario: Every privacy context
- **WHEN** personal, work and ambiguous records match
- **THEN** each row derives its place and people the same way, on the device

### Requirement: Source filters on the Search page
The `/search` page SHALL show source tabs: All, Mail (Gmail, Apple Mail and Outlook Mail), Messages (iMessage, WhatsApp and Slack), Calendar (Google Calendar and Apple Calendar), Notes (Apple Notes and Obsidian) and Drive (Google Drive). A tab SHALL be shown only when at least one account of its sources is connected or has retained records; All is always shown. Choosing a tab other than All SHALL search again with the same typed text, limited to that tab's sources before the engine's candidate limits, so it can return matches that the unscoped search ranked below its result limit, and SHALL limit the person leg's records the same way. Choosing All SHALL remove the source scope and preserve a selected Contact scope. Without a Contact scope, All SHALL restore the unscoped ranking. The chosen tab SHALL be part of the page's address, so reload, back and forward keep it, and a newer query or tab SHALL supersede an older one. Under a tab other than All the People group SHALL NOT be shown. Online Google Drive matches SHALL be shown under All and Drive only for a query without a Contact scope. Search SHALL make no Drive request for another tab or for a Contact-scoped query.

When the query includes searchable words, each tab except All SHALL show a count of the records of its sources whose indexed text matches the typed words as keywords, counted once per record and only over current eligible records, labelled as keyword matches (records found only by meaning are not counted). While the index is still updating, counts SHALL read as lower bounds ("at least"). Counting SHALL stop after 5,000 matching records or 50,000 matching chunks, and when it does every tab's count SHALL read as a lower bound ("N+"), so counting never holds up search. The Drive count SHALL add the online Drive matches Brief has not imported, once Google has answered for the same query, and SHALL never count a file twice. The results SHALL omit the separate keyword count summary. Counting SHALL run on the device, SHALL NOT call a model and SHALL NOT delay the results.

#### Scenario: A source below the global cut
- **WHEN** 60 Gmail messages outrank every iMessage for a query and the user chooses Messages
- **THEN** the matching iMessages are shown, up to the result limit, even though none appeared under All

#### Scenario: Counts on the tabs
- **WHEN** 9 Gmail, Apple Mail or Outlook Mail records and 11 messages contain the typed words
- **THEN** the Mail tab says 9 and the Messages tab says 11, labelled as keyword matches

#### Scenario: Slack under Messages
- **WHEN** a Slack workspace is connected and the user chooses Messages
- **THEN** matching Slack messages appear beside iMessage and WhatsApp results, and the Messages count includes them

#### Scenario: Outlook Mail under Mail
- **WHEN** only an Outlook Mail account is connected among mail sources and the user chooses Mail
- **THEN** the Mail tab is shown and lists matching Outlook messages, and no request is sent to Microsoft

#### Scenario: Tab kept in the address
- **WHEN** the user chooses Notes, opens a note, then goes back
- **THEN** the Search page shows the Notes tab with its results again

#### Scenario: Person leg under a tab
- **WHEN** the typed text names Ana Costa and the user chooses Messages
- **THEN** Ana's messages are among the results and none of her emails are, and the People group is not shown

#### Scenario: No source connected for a tab
- **WHEN** no Drive account is connected or retained
- **THEN** there is no Drive tab and no Drive request

#### Scenario: Indexing
- **WHEN** records are still being indexed
- **THEN** the counts say "at least" and the status line says the index is updating

#### Scenario: Words that look like a filter
- **WHEN** the user types `from anna in mail`
- **THEN** no tab changes and the words are searched as text

### Requirement: People in Search
On `/search` under All, matched Contacts SHALL be shown as cards in a grid, each with the Contact's avatar, name and one line: what matched when it was not the name (as the Contacts group already says), otherwise how many records Brief holds for them and the date of their last interaction. When no Contact matched, the People group SHALL NOT be drawn, with no heading, count or empty line. In the dropdown they SHALL be a single row of at most three chips (avatar, name, the same line), followed by a "+N" chip that opens `/search` for the typed text when more matched. Activating a card or chip SHALL open that Contact. Cards and chips SHALL be reachable by keyboard; in the dropdown they SHALL take part in the Up/Down highlight before the Content rows.

#### Scenario: Four matched Contacts in the dropdown
- **WHEN** four Contacts match the typed text in the top bar
- **THEN** three chips and a "+1" chip are shown, and "+1" opens `/search` for the typed text

#### Scenario: Matched by an address
- **WHEN** Ana Costa matched by `ana@work.com`
- **THEN** her card says "email ana@work.com" rather than her item count

#### Scenario: A service
- **WHEN** a service Contact matches after the people
- **THEN** it is shown after them, as the Contacts group already orders them

#### Scenario: No Contact matched
- **WHEN** the user searches "launch" under All and no Contact matches
- **THEN** the page shows the Content group only, with no People heading or "No matching contacts" line

#### Scenario: Engine unavailable with a matched Contact
- **WHEN** the retrieval engine is unavailable and the typed text matches a Contact's email address
- **THEN** the People group is drawn with that Contact, and the Content group says search is unavailable

### Requirement: Result excerpts read as prose
A Content result's excerpt SHALL read as plain text. Markdown and Obsidian syntax (heading marks, list markers, emphasis markers, link and image syntax, and wikilink and embed brackets) SHALL be removed before it is shown. A link or wikilink SHALL show its label, or the target name when it has none. The same readable-preview rules SHALL apply in the Search page and the Search dropdown. Excerpts already frozen in a saved chat SHALL stay as they were saved. Removing syntax SHALL NOT change which records match, their order, the matched-term highlighting of the remaining words, the stored record or the text sent to Ask.

#### Scenario: Obsidian note excerpt
- **WHEN** a search for "launch" matches a note whose text starts `# Welcome This vault links to [[Launch Plan|the launch plan]]`
- **THEN** its row reads "Welcome — This vault links to the launch plan", with "launch" highlighted and no `#` or brackets

#### Scenario: Excerpt cut inside a link
- **WHEN** the 300-character excerpt window ends inside an unclosed `[[`
- **THEN** the row shows the readable words before the cut and no stray bracket syntax

#### Scenario: Ask is unchanged
- **WHEN** Ask's search tool returns the same record
- **THEN** its snippet is unchanged by this rule

### Requirement: Quoted phrases constrain every local Content result
When a query contains a quoted phrase, every Content result SHALL contain every quoted phrase in its current indexed text, however it was ranked: by keyword, by meaning, through a matched Contact or by any fusion of them. A record that matches only by meaning or only through a Contact SHALL NOT be returned unless it also contains the phrases. The excerpt of a returned record SHALL come from a part of its text that contains a phrase. Per-source keyword counts SHALL count only records containing every phrase. The requirement SHALL be applied before each ranking's candidate limits, so a phrase match is not lost to records that fail it; when a ranking's candidates cannot be exhaustive, the existing possibly-incomplete indication SHALL be given rather than an implied complete no-match. The Contacts group SHALL keep its existing name and identity matching rules, applied to the query's unquoted words when it has both phrases and other words, and otherwise to the whole text with its quote characters ignored. Unquoted queries SHALL keep every existing behavior, including meaning-only and Contact-expanded results.

#### Scenario: Meaning-only record excluded
- **WHEN** semantic search is available and the query is `"budget review"`, and a record about budgets that never contains `budget review` is the nearest by meaning
- **THEN** that record is not returned, and records containing `budget review` are

#### Scenario: Contact-expanded record excluded
- **WHEN** the query is `"budget review" Ana Costa` and Ana Costa's newest records do not contain `budget review`
- **THEN** Ana Costa still appears in Contacts, and only her records containing `budget review` appear in Content, labelled with her name

#### Scenario: Unquoted search stays broad
- **WHEN** the same corpus is searched with `budget review` without quotes
- **THEN** meaning-only and Contact-expanded records may appear as before

#### Scenario: Counts follow the phrase
- **WHEN** the query is `"budget review"` and Mail holds one record with the phrase and two with both words apart
- **THEN** the Mail tab counts one

#### Scenario: Excerpt shows the phrase
- **WHEN** a long record's best-ranked chunk by meaning lacks the phrase but another chunk contains it
- **THEN** its row's excerpt comes from the chunk containing the phrase

#### Scenario: Keyword fallback
- **WHEN** the embedding model is off and the query is quoted
- **THEN** keyword results containing the phrase are returned with the keyword-only notice

### Requirement: Search and Ask let the user select a Contact by mention

At a word boundary, `@` opens a local Contact picker in the top-bar Search, the Search page field, the Ask composer and the Assistant dock composer. The picker SHALL match names with spaces and show a matching identity or source when available. The picker SHALL open aligned with the typed `@`. The field SHALL accept 1 selected Contact. Selection SHALL replace the typed `@` text with a removable chip at the same position in the text, with a stable Contact ID. The chip SHALL stay at that position in the text while the user edits text before or after it. The chip SHALL fit inside the field's line: in the 34px top-bar Search the chip is no taller than 22px. Unselected input remains plain text.

#### Scenario: Same-name Contacts

- **WHEN** the user types `@dan so` and 2 Contacts match
- **THEN** the picker shows each Contact once and shows the available details that distinguish them
- **AND** selection uses the chosen Contact's ID

#### Scenario: Keyboard selection

- **WHEN** the picker has a highlighted match and the user presses Enter
- **THEN** the field inserts the chip and returns focus to text entry without opening a result or sending Ask
- **AND** the caret is directly after the chip

#### Scenario: Chip stays where the user typed it

- **WHEN** the user types `what did I talk to @edu about?` with the caret after `@edu`, and selects Eduardo Milagre
- **THEN** the field shows `what did I talk to`, then the `@Eduardo Milagre` chip, then `about?`
- **AND** Search and Ask use the text `what did I talk to @Eduardo Milagre about?` with the Contact reference on `@Eduardo Milagre`

#### Scenario: Edit text before the chip

- **WHEN** a field has a chip after `what did I talk to` and the user deletes `what did I` or types new words at the start
- **THEN** the chip stays directly after `talk to`
- **AND** the Contact reference that Search or Ask uses covers the chip text and nothing else

#### Scenario: Chip in a wrapping question

- **WHEN** the user selects a Contact in the Ask composer or the Assistant dock and the question is longer than 1 line
- **THEN** the chip wraps with the question text and is never split across 2 lines
- **AND** the Assistant dock does not show the Contact chip in the context-chip row above the composer

#### Scenario: Caret movement and removal

- **WHEN** the caret is directly after the chip and the user presses Backspace
- **THEN** the chip shows as selected and the text does not change
- **AND** a second Backspace or Delete removes the chip and the Contact selection
- **AND** Left and Right arrow keys move the caret over the chip as 1 unit, and the caret cannot stop inside the chip

#### Scenario: Replace or remove the chip

- **WHEN** the chip is selected and the user types text, or the user activates the chip's remove control
- **THEN** the field removes the chip and the Contact selection
- **AND** typed text replaces the chip at its position, and the remove control keeps the text on both sides

#### Scenario: Long Contact name

- **WHEN** the selected Contact's name is longer than the chip can show
- **THEN** the chip shows the start of the name with an ellipsis
- **AND** the chip's remove control has an accessible name with the full name

#### Scenario: Literal text and input composition

- **WHEN** the user types `dan@example.com`, dismisses the picker with Escape, or leaves a mention unselected
- **THEN** the field keeps the text and attaches no Contact
- **AND** an active input-method composition cannot select or send

#### Scenario: Local lookup unavailable

- **WHEN** the Contact lookup fails
- **THEN** the picker reports the failure and preserves the text and current selection

### Requirement: A selected Contact scopes Search results and counts

Search SHALL apply the selected Contact's participant scope together with the source tab before candidate limits and when it counts results. The scope SHALL resolve existing Contact redirects. A Contact-only query SHALL show recent eligible records for that Contact. Contact-scoped Search SHALL use local results only.

#### Scenario: Results past the global limit

- **WHEN** the user searches for `planning` with a Contact chip and chooses Messages
- **THEN** results and tab counts reflect the Contact's eligible records, and Messages shows only records from its sources
- **AND** a result outside the global top results can appear

#### Scenario: Restore the selection

- **WHEN** the user opens All results from the top bar or returns to the Search page
- **THEN** the same query and Contact scope apply
- **AND** a late response for a different scope cannot replace the active results or counts

#### Scenario: Online Drive under Contact scope

- **WHEN** the user selects a Contact while All or Drive is active
- **THEN** Search cancels or ignores in-flight online matches and sends no online request for the scoped query
- **AND** the Drive tab reports local results only

#### Scenario: Missing Contact

- **WHEN** a restored Contact ID has no eligible Contact or redirect
- **THEN** Search marks the Contact unavailable and keeps the query
- **AND** the user can remove or replace the chip before a new Search runs

### Requirement: File matches retain their identity
Search SHALL include eligible image and PDF results within Content. Brief SHALL group page matches under one file occurrence and link to the relevant pages. Ordinary record results and keyword counts SHALL retain their meaning. Brief SHALL report file counts separately.

#### Scenario: Several matching pages
- **WHEN** a cover and two interior pages match
- **THEN** one PDF appears at its best page rank with links to the matching pages

#### Scenario: Two matching attachments
- **WHEN** one message contains two different matching images
- **THEN** each image opens separately with its correct message context

#### Scenario: Contact selection
- **WHEN** the selected Contact has no relationship to a managed local file
- **THEN** that file cannot appear through a visual match

### Requirement: Local ranking honors exact text and scope
File search SHALL combine available keyword, text and visual evidence. Brief MUST apply eligibility and filters before rank limits. Quoted phrases MUST match in full within a single indexed field on the same page or image. Search MUST NOT start cloud analysis.

#### Scenario: Lookalike with different label
- **WHEN** a query quotes a product identifier found on only one of two similar images
- **THEN** Brief excludes the image without matching text even if its visual score is higher

#### Scenario: Phrase crosses a page boundary
- **WHEN** adjacent pages each contain part of a quoted phrase
- **THEN** the PDF cannot match that phrase through those fragments

#### Scenario: Index incomplete
- **WHEN** only some selected files have analysis
- **THEN** Brief returns available matches and identifies incomplete coverage
