# assistant-dock Specification

## Purpose
The Assistant dock is the Assistant column beside Search. This delta covers its adjustable width and how a citation in a dock answer looks, previews and opens.

## Requirements

### Requirement: The dock width is adjustable

The left border of the open Assistant dock SHALL be a resize handle at desktop widths. A drag of the handle to the left SHALL widen the dock, and a drag to the right SHALL narrow it. The Assistant header in the top bar SHALL keep the same width as the dock. The width SHALL stay between 300 and 720 CSS pixels and SHALL NOT exceed 55 percent of the window width. The dock SHALL open at 336 CSS pixels until the user sets a width.

The handle SHALL be a focusable separator with the accessible name "Resize Assistant" and SHALL report its current, minimum and maximum width. Left Arrow SHALL widen the dock by 16 CSS pixels and Right Arrow SHALL narrow it by 16 CSS pixels. Home SHALL set the minimum width and End SHALL set the maximum width. A double-click on the handle SHALL return the dock to 336 CSS pixels.

Brief SHALL keep the width on this device across collapse, navigation and relaunch. If the width cannot be saved, the width SHALL hold for the open window. A resize SHALL NOT change the address, the Back and Forward trail, the dock's chat, its draft or the host page's draft. At compact widths the dock takes the available width and SHALL show no handle.

#### Scenario: Drag the border

- **WHEN** the dock is open at 336 CSS pixels in a 1440 CSS pixel window and the user drags its left border 120 CSS pixels to the left
- **THEN** the dock and the Assistant header are 456 CSS pixels wide, the host page uses the remaining width, and the address and the drafts are unchanged

#### Scenario: Width limits

- **WHEN** the user drags the border past either limit
- **THEN** the dock stops at 300 CSS pixels or at the smaller of 720 CSS pixels and 55 percent of the window width

#### Scenario: Keyboard resize and reset

- **WHEN** the handle has focus and the user presses Left Arrow 2 times, and then double-clicks the handle
- **THEN** the dock widens by 32 CSS pixels, and then returns to 336 CSS pixels

#### Scenario: Width after relaunch

- **WHEN** the user sets a width, collapses the dock, relaunches Brief and opens the Assistant
- **THEN** the dock opens at the chosen width

#### Scenario: Compact window

- **WHEN** the window is 900 CSS pixels wide or narrower and the dock is open
- **THEN** the dock takes the available width and shows no resize handle

### Requirement: Dock answers show citations as the Assistant page does

An answer in the dock SHALL draw each authorized citation as the numbered citation pill that the Assistant page uses, with the same hover, focus and expanded treatment. A pill SHALL open the shared citation hover card on mouse hover and on keyboard focus, with the same keyboard, touch, dismissal and sizing rules as on the Assistant page. The card SHALL show only the saved copy that the answer holds. A citation whose record was Deleted from Brief SHALL show the Deleted from Brief card. A citation that the answer does not hold SHALL stay plain text. The answer text, tool activity and notes SHALL use the shared Ask components and styles. Showing a pill or its card SHALL make no live lookup, media grant, read mark or model request.

#### Scenario: Hover a citation in the dock

- **WHEN** a dock answer cites a held record and the user moves the mouse over the pill
- **THEN** the pill shows the hover treatment and the citation card opens with the saved source, title, excerpt and open action, and no request leaves Brief

#### Scenario: Keyboard preview

- **WHEN** the user moves focus to a pill in the dock and presses Down Arrow, and then Escape
- **THEN** focus enters the card at its title link, and Escape closes the card and returns focus to the pill

#### Scenario: Unauthorized citation

- **WHEN** a dock answer names a record that the model did not receive
- **THEN** the citation renders as plain text with no pill and no card

### Requirement: A dock citation opens the cited record beside the dock

Activation of a citation pill, of the card's title or open action, or of a link in the answer's Sources list SHALL open the cited record in the main area while the dock stays open with its chat, reading position and draft. The view SHALL use the shared live reader and the same authority checks as the Assistant page's citation reader. For a held message it SHALL show the native conversation at that exact message, scroll to it and apply the temporary target highlight. Other records SHALL show their source-specific detail. The view SHALL keep View saved copy.

Opening a citation SHALL extend the Back and Forward trail. Back and the reader's close control SHALL return to the screen that the user left, with its state. Reload SHALL show the same cited record. A record that is unavailable, purged or outside the chat's current branch SHALL show the existing notice for that state and SHALL NOT show another record. Opening a citation SHALL send no question and SHALL make no provider request. The Assistant page and a Contact's Ask pane SHALL keep their own citation destinations.

#### Scenario: Open a cited message from the dock

- **WHEN** Inbox is open with the dock beside it and the user clicks a citation of a held Messages reply
- **THEN** the main area shows that conversation scrolled to the reply with the temporary highlight, the dock stays open on the same answer, and its follow-up draft is unchanged

#### Scenario: Back from a cited record

- **WHEN** the user opened a citation from the dock while reading an Inbox conversation, and then uses Back or closes the reader
- **THEN** Inbox shows the same conversation and selection as before, and the dock is still open

#### Scenario: Record purged while open

- **WHEN** a cited record is open from the dock and the user accepts Delete from Brief for it in any window
- **THEN** the main area says that the source content is no longer in Brief, shows no saved-copy fallback, and the dock stays open

#### Scenario: Citation on the Assistant page

- **WHEN** the user opens the same chat on the Assistant page and clicks the same citation
- **THEN** the reader opens in the page's right pane as before
