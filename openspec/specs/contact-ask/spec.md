# contact-ask Specification

## Purpose

Lets the user ask Ask about one Contact from that Contact's page. The answers are kept as ordinary saved Ask sessions linked to the Contact, focused on that person without limiting what Ask can read.

## Requirements

### Requirement: A Contact's page has an Ask pane
The Contact page's rail SHALL show "Ask about <first name>" by default (contact-conversation); a Contact without an approved or user-given name SHALL show "Ask about this contact". The heading SHALL sit over a rule, with New question and Open in Ask beside it on its line. The pane SHALL hold the Contact's latest linked saved Ask session, with:
- its question and answer turns, each question set apart in its own dark block carrying "You · <time>";
- the Ask question box pinned at the bottom under a full-width rule, with the placeholder "Ask about <name>…" (the Contact's stored identifier when it has no name).

When the Contact has no linked session, the pane SHALL show the heading and the question box, with no explanatory paragraphs. The pane SHALL NOT carry Ask's note that the Chat source and account do not limit it, which applies to the Ask page only.

Answers in the pane SHALL keep Ask's existing behavior:
- streaming that follows the newest turn until the user scrolls away, with Stop;
- Markdown with validated citations;
- a line after the answer text saying which records were read per source, for example "Read 4 Gmail messages · 1 Slack message", followed by Ask's Tool activity disclosure (ask-chats);
- each citation's saved copy, viewable with View saved copy;
- branches, Regenerate and Copy.

Each answer in the pane SHALL start at the pane's content edge. It SHALL have no "Brief" label, no left rule and no indent, for the first answer and every later answer, for a named and an unnamed Contact. Regenerate and Copy SHALL be compact controls on the answer's last line. The pane SHALL NOT repeat the answering model on each answer, because the question box names the model.

The question box SHALL keep its existing rules: Enter sends, Shift+Enter inserts a new line, ⌘↵ sends, and nothing sends during an input-method composition. It SHALL name the model that will answer and offer the "About this model" information of ask-backends, the same as the Ask page's box.

Activating a citation SHALL open the cited thread in the pane, in place of the turns, with Close returning to them. The pane SHALL offer *Open in Ask*, which opens the same saved Ask session at `/ask/:chatId`, and *New question*, which starts a new linked session.

#### Scenario: First question about a Contact
- **WHEN** the user opens Jonas Berg's page, which has no linked session, types "What did Jonas and I agree about the designer loop?" and presses Enter
- **THEN** a new saved Ask session linked to Jonas is created, the question and the streamed answer appear in the pane with its citations and Sources, and the page stays on Jonas's Contact page

#### Scenario: Empty pane
- **WHEN** the user opens a Contact with no linked session
- **THEN** the pane shows "Ask about <first name>" over its rule and the question box with its model name and information button, and no paragraph explaining what Ask reads

#### Scenario: Returning to the Contact
- **WHEN** the user leaves Jonas's page and opens it again the next day
- **THEN** the pane shows Jonas's latest linked session with its turns, opened at the newest turn

#### Scenario: Follow-up continues the session
- **WHEN** the pane shows a linked session and the user asks a follow-up
- **THEN** the follow-up continues the displayed branch of that session, and its saved source copies accumulate

#### Scenario: New question
- **WHEN** the user activates New question in the pane and asks something
- **THEN** a second linked session starts, the pane shows it, and the earlier one stays in the Brief list

#### Scenario: Open the full session
- **WHEN** the user activates Open in Ask
- **THEN** `/ask/:chatId` opens on the same session with its turns, branch and Sources, and Back returns to the Contact page

#### Scenario: Citation opens the thread in the pane
- **WHEN** the user activates a Gmail citation in an answer in the pane
- **THEN** the cited thread opens in the pane anchored at the cited message, and Close returns to the answer with its reading position

#### Scenario: Answer controls stay compact
- **WHEN** an answer finishes in the pane
- **THEN** its Copy and Regenerate are compact controls on its last line, and no model or tier line follows it

#### Scenario: Quiet answers in the pane
- **WHEN** the pane of an unnamed Contact shows a session with two answers
- **THEN** neither answer has a "Brief" label, a left rule or an indent, and each answer's text starts at the same edge as the pane's heading

#### Scenario: The Ask page keeps its answer frame
- **WHEN** the user activates Open in Ask on that session
- **THEN** the Ask page shows the answers with its "Brief" label, its left rule and its indent, unchanged

### Requirement: Ask from a Contact is focused, not restricted
A session linked to a Contact SHALL give Ask, with each question that has no explicit Contact mention, a focus naming the Contact's current name and identities, resolved when the question runs. The focus SHALL be presented to the model as data, not instructions.

The focus SHALL NOT restrict any tool. Ask SHALL still read every connected source its tools authorize, including records that do not involve the Contact.

The focus SHALL NOT be stored in the question text or in the saved question's context. A later rename, merge or split SHALL change the focus of later questions only, never earlier answers.

#### Scenario: A question beyond the Contact's records
- **WHEN** the user asks Jonas's pane "What's in the Q3 plan doc Jonas mentioned?" and the doc is a Google Drive file no message from Jonas includes
- **THEN** Ask can find and read the file, and the answer cites it

#### Scenario: Renamed Contact
- **WHEN** the user renames the Contact from "J. Berg" to "Jonas Berg" between two questions in the same session
- **THEN** the second question's focus names "Jonas Berg", and the first answer is unchanged

#### Scenario: An explicit mention replaces the linked focus

- **WHEN** the active question selects an @Contact in a linked chat
- **THEN** Ask sends the selected Contact ID and readable name and omits the automatic linked focus for this request

### Requirement: Contact links follow the Contact
A linked session SHALL follow its Contact through the user's decisions:
- **Merge:** when the Contact is merged into another, the session SHALL be linked to the surviving Contact. Its pane SHALL list it among that Contact's sessions by last activity.
- **Split:** when identities are split away, the session SHALL stay with the Contact that keeps the original id.
- **Reset details:** the session SHALL stay linked.
- **Delete contact:** the session SHALL remain a saved Ask session with its turns and evidence, with no Contact link, and the Brief list SHALL keep its opening question.

Deleting a saved Ask session SHALL remove its link and nothing about the Contact.

#### Scenario: Merge keeps the session
- **WHEN** the user asked about "Jonas (Slack)" and then merges that Contact into "Jonas Berg"
- **THEN** Jonas Berg's pane and the Brief list can open that session. The session keeps its turns and evidence

#### Scenario: Deleted Contact
- **WHEN** the user deletes a Contact they created that had a linked session
- **THEN** the session stays in the Brief list under its opening question and opens at `/ask/:chatId` with its turns

### Requirement: The Ask pane states the truth when Ask cannot run
When the selected cloud backend has no key, the pane SHALL show its saved turns and the configuration guidance of ask-backends. It SHALL accept typing and SHALL NOT send; a refused send SHALL keep the typed text and create no session or link.

A failed send SHALL show the error and keep the typed text. While the Contact's data is loading or a Contact decision is pending, the pane SHALL keep its turns readable and SHALL hold sending until the decision settles.

#### Scenario: No key for the cloud backend
- **WHEN** the selected backend is Claude with no key, and the user types a question in a Contact's pane and presses Enter
- **THEN** nothing is sent, no saved Ask session or link is created, the text stays in the box, and the box shows the configuration guidance

#### Scenario: Pending merge
- **WHEN** a merge involving the Contact is still regrouping and the user presses Enter in the pane
- **THEN** the question waits, stays in the box, and sends only on a further Enter once the regrouping finishes

### Requirement: Navigation keeps the pane's work
Leaving and returning to a Contact page through Back or Forward SHALL restore the pane's unsent question, the shown session and its reading position, without sending, regenerating, stopping or replaying a branch action. An answer that streams while the user is elsewhere SHALL continue in main and SHALL show its current state on return. Switching the rail to Contact details or a Slack or email thread and back SHALL keep the same state. While Thread is visible, Ask SHALL be out of the keyboard order and accessibility tree. An active stream SHALL continue through the same session.

#### Scenario: Back with an unsent question
- **WHEN** the user types a question in Jonas's pane without sending, opens a record from the conversation and presses Back
- **THEN** the pane shows the same session with the unsent question, and nothing is sent

#### Scenario: Leaving during a stream
- **WHEN** an answer is streaming in the pane and the user opens Inbox, then returns to Jonas's page
- **THEN** the answer shows its current saved or live state, and no second request is made

#### Scenario: Ask is restored after closing Thread
- **WHEN** the user opens and closes a Slack or email thread while Ask has a draft, a reading position or an active answer
- **THEN** Ask restores the same work and shows the current stream state without starting, stopping or replaying a request.
