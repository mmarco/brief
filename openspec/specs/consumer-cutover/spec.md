# Consumer Cutover Specification

## Purpose

Complete the SQLite consumer transition with safe profile handling, no QMD runtime dependency and explicit real-data release evidence.

## Requirements

### Requirement: Consumers run without QMD
Search, Ask, saved-source inspection, Contacts and Today SHALL operate without QMD, its model settings, workers, Markdown path joins or package. Brief SHALL contain no Brief generation, Brief reading, Topic or Group surface. Removing these MUST NOT acquire or remove shared Ollama models.

#### Scenario: QMD absent
- **WHEN** the application launches with no QMD package or cache
- **THEN** supported source-backed consumer flows work, and no QMD initialization, download or Brief generation occurs

#### Scenario: Contact page without Briefs
- **WHEN** the user opens a Contact
- **THEN** the page shows the Contact's identities, composition and interactions with no Brief card and no Brief request

### Requirement: Real-source acceptance is distinct from planning completion
Planning and isolated implementation SHALL proceed without waiting for full embedding coverage. Final consumer acceptance SHALL use independently selected real-source judgments for every available source, record per-source coverage and restore this increment's Search/Ask/Contacts/Today flows. Incomplete semantic relevance/performance gates SHALL remain open and SHALL prevent an unqualified completed semantic cutover claim. Missing sources, permission denials, empty corpora and skipped tests MUST NOT be reported as passed. Private queries, identifiers, text and credentials MUST NOT enter committed evidence.

#### Scenario: Real corpus has missing edge cases
- **WHEN** the real corpus has no work-tagged or canceled records
- **THEN** acceptance identifies that limitation and supplements it with test-only cases rather than altering original sources or inventing real evidence

#### Scenario: Nomic incomplete or relevance gate fails
- **WHEN** keyword flows pass while semantic coverage is incomplete or frozen judgments fail
- **THEN** the report records keyword evidence separately and does not waive semantic gates or block planning on a completion wait

#### Scenario: Fault and retention testing
- **WHEN** deletion, crash, reset or model-loss behavior is tested
- **THEN** the test uses an owned isolated profile and does not interrupt the user's running real-profile worker or shared model daemon
