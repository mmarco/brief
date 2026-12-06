## ADDED Requirements

### Requirement: Eight non-Apple sources retain current behavior

Windows SHALL provide all currently implemented Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp and Obsidian behavior, including their existing supported composition/sending, files, recovery, retention and account rules. Deferred capabilities SHALL remain deferred. Missing helper/model/media resources SHALL prevent declaring full parity.

#### Scenario: Messaging imports work but supported Send does not

- **WHEN** a Windows build can read Slack or WhatsApp history but cannot perform an existing supported send/recovery flow
- **THEN** that source's parity acceptance remains incomplete


### Requirement: Local media and model parity

Windows SHALL retain bounded local reader media, complete pinned PDF.js/fonts, required native/conversion formats, no-network media processing and grant/revocation semantics. Search SHALL retain actual vector queries, and Ask SHALL retain all existing backends, including a proven compatible user-run Windows local server/model. Setup SHALL not implicitly install or start models. An unavailable ARM64 local model/runtime SHALL remain a named acceptance blocker, not silently change routing/defaults.

#### Scenario: Record purged during conversion

- **WHEN** Delete from Brief revokes a Windows reader resource during conversion
- **THEN** grants/PDF windows and owned conversion work close under existing ownership, and late results cannot recreate media


### Requirement: Evidence-based cross-platform completion

Completion SHALL require the repository's check/unit/E2E gates on Windows ARM64 and affected macOS regressions, exact source/model/media acceptance and the Ask tool surface review. Fixture passes SHALL not substitute for unperformed live checks. The port SHALL preserve macOS dev bundle identity, profile guards, reader lane isolation, stored source/evidence lifecycle and documented source limits.

#### Scenario: Required live check unavailable

- **WHEN** account access, a linking action, a required helper or exact send authorization is unavailable
- **THEN** the corresponding acceptance remains outstanding and full parity is not claimed
