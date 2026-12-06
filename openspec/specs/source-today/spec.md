# Source Today Specification

## Purpose

Show the user's day from both independent calendar stores with faithful dates, time zones, occurrence identity and source availability.

## Requirements

### Requirement: Calendar occurrences stay distinct by source and account
A calendar read (Content, the upcoming events of a Contact and the calendar range of Ask) SHALL read Apple Calendar and Google Calendar independently of legacy Content, canonical association completion, search or embeddings. Source/account/calendar occurrence identity SHALL remain distinct. Retained disconnected accounts SHALL show last-imported data and status; denied or unavailable acquisition SHALL remain explicit in Settings and in the upcoming events of a Contact, and the calendar range of Ask SHALL state that unimported or permission-denied calendar history cannot be ruled out. Canceled, removed and pending-deletion occurrences SHALL not appear as upcoming or current meetings but SHALL remain inspectable where retained.

#### Scenario: Independent EventKit and Google accounts
- **WHEN** two accounts contain copies of a meeting and one account is disconnected with keep
- **THEN** both retained occurrences remain distinct and the disconnected account is labeled without reconnecting it

#### Scenario: Revoked access and indexing
- **WHEN** source access is denied while search is indexing
- **THEN** existing occurrences remain usable with last-known source coverage, and neither an empty day nor successful current sync is inferred from denial

### Requirement: Calendar times are stored and read truthfully
A read of calendar occurrences for a day or a time range SHALL use the viewer's local civil days. Timed events SHALL be included by overlap with the half-open interval of the read, with zero-duration events included by start. All-day ranges SHALL use start-inclusive/end-exclusive dates without UTC date shifts and SHALL be marked as all-day in the read, with their dates. Floating events with only source-resolved instants SHALL use those instants for inclusion and ordering, SHALL be labeled floating/source-resolved and MUST NOT invent an event time zone or portable wall-clock semantics.

An occurrence whose source time cannot be stored truthfully SHALL be refused when it is acquired, and SHALL NOT appear in a calendar read or in Content. That covers a missing or zero start, an impossible all-day date, and an all-day end that is not after its start. Apple Calendar SHALL leave such an occurrence out and count it in that check's diagnostic log line. Google Calendar SHALL fail the check page that held it rather than store it. Neither SHALL turn it into a fabricated midnight or timed event.

A stored occurrence that a day or range read cannot place SHALL be left out of that read rather than guessed, for example a timed end before its start. Ordering SHALL be deterministic with stable identity tie-breaks.

#### Scenario: Date-only multi-day event
- **WHEN** today lies within an all-day date range and the source has no instant timestamp
- **THEN** a read of each included date returns the event marked as all-day, and a read of its exclusive end date does not return it

#### Scenario: Overnight and DST
- **WHEN** a timed event starts yesterday and overlaps today across a 23-hour or 25-hour day
- **THEN** it appears today using actual local boundaries, with its original zone available for inspection

#### Scenario: Floating and malformed time
- **WHEN** one floating event falls in a DST transition and another has invalid required time fields
- **THEN** the floating event uses its stored source-resolved instants without inventing a zone and the invalid event is not invented as a timed meeting

#### Scenario: Single-day Apple all-day event
- **WHEN** Apple Calendar holds a one-day all-day event on 2026-10-03 and the viewer's day is 2026-10-03 in America/New_York
- **THEN** a read of that day returns the event marked as all-day, and a read of 2026-10-02 or 2026-10-04 does not return it

#### Scenario: Unusable time refused at acquisition
- **WHEN** an Apple Calendar check reads an occurrence with no usable start and a Google Calendar check reads an all-day event dated 2026-02-30
- **THEN** neither occurrence is stored or shown in a calendar read or in Content, the Apple check counts the refused occurrence in its diagnostic log line, the Google check page fails rather than storing a guessed date, and already-held occurrences stay readable

#### Scenario: Zero-duration and backwards events
- **WHEN** a stored timed event has an end equal to its start within today, and another stored event's end is before its start
- **THEN** the zero-duration event appears today at its start, and the backwards event is left out of the read rather than shown with a guessed time

### Requirement: Calendar attendees link to Contacts truthfully
A calendar read SHALL return raw source attendees, preserving their roles. An attendee whose identity belongs to a Contact SHALL link to that one Contact, whether or not a card backs it, and SHALL follow the current grouping, so a split or merge changes the link on the next read. An attendee with no identity (self, a resource, or a value Brief cannot normalize) SHALL show no Contact and SHALL remain readable. Personal, work and ambiguous occurrences SHALL remain local reads. A calendar read MUST NOT enqueue or start automatic Brief generation or a model request.

#### Scenario: Attendee without a card
- **WHEN** today's event lists `bob@example.test`, who has no card but appears in imported records
- **THEN** Bob's attendee row links to Bob's Contact

#### Scenario: Unmatched and ambiguous attendees
- **WHEN** an event has a room resource, the user's own address, an attendee value that normalizes to no identity, and a participant whose email two cards share
- **THEN** all remain readable in their original roles; the room, the user and the unnormalizable value link to no Contact, the shared-email participant links to the one Contact that consolidation formed, and no Contact is fabricated or silently merged by the read

#### Scenario: Link follows a decision
- **WHEN** the user merges Bob's Contact into another and reads the event again
- **THEN** Bob's attendee row links to the surviving Contact

#### Scenario: Every privacy context
- **WHEN** personal, work and ambiguous events appear today
- **THEN** they retain their contexts and no LLM or background Brief generation runs
