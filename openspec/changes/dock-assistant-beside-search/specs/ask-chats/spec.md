## MODIFIED Requirements

### Requirement: Ask is always available
Ask SHALL remain available through every `/ask` route, the Search handoff, saved Ask sessions, existing Ask draft links and the Ask pane of a Contact's page (contact-ask). The global Assistant control beside Search SHALL open the shared Ask session in a dock over the current navigation state. The workspace SHALL include Contact-linked sessions. A routed Ask entry SHALL retain the requested chat, draft, branch or source. Opening the dock from a host SHALL retain that host as the active destination.

There SHALL be no setting, preference or environment variable that disables Ask. Ask's Settings entry (backend, models, instructions) SHALL always be shown. Main SHALL answer every Ask request; nothing SHALL refuse one as disabled. A refusal because the selected backend is not configured (ask-backends) is not a disabled Ask: the page, its saved sessions, the Contact page's Ask pane and its Settings entry stay available.

Brief conversations SHALL be ordinary app-wide Ask sessions, never implicitly scoped by Chat source/account selection and never a reintroduced Brief card or worker. A Contact-linked session SHALL be focused on its Contact only by the explicit, visible focus contact-ask describes, never by a tool restriction. The Ask page and the Contact page's Ask pane SHALL state that Ask reads every connected source and that the Chat source or account selection does not limit it. That statement SHALL be shown on a new and on a saved session and SHALL NOT change with the Chat selection.

#### Scenario: Fresh profile
- **WHEN** Brief opens a new profile
- **THEN** the first opening of Assistant offers the first-question composer and History has no sessions

#### Scenario: Profile that had Ask off
- **WHEN** Brief opens a profile saved by an earlier version with Ask switched off
- **THEN** saved Ask sessions remain accessible from Brief. The retired Ask switch is ignored

#### Scenario: No switch in Settings
- **WHEN** the user opens Settings
- **THEN** there is no Ask on/off switch, and the Ask backend, model and instructions are shown

#### Scenario: Existing Ask entry points
- **WHEN** the user opens a saved Ask session, follows an Ask draft link, chooses Ask from full-screen Search, presses ⌘↵ in the Search dropdown or asks from a Contact's page
- **THEN** the corresponding Ask page, pane or explicit submission works under its existing rules, and needs no dedicated sidebar Ask link

#### Scenario: Contact-linked session in the Brief rail
- **WHEN** the user asked about Jonas Berg from his Contact page and later opens Assistant
- **THEN** History shows that session by its opening question. Opening it resumes the complete session in the dock. Its existing `/ask/:chatId` address also opens it

#### Scenario: App-wide Brief conversation
- **WHEN** Slack is the only selected Chat source and the user starts a Brief conversation
- **THEN** Ask retains access to every source its existing tools authorize, with unchanged backend choice, disclosure, streaming, branches and frozen evidence

#### Scenario: Scope is stated
- **WHEN** Chat is filtered to one Messages account and the user opens New conversation, a saved Ask session or a Contact's Ask pane
- **THEN** each says Ask reads every connected source and is not limited by the Chat selection, and the same words appear with no Chat filter

#### Scenario: Unconfigured backend is not a disabled Ask
- **WHEN** the selected cloud backend has no key and the user opens `/ask`, a saved session, a Contact's Ask pane or Ask settings
- **THEN** each opens normally with its saved content, and only sending is unavailable with the configuration guidance

### Requirement: Brief lists saved Ask sessions beside their conversation

The directly routed desktop Ask workspace SHALL retain its saved-session list. The global Assistant dock SHALL instead use its in-pane History view defined in assistant-dock. The list SHALL sort by last activity and group sessions by date. Each row SHALL show the opening question and a plain-text excerpt of the latest completed answer on the active branch. Both lines SHALL truncate independently. Contact-linked sessions SHALL use the same presentation. Existing status and delete actions SHALL remain reachable.

#### Scenario: Open a saved session
- **WHEN** the user selects a saved session in the directly routed list
- **THEN** Brief opens it at `/ask/:chatId` and retains the list position

#### Scenario: Active branch changes
- **WHEN** the active saved branch changes or an answer completes
- **THEN** the preview refreshes from the current branch

### Requirement: Assistant opens a first-question composer

In the directly routed workspace with no selection, the reader SHALL explain that Ask uses connected records and links to evidence. Use the existing Ask Composer and an example placeholder. A ready Ask button SHALL use Ink with Press Blue hover. An empty activation SHALL focus the question field without sending. New conversation SHALL open a fresh composer when sessions exist. The global dock SHALL use assistant-dock for the initial, resumed and History states.

#### Scenario: The saved history read has no results
- **WHEN** the saved list loads successfully with no sessions
- **THEN** the list shows “No saved questions yet.” and the question composer opens
- **AND** a loading or failed read shows its own status and retry when available

#### Scenario: Open Assistant on a compact window
- **WHEN** the directly routed compact workspace has saved sessions
- **THEN** the saved list opens first and the user opens one conversation or the first-question composer at a time
