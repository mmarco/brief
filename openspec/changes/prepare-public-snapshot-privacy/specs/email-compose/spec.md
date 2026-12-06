# Spec Delta

## ADDED Requirements

### Requirement: Development-only Apple Mail QA destination

Brief SHALL require one explicit, independently configured local recipient for a real Apple Mail QA send. The per-run authorization and outgoing To address SHALL both match that recipient. Brief SHALL retain the existing profile, account, sender, empty Cc and Bcc, and explicit-send checks.

#### Scenario: Missing or conflicting destination

- **WHEN** the local recipient is missing, malformed, ambiguous or differs from the manifest or outgoing address
- **THEN** Brief refuses QA dispatch before any provider write.

#### Scenario: Authorized isolated development run

- **WHEN** the single recipient matches both inputs and all other QA checks pass
- **THEN** the QA guard permits the existing explicit dispatch path.

#### Scenario: Packaged application

- **WHEN** a packaged application receives the development-only setting
- **THEN** the setting cannot enable native Mail QA authorization.
