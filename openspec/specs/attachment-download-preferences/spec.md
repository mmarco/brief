# Attachment download preferences

## Purpose

Let users control automatic message attachment transfers independently for each supported source on their device.

## Requirements

### Requirement: Configure automatic downloads by source

Settings SHALL offer Manual only and Under 5, 10, 25, 50 or 100 MB for Gmail, Outlook Mail, iCloud Mail, Slack, WhatsApp, Messages and Teams where supported. Apply the choice to all accounts of that source on the device. Default and reset to Under 25 MB. Show source limitations. Save immediately and report save failures.

#### Scenario: Change only Slack

- **WHEN** the user selects Under 50 MB for Slack and restarts
- **THEN** both Slack workspaces retain the choice and other sources keep their previous choices
- **AND** a failed save restores the committed value with a retry action

### Requirement: Enforce the limit before automatic transfer

Each source SHALL apply the committed limit to new imports and queued automatic work before dispatch. Require a known nonnegative size strictly below the threshold in decimal bytes. Manual only SHALL prevent automatic transfers. Explicit Download SHALL remain available where authorized. Source restrictions and actual byte limits SHALL still apply.

#### Scenario: Enforce boundaries

- **WHEN** the limit is Under 10 MB
- **THEN** an eligible 9,999,999-byte file qualifies and a 10,000,000-byte file or unknown size requires manual download
- **AND** unread iCloud Mail, cloud references, unavailable media and disconnected accounts retain their restrictions

#### Scenario: Change the limit with existing files

- **WHEN** the user changes a limit or resets defaults
- **THEN** retain local copies, let authorized in-flight work finish and recheck waiting automatic jobs
- **AND** do not schedule a historical backfill, retry a failure or interrupt an explicit request solely because the setting changed
