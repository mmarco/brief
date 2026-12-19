# account-modes Specification

## Purpose
Let the user look at the work accounts or the personal accounts alone, on every page, without a change to the stored data.

## Requirements

### Requirement: Each account has a kind
Each known account with a durable identity, including a connected account or an account with retained data, SHALL have a kind: Work, Personal or Both. Until the user sets a kind, Brief SHALL use a default: Work for Slack; Personal for iMessage, WhatsApp, Apple Notes and Apple Contacts; the vault's context for an Obsidian vault (Mixed reads as Both); Personal for an account whose key is an email address on a consumer mail domain; Work for an account whose key is an email address on another domain; Both for any other account. The user SHALL be able to set the kind of an account in Settings, and the choice SHALL be kept in the profile.

The selector SHALL be scoped to the named account and remain visible for all accounts in Settings, regardless of the active app mode. Each Apple account and device-scoped source account SHALL support all three choices. Different provider accounts and vaults SHALL keep independent choices. A multi-app identity SHALL apply one choice to its member account IDs as one logical save. A failed save SHALL restore the confirmed selection and identify the affected account. Conflicting historical member choices SHALL remain distinguishable until the user explicitly selects a kind.

#### Scenario: Defaults
- **WHEN** the profile has a Slack workspace, a WhatsApp account, a Gmail account on gmail.com and a Gmail account on a company domain, and the user has set no kind
- **THEN** the kinds are Work, Personal, Personal and Work

#### Scenario: The user sets a kind
- **WHEN** the user sets the gmail.com account to Both in Settings and restarts Brief
- **THEN** the account's kind is Both

#### Scenario: Same-brand accounts stay independent

- **WHEN** the user selects Both on one Apple account and Work on a second, then reopens Settings in Personal mode
- **THEN** both controls appear at the right of their own desktop account headers with their saved choices, and only the first of these accounts is eligible for Personal-mode records

#### Scenario: A grouped change fails

- **WHEN** a save for an account with several source memberships fails
- **THEN** all its previously confirmed classifications remain intact and the user can retry without affecting another account

### Requirement: The user chooses one mode for the app
Brief SHALL have one mode: All accounts, Work or Personal. The default SHALL be All accounts. The user SHALL choose the mode in the sidebar, and Brief SHALL keep it in the profile. Work SHALL show the accounts whose kind is Work or Both. Personal SHALL show the accounts whose kind is Personal or Both. All accounts SHALL show every account. A mode SHALL NOT change, delete, stop the sync of or stop the indexing of any record, and SHALL NOT filter by the stored context of a record.

#### Scenario: Restart
- **WHEN** the user chooses Work and restarts Brief
- **THEN** the mode is Work

#### Scenario: A thread stays whole
- **WHEN** the mode is Work and an email thread on a Work account has messages with personal and work contexts
- **THEN** every message of the thread shows

### Requirement: Every page that shows source records obeys the mode
Under Work or Personal, Brief SHALL show only records, conversations and counts from accounts in the mode on: Inbox lists in every view, Inbox counts and the sidebar unread count, priority groups and done rows, mark all read, the sidebar's Favorites and Recent conversations, Search results and tab counts, Contact history and its counts, and the records the Assistant's tools return. People SHALL list a Contact that has a source card or took part in a record from an account in the mode, or that has neither from any account. A change of mode SHALL update the open page without a restart.

#### Scenario: Inbox
- **WHEN** the mode is Personal and a Slack workspace (Work) has 5 unread messages
- **THEN** no Slack conversation shows in Inbox and the sidebar unread count does not include the 5

#### Scenario: Search and the Assistant
- **WHEN** the mode is Work and the user searches a word that is only in a WhatsApp message
- **THEN** Search shows no result for it, and an Assistant question about it gets no record from WhatsApp

#### Scenario: Mark all read
- **WHEN** the mode is Work and the user marks all as read
- **THEN** no message of a Personal account changes its read state

#### Scenario: Switch
- **WHEN** Inbox is open in All accounts and the user chooses Work
- **THEN** the list and the counts change to the Work accounts without a restart

### Requirement: Profile-level lists do not change with the mode
The Priorities page, the status of priority matching, the list of saved Assistant sessions and Settings SHALL be the same in every mode. Priority matching, sync and indexing SHALL cover every account in every mode.

#### Scenario: Priorities
- **WHEN** the user has 3 priorities and chooses Personal
- **THEN** the Priorities page shows the same 3 priorities
