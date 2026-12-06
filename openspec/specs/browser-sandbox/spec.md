# Browser sandbox specification

## Purpose

Let visitors explore Brief in a self-hosted browser sandbox with connected fictional records and traceable sample answers.

## Requirements

### Requirement: Independent static workspace

The sandbox SHALL run from static assets under a configurable base path. It SHALL open with a populated fictional workspace and require no desktop installation, credentials, device permissions or application server.

#### Scenario: Open and revisit a record

- **WHEN** a visitor opens a record in a sandbox hosted under a subdirectory and reloads its reachable URL
- **THEN** the host serves the sandbox and the browser resolves the fixture destination

#### Scenario: Private edits and reset

- **WHEN** a visitor edits a fixture, reloads the tab and resets the workspace
- **THEN** the edit survives reload if session storage is available
- **AND** reset restores the baseline without changing another visitor’s workspace

### Requirement: Demonstrable feature coverage

The sandbox SHALL provide an interactive fixture scenario for each shipped user-facing feature, including platform-specific actions. Each scenario SHALL reproduce its visible outcome and preserve source-specific eligibility. Simulations SHALL identify external effects and operate only on fixture state.

#### Scenario: Explore connected sources

- **WHEN** a visitor searches for the launch, opens a matching message, follows its sender and inspects the related meeting
- **THEN** each view identifies the corresponding fixture record, participant and account

#### Scenario: Try an external action

- **WHEN** a visitor sends a fixture message through an eligible account
- **THEN** the interface identifies the simulation and shows the result in the relevant local views
- **AND** the browser sends no message or visitor data to a provider or host

#### Scenario: Recover from a denied connection

- **WHEN** a visitor selects a fixture permission denial during account setup
- **THEN** the account shows the denied state and the visitor can retry the simulated connection

### Requirement: Sample Ask answers with record-level evidence

The sandbox SHALL offer several prepared questions with evidence-backed answers. Each citation SHALL identify and open its exact accessible fixture record using Brief’s citation interactions. The sandbox SHALL present unsupported questions as outside the sample set.

#### Scenario: Inspect the evidence

- **WHEN** a visitor opens a sample answer about the Q3 pricing decision and activates its email or chat citation
- **THEN** the reader shows the cited message in the correct account and thread
- **AND** the visitor can return to the answer and inspect its other evidence

#### Scenario: Ask about priorities, subjects and Contacts

- **WHEN** a visitor chooses a question about priorities, a subject, a Contact, or the Contact’s part in a priority or subject
- **THEN** the answer cites the relevant records across available communication channels
- **AND** a question in a Contact’s workspace only cites records involving that Contact

#### Scenario: Delete a cited fixture

- **WHEN** a visitor deletes a cited record from Brief in the sandbox
- **THEN** its saved citation shows the deleted state and withholds the purged evidence
- **AND** reset restores the baseline question and its working citation

#### Scenario: Enter a new question

- **WHEN** a visitor enters a question outside the prepared set
- **THEN** the sandbox offers supported sample questions and makes no model request
