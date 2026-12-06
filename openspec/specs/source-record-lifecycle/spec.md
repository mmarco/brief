# source-record-lifecycle Specification

## Purpose
Give imported Content one explicit lifecycle that preserves historical source evidence until the user deliberately deletes it from Brief, independently of Ask conversations.

## Requirements

### Requirement: Proven source deletion retains acquired Content

A verified deletion accepted by a source's existing authority SHALL mark an already-imported record Deleted at source, retain its stable identity, last acquired content and all retained versions, and record the source reason and the time Brief learned it. The provider deletion time SHALL be distinguished from the observation time when unavailable. A deletion for an unseen key SHALL NOT fabricate content. Retention SHALL NOT acquire missing bodies or attachments.

#### Scenario: Delete after acquisition

- **WHEN** a supported source proves deletion of an imported message containing text and a copied attachment
- **THEN** Brief retains the acquired text, last-known attachment facts and existing owned copy, marks it Deleted at source, and preserves existing citations

#### Scenario: No evidence or no previous body

- **WHEN** a source is offline, permission-denied, partial, disconnected or unable to detect deletions, or never supplied the deleted record's body
- **THEN** Brief does not invent a deletion or body and retains honest access and acquisition coverage

### Requirement: Source versions preserve exact historical evidence

Accepted content changes SHALL preserve immutable source-owned versions under the same record identity. Ask SHALL reference the version and exact sanitized representation it received, including snippet or whole coverage, source metadata and attachment facts; no Ask conversation SHALL own an independent readable source-body copy. Later edits, source deletion, Contact renaming, normalization changes and index rebuilds SHALL NOT rewrite earlier evidence. Search and new record reads SHALL use the latest retained acquired content, not each historical version as a separate result. Versions SHALL remain until explicit local deletion; no automatic history expiry SHALL discard them.

#### Scenario: Edited after an answer

- **WHEN** Ask used revision one and the source later provides revision two
- **THEN** the old citation inspects revision one's sent evidence while Search and a new Ask use revision two once indexed

#### Scenario: Different coverage on different branches

- **WHEN** two answers receive a snippet and whole representation of the same version
- **THEN** each retains its truthful sent coverage and branch authorization without substituting a later representation

### Requirement: Retained historical records remain discoverable

Deleted-at-source records SHALL remain available by default in Search and unfiltered new Ask record retrieval, clearly labelled Deleted at source. They SHALL retain the usual source/account/date/Contact/thread/media scopes and count once per record, with historical counts distinguishable from current activity. They SHALL NOT create active Inbox, Unread, Threads, Today or current source-card recognition evidence. Source-specific cancellation, exclusion and unheld-folder states SHALL remain distinct.

#### Scenario: New question after source deletion

- **WHEN** a query matches an already-retained provider-deleted message
- **THEN** Search and Ask can return its last acquired content with deletion provenance, without a provider request or active unread contribution

#### Scenario: Other restrictions remain authoritative

- **WHEN** the record is locally purged, belongs to a pending-deletion account, is an excluded vault note or is an unheld Outlook record without verified permanent deletion
- **THEN** retention does not bypass that restriction or relabel it as proven source deletion

### Requirement: Delete from Brief purges all source evidence versions

An explicit Delete from Brief SHALL identify one imported source/account/record, preview its scope and require confirmation. It SHALL purge all retained content versions, exact evidence representations, original imported payloads, Brief-owned attachment copies and disposable derivatives, plus record-bearing saved tool-result text across all Ask branches. Only content-free identifiers/status and suppression facts SHALL remain. Generated questions and answers, including quotations in answer prose, SHALL remain unchanged; citations SHALL state Deleted from Brief and expose no retained source content. Confirmation SHALL explain this boundary and that the original app is unchanged. Independent user drafts, external originals/exports/backups and past model requests are outside this record deletion's scope.

#### Scenario: One record used in several answers

- **WHEN** the user confirms Delete from Brief for a record used by multiple chats and branches
- **THEN** every retained source version and replayable evidence representation is removed, old citations show Deleted from Brief, generated answers stay readable, and unrelated records survive

#### Scenario: Cancel or stale confirmation

- **WHEN** confirmation is cancelled or the record changes after the preview
- **THEN** nothing is deleted and a changed record requires a refreshed preview

### Requirement: Local purge wins over late work and reimport

