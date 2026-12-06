## Purpose

Give people access to the same Assistant conversation, saved chats and relevant local records alongside whichever Brief screen they are using.

## ADDED Requirements

### Requirement: Assistant opens in a reserved column beside Search

The top bar SHALL expose one keyboard-accessible, ink-filled Assistant button immediately after Search in the closed state. On open the top bar SHALL show a tinted Assistant header spanning the right column. The dock body SHALL start below it, with History or Back, New chat and Close (X). Its expanded content SHALL have no redundant Assistant, Chat history, suggestions heading or eyebrow. Close SHALL return focus to the originating control. The host, dock transcript and editors SHALL have independent scrolling. At a compact width or high zoom where both working regions cannot fit, one accessible detail view SHALL fill the available space and closing SHALL restore the host and focus.

#### Scenario: Open while replying
- **WHEN** the user opens Assistant while editing a reply
- **THEN** the list selection, reading anchor, draft identity, text and pending operations survive the change in width, and both composer toolbars remain reachable

#### Scenario: Close and resume
- **WHEN** a user closes the dock on a saved question and reopens it on another screen in the same window
- **THEN** the same chat, branch, answer, follow-up draft and selected context reappear, with no question automatically submitted

### Requirement: Dock history and first questions share one conversation surface

The dock SHALL resume the current session when available. A fresh dock SHALL offer the first-question composer. New chat SHALL prepare a clean first question and preserve earlier saved sessions. History SHALL replace the transcript inside the dock with a labelled inline search and a compact most-recent-first list of opening questions and last-activity times. Search SHALL filter local saved sessions, including Contact-linked sessions, across saved pages. Back SHALL restore the previous conversation or unsent question. Preserve access to saved session management and distinguish loading, empty, no matches and read failure.

#### Scenario: Resume a different chat
- **WHEN** the user searches History, selects a match and then opens History again
- **THEN** the selected chat shows its persisted turns, citations and branch, History retains its search position, and the underlying channel and its draft retain their state

#### Scenario: Pick a suggestion
- **WHEN** a new question opens in Inbox or on a meeting detail
- **THEN** actionable suggestions use that screen’s available facts, such as threads waiting for a reply or meeting decisions and follow-ups. Selecting one fills an editable question and focuses it. Only explicit submission sends it.

### Requirement: The question composer has removable record context

The + inside the composer SHALL open an anchored searchable popover listing eligible local records with their titles and types. The popover SHALL layer above the input without moving the transcript, suggestions, host or caret. The user SHALL be able to select multiple distinct items. Selected items SHALL appear above the input as chips with individually labelled Remove controls on hover or keyboard focus. Chips and picker results SHALL be operable by keyboard. Escape SHALL dismiss the innermost popup and restore focus. Invalid, purged or inaccessible selections SHALL remain identifiable for correction and SHALL contribute no content to a submission.

#### Scenario: Edit context without losing a draft
- **WHEN** a user adds a meeting and a note, reopens the picker and removes the note
- **THEN** the composer retains its text and meeting, the chat keeps its reading position and the open email draft keeps its own text and target

#### Scenario: Submit with changing record availability
- **WHEN** an attached record becomes inaccessible between selection and submit
- **THEN** Brief identifies the unavailable item and lets the user remove it and submit the remaining selections. Main validates the actual evidence at use time. Saved or retried turns cannot recover purged content.

#### Scenario: Context belongs to a question
- **WHEN** a question is sent and the user later changes the selections for a follow-up
- **THEN** the submitted turn retains its original context identities under evidence lifecycle rules, and the next turn uses the explicit selections visible when submitted

### Requirement: Each desktop reference meets the visual threshold

The implementation SHALL match the six dated right-of-Search exports in the reference inventory. Each full capture and each listed control region SHALL reach at least 95% pixel agreement under the fixed comparison contract. Independent semantic and interaction checks SHALL pass for mail actions, height-limited editor growth, closed and open Assistant, suggestions, picker, resumed chat, History, channel messaging and thread replies.

#### Scenario: A single surface misses the target
- **WHEN** any full frame or listed region scores below 95% before rounding, or an expected action is absent or targets the wrong record
- **THEN** the implementation fails acceptance even if all other frames pass. The evidence identifies the frame, region, measured score and observed difference.
