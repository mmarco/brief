## MODIFIED Requirements

### Requirement: Primary navigation includes Priorities and Assistant

The desktop and compact sidebar SHALL list Priorities, Inbox, Knowledge and People. Inbox SHALL use the shared destination and unread count in inbox-filters. The current destination SHALL carry the 2px Rubric Red rule in the wide navigation. In the collapsed rail the current destination SHALL be a 40 CSS pixel square on Surface with a 1 CSS pixel Rule border and no red rule. Assistant SHALL be available in the top bar, including with the rail collapsed or the compact sheet dismissed. Settings SHALL remain accessible. Priorities, Ask and Content addresses, Search and Search-to-Ask actions SHALL remain reachable. The old `/today` address SHALL open Priorities. Debug SHALL remain reachable at its address and from Settings → Search.

#### Scenario: Sidebar at both widths
- **WHEN** a user opens the sidebar at a desktop or compact width
- **THEN** Priorities, Inbox, Knowledge and People appear in that order. Settings is reachable and Content is in Settings

#### Scenario: Current destination in the rail
- **WHEN** the left navigation is collapsed with the Inbox open, in light or dark appearance
- **THEN** the Inbox icon sits in a bordered square on Surface and the other rail icons have no border

#### Scenario: Debug from Settings
- **WHEN** the user opens Settings › Search and follows its debug link
- **THEN** the Debug page opens

#### Scenario: Unread count in the sidebar
- **WHEN** the source choice is All sources with the filters hidden, Gmail has 3 unread Inbox items, Messages has 2 and a third account is pending deletion with 4
- **THEN** the sidebar's Inbox shows 5, and reading one of them in the Inbox reader lowers it to 4 after the next count read

#### Scenario: Existing deep links
- **WHEN** the user opens `/`, `/today`, `/ask`, a saved Ask session URL or a Content link
- **THEN** the existing page or record remains usable, and Ask URLs show the requested Ask state without automatic submission

#### Scenario: Ordinary launch
- **WHEN** a fresh profile opens without a saved location
- **THEN** Priorities opens and the message conversation rail stays available

### Requirement: Consistent Manuscript visual roles

The five in-scope presentations SHALL share paper and white surfaces, ink primary controls, red brand/link accents, blue control hover states, navy synthesis accents and square general geometry. These presentations are Inbox, Today, People List, People Details and Ask. Search follows "Full-screen Search matches the persistent Search control". Their layouts SHALL follow the Brief 4 Manuscript Red compositions (2026-10-08). The Contact timeline, Ask rail and Thread rail SHALL follow the current Contact page canvas references in contact-conversation. The Contact details editor and name review SHALL keep their existing approved layouts.

Type, sizes, weights, casing and side rules SHALL follow docs/DESIGN.md wherever the two differ. Citation pills, conversation avatars and bubbles, attachment tiles and pills the user picks SHALL retain their documented radius exceptions. Each region SHALL have at most one Primary (ink-filled) button. Repeated row or app actions SHALL use the Secondary or Ghost button. Each material visual difference from the reference SHALL be recorded with its reason.

Text actions inside content SHALL use Rubric Red Text by default and SHALL underline on hover. A text action SHALL NOT look like a button.

**Contact page exception.** On People Details, text links and text-styled actions SHALL use Answer Blue instead of Rubric Red Text. This covers:

- the Contact details pane (Add to group, Attention rules, Attach identity…, Evidence, Link to an existing contact…);
- the reply box's channel menu;
- the conversation's Show more, Show less and Show email actions.

They SHALL use Press Blue on hover. docs/DESIGN.md SHALL record this exception and its reason before it ships.

**Chat exception.** Text actions in Chat thread cards, on the Chat pages and in chat records in the Inbox reader SHALL use Answer Blue, including on hover. The thread-card footer's Open discussion SHALL use Ink and SHALL turn Press Blue on hover. Links in outgoing iMessage and WhatsApp bubbles SHALL use the bubble's inverse ink. docs/DESIGN.md SHALL record this exception.

Every other page keeps red links and red text actions.

**Reply opener exception.** An eligible live conversation reader outside Inbox SHALL use the existing Press Blue fill at rest for its collapsed reply opener. Text and icons SHALL use contrasting existing ink tokens. This exception SHALL remain local to the reply tray. The shared Button and theme SHALL keep their existing defaults. An unavailable source SHALL retain its unavailable reason without an enabled blue reply action. Inbox SHALL instead use the outlined inline email actions and the source-specific message fields in inbox-conversations. docs/DESIGN.md SHALL record these scoped treatments before their stylesheet changes.

#### Scenario: Five reference-sized screens

- **WHEN** Inbox, Today, People List, People Details and Ask are viewed at 1440 by 900
- **THEN** each uses the shared visual roles and the reference's pane proportions, hierarchy and region order, with deliberate differences identified in the acceptance record

#### Scenario: One primary action per region

- **WHEN** a Google account in Settings lacks Calendar, Contacts and Drive access
- **THEN** each app row's Grant access is a Secondary compact button, and the brand's Add Google account remains the only Primary button on the page

#### Scenario: Contact page links are blue

- **WHEN** the user opens Contact details on a Contact page
- **THEN** Add to group, Attention rules and Attach identity… read in Answer Blue and turn Press Blue on hover, while the sidebar, Settings and Content keep Rubric Red Text links

#### Scenario: Contact conversation text actions are blue

- **WHEN** a Contact's conversation shows a truncated message with Show more
- **THEN** Show more reads in bold Answer Blue without a permanent underline, turns Press Blue with an underline on hover, and after activation reads Show less with the same treatment

#### Scenario: People group text actions stay red

- **WHEN** People List shows a group with more members than it lists
- **THEN** Show all N reads in small bold Rubric Red Text, has no button border, fill or minimum height, and underlines on hover

#### Scenario: Chat thread text actions stay blue

- **WHEN** a Chat thread card offers Show N more replies and Open discussion
- **THEN** Show N more replies reads in Answer Blue and stays Answer Blue on hover, and Open discussion reads in Ink and turns Press Blue on hover

#### Scenario: Local blue reply opener

- **WHEN** a live reader outside Inbox offers its collapsed reply action
- **THEN** that opener uses Press Blue with accessible contrast, while unrelated buttons retain their existing tokens and states

#### Scenario: Unavailable Apple Mail composition

- **WHEN** the held Apple Mail account cannot compose in Brief
- **THEN** its unavailable reason remains visible, and no enabled blue reply action or Send appears