Deletion acceptance SHALL immediately fence record access, stale reads, acquisition publication, media grants, tool evidence capture and historical replay. Cleanup SHALL be bounded, durable and restartable, report pending or failed cleanup honestly and never report completion while owned retained data remains. A minimal stable source/account/native identity suppression SHALL prevent ordinary sync, Reimport, source restoration and reconnect from recreating an individually purged record or its versions. Deletion SHALL not write to the original app or introduce an MCP write tool.

#### Scenario: Purge during ingestion and Ask

- **WHEN** an acquisition page, search hit, attachment preparation or tool result finishes after deletion acceptance
- **THEN** it cannot expose, persist or reattach the purged source content

#### Scenario: Restart and repeated delivery

- **WHEN** cleanup is interrupted or a suppressed native key is delivered again
- **THEN** restart resumes cleanup, source progress advances without recreating the record, and unrelated records continue normally

### Requirement: Upgrade preserves available evidence without reconstruction

An upgrade SHALL preserve current acquired records and valid historical evidence, replace Ask-owned copies and source-bearing replay payloads with source-version references, and disclose incomplete conversion until bounded backfill completes. Existing evidence SHALL not be silently lost or declared whole when it was a snippet. Previously erased bodies/files SHALL not be refetched. Copies lacking account/version/deletion provenance SHALL remain explicitly legacy evidence for their existing citations, not fresh searchable deleted-at-source records. Delete from Brief SHALL still purge those copies and mark their citations.

#### Scenario: Legacy unavailable source

- **WHEN** a saved snippet outlives its account and its original revision cannot be verified
- **THEN** upgrade preserves labelled legacy evidence for that citation, invents neither a complete record nor deletion proof, and Delete from Brief removes all variants associated with its verified historical identity

#### Scenario: Interrupted conversion

- **WHEN** the app stops after some evidence is converted
- **THEN** restart resumes without duplicate versions, lost citations, acquisition or replay that restores purged data

### Requirement: Historical status is truthful in every context

Historical personal, work and ambiguous records SHALL follow the same local retention and selected Ask-backend rules. Tool results and answer presentation SHALL identify Deleted at source evidence. Local deletion SHALL prevent future source-evidence lookup/replay but SHALL NOT claim to erase preserved answer prose, past provider requests or external copies.

#### Scenario: Cloud Ask uses historical evidence

- **WHEN** the user explicitly asks using retained personal, work or ambiguous records with a selected cloud backend
- **THEN** only that existing backend receives permitted sanitized evidence with deletion provenance, and retention itself starts no cloud call

### Requirement: Confirmed access loss withholds retained evidence from new use

A source owner's confirmed loss of access to one record SHALL mark it Access lost, a lifecycle state distinct from Deleted at source and Deleted from Brief, advancing its lifecycle epoch and keeping its identity, metadata and every retained version. Only a source whose owner defines that confirmation (Google Drive, for files the account does not own) SHALL use it; a timeout, offline state, expired login, failed request or incomplete scan SHALL NOT. An Access lost record SHALL be excluded from Search, Contact-expanded retrieval, listings, counts and known-ID reads by Ask's tools, and its evidence SHALL be withheld from every later model request, including replay of earlier tool results in the same chat, with a content-free marker saying access was lost. Saved answers, citation previews, View saved copy and the record's detail SHALL keep showing retained evidence, labelled Access lost. Delete from Brief and account Delete SHALL purge it like any retained record; Keep SHALL keep it. A later authoritative report that the record is reachable SHALL return it to current without restoring text the source has since changed.

#### Scenario: Citation after access loss

- **WHEN** an answer cited a Drive file's text and the file then becomes Access lost
- **THEN** the citation opens the current retained detail labelled Access lost, View saved copy opens the exact text it used, and a follow-up question in that chat does not send that text to the backend

#### Scenario: Not deletion

- **WHEN** a record is Access lost
- **THEN** it is not labelled Deleted at source, is not available to new Search or Ask, and Delete from Brief still offers to purge it

#### Scenario: Failure is not access loss

- **WHEN** a check fails offline, with an expired login or with a timeout
- **THEN** no record changes lifecycle state

#### Scenario: Access returns

- **WHEN** the source later reports the record reachable
- **THEN** it becomes current with its newly reported metadata and its old citations keep their evidence
