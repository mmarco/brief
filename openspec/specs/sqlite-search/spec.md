# SQLite search Specification

## Purpose

Retrieve committed independent source records locally by text and identifiers, with truthful coverage and rebuildable search state validated against real imports.

## Requirements

### Requirement: Incremental verification surface
Development builds SHALL expose lexical, semantic and hybrid requests to the search engine, per-account indexing and embedding status, and Rebuild index, through a bounded preview that uses the same retrieval API as production Search and Ask. Each preview hit SHALL show which way it matched (lexical, semantic or both) and its fused score. Content hits SHALL navigate to source details and card hits to their source-card views. Model Settings SHALL describe its effect on Search and Ask and its independence from Today and Contact association readiness. The verification controls MUST NOT be exposed as unrestricted SQL or arbitrary filesystem operations.

#### Scenario: Inspect a real hit
- **WHEN** a developer selects a result in the preview
- **THEN** the existing source detail opens for that stable ID with its source/account context, and source cards are not routed to canonical Contact pages

#### Scenario: Compare retrieval modes
- **WHEN** a developer switches between lexical, semantic and hybrid in the preview
- **THEN** the preview shows the matched-by value and fused score of each hit and the per-account indexing and embedding counts, using the same eligibility as production Search and Ask

### Requirement: Real-source acceptance and isolation
Acceptance SHALL include real read-only acquisition and keyword retrieval for every supported source with a nonempty available corpus, using an owned isolated profile and the existing signed Brief-Dev bundle through LaunchServices by default. With explicit user authorization, read-only retrieval/detail evidence from the normal profile SHALL be accepted after additive migration, derived indexing and ordinary enabled-source resume; destructive lifecycle and fault tests SHALL remain isolated. The run SHALL report each source as passed, unavailable, denied, empty, failed or not-run; missing sources MUST NOT count as passed. Unit fixtures SHALL supplement, never substitute for, this evidence. No normal-profile reset/deletion, original-source mutation, credential export, corpus upload or automatic grant change is permitted.

#### Scenario: Real record judgments
- **WHEN** records are imported from the actual providers/stores
- **THEN** expected IDs and queries are chosen from independent source inspection before retrieval, and the run checks text, metadata, identifiers, navigation, coverage and rebuild preservation against those expectations

#### Scenario: Missing permission or Google consent
- **WHEN** a source cannot be read because access is denied or consent is incomplete
- **THEN** the run records that source as incomplete and never substitutes synthetic records or labels it a successful empty import

#### Scenario: Private evidence
- **WHEN** real-data validation completes or fails
- **THEN** committed evidence contains only aggregate counts, timings, runtime identity and redacted failure codes; source text, query strings, identifiers, credentials, screenshots and traces containing personal data are not committed or printed in shared logs

### Requirement: Real semantic acceptance evidence
Acceptance SHALL verify Nomic Embed Text v1.5 with real on-device inference through the production retrieval worker. It SHALL use independently authored, versioned relevance judgments that cover all eight source shapes. Each predeclared must-find judgment SHALL retrieve an accepted record in the top five of hybrid results, and misses SHALL be reported without adapting judgments to measured output. Evidence SHALL include cold and warm query latency for Search, time to index the reference profile, storage, memory, and actual Electron extension loading. Missing models, sources or permissions SHALL remain explicit incomplete evidence.

#### Scenario: Runtime and quality evidence
- **WHEN** the engine is evaluated with Nomic
- **THEN** the report records artifact identity, chunking constants, dimensions, runtime/hardware, corpus and judgment versions, quality results, and timing/storage measurements

#### Scenario: Denied source or unavailable model
- **WHEN** a source is denied/empty or Nomic cannot run
- **THEN** that stage is recorded as denied, empty or unavailable rather than passing through substitute data or another model

#### Scenario: Private real-data validation
- **WHEN** real source records are used under applicable authorization
- **THEN** destructive/fault tests use owned isolated profiles and committed evidence contains aggregates and redacted errors without private source text, queries, identifiers, credentials, screenshots or traces
