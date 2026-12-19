# browser-feature-tabs Specification

## Purpose

Keep enabled browser features available on independent pages while preserving account identity and provider restrictions.

## Requirements

### Requirement: Keep one persistent tab per enabled group of operations
Brief SHALL keep a dedicated hidden tab for each enabled group of browser operations of each eligible account and a separate verification tab only while checking an identity. Except for verification and file rotation, Brief SHALL retain each tab between operations in its one private Chrome profile.

#### Scenario: Finish an identity check
- **WHEN** a check finishes or is cancelled
- **THEN** Brief closes only its verification tab and opens a new one for the next check

#### Scenario: Rotate download targets
- **WHEN** a browser file tab completes its tenth download operation
- **THEN** Brief replaces that target between operations without interrupting a transfer or a sibling tab
- **AND** startup and duplicate releases do not count

#### Scenario: Reuse a verified mail page
- **WHEN** consecutive Gmail or Outlook downloads use the same page for the same account
- **THEN** Brief reuses the verified session with the current operation's request controls
- **AND** it discards stale state on cancellation, navigation, identity change or page loss

#### Scenario: Start and remain idle
- **WHEN** Brief starts with enabled connected accounts
- **THEN** it opens their eligible non-verification tabs without waiting for the first operation and retains them after work finishes
- **AND** it opens no feature tabs for disabled services, local-only sources or disconnected accounts

#### Scenario: Independent services and features
- **WHEN** Teams history runs while the same Microsoft account checks identity, imports Outlook mail and downloads Outlook files
- **THEN** all four operations use distinct targets and each can make progress without another operation yielding its page
- **AND** a permitted Teams action uses its own target and cannot navigate the history tab

#### Scenario: Other accounts and providers
- **WHEN** Google, Apple, Slack or WhatsApp services perform supported imports, downloads, foreground reads or actions
- **THEN** each group uses its own target and cannot navigate a sibling target or reuse another account's target
- **AND** repeated work for one feature reuses that target until retirement without multiplying tabs

#### Scenario: Actions share one tab within a service
- **WHEN** an account uses Outlook and Teams
- **THEN** during the check Brief uses six tabs for verification, Outlook sync, Outlook files, Outlook actions, Teams history and Teams actions
- **AND** draft, send and star use the Outlook action tab in sequence
- **AND** send, edit and delete use the Teams action tab in sequence
- **AND** each supported service on other providers also shares its action tab within that service and account
- **AND** each request keeps its own permission, generation and dispatch checks

### Requirement: Protect shared sessions during parallel work
Brief SHALL enforce identity, operation permissions, exclusivity where required, provider limits and cooldowns across tabs. A dedicated tab SHALL NOT authorize a provider action.

#### Scenario: Shared request limit
- **WHEN** one service has more pages to import and the provider permits only one request at a time
- **THEN** other eligible features get a turn between requests without evicting the importing page
- **AND** a provider delay applies to every affected target until it expires

#### Scenario: Provider refuses parallel use or selects another identity
- **WHEN** the provider cannot maintain an independent page with the expected identity
- **THEN** Brief blocks the unsafe operation and reports the affected feature
- **AND** it neither takes over another page nor retries sign-in automatically

#### Scenario: Action loses confirmation
- **WHEN** a write loses its page after dispatch
- **THEN** the existing attempt owner retains the uncertain outcome and page recovery never repeats the action

### Requirement: Retire and recover targets safely
Brief SHALL release only the affected targets on feature or account changes and revoke obsolete grants. Brief SHALL relinquish the hidden browser for exclusive visible sign-in, repair and shutdown.

#### Scenario: Disable, reconnect or replace
- **WHEN** a user disables a feature or replaces its account
- **THEN** Brief closes obsolete targets, rejects late results and preserves unrelated targets

#### Scenario: Target fails
- **WHEN** one tab closes unexpectedly
- **THEN** Brief recreates only that eligible tab with bounded backoff and rechecks its identity before use

#### Scenario: Exclusive access
- **WHEN** visible sign-in or repair needs the profile
- **THEN** Brief stops hidden work at safe boundaries and releases the profile before opening the visible window
- **AND** after the window closes Brief restores only eligible targets and respects new account generations

#### Scenario: No remaining work
- **WHEN** Brief quits or no eligible feature, check or protected operation remains
- **THEN** it closes the hidden browser without affecting the user's own browser
