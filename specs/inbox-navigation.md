# Inbox navigation test plan

Seed: `e2e/qa-real-agent-seed.spec.ts` (Brief on a run clone of the frozen personal fixture).
Spec: `e2e/personal-inbox-navigation.spec.ts`, project `personal`
(`BRIEF_PERSONAL_TESTS=1 npx playwright test --project=personal`).

Explored on 2026-12-16 and again on 2026-12-17 with the planner tools of Playwright's test server
(`npx playwright run-test-mcp-server`, `planner_setup_page` on the seed in the project `real`). The 2026-12-17 run
used a development build with development switches (`BRIEF_BUILD_DEV_SWITCHES=1`) in stock Electron. The fixture is
anonymized and differs for each contributor, so no scenario names a person, a subject or a count. Each expectation
comes from the page at run time.

The openspec requirement for the Inbox list and its sender card is `openspec/specs/inbox-attention/spec.md`.
Scenarios 12, 13 and 16 test its keyboard and Escape scenarios.

## What the Inbox has

- The left navigation link `Inbox`, with the unread count.
- The view tabs `Prioritized` and `Standard`. Each view keeps its own date range. The default range of `Prioritized`
  is `Last 14 days`. The default range of `Standard` is `Last 30 days`.
- The `Sources` button, which opens the dialog `Inbox sources`.
- The `Filters` button, which shows and hides the `Filters` group, and the `Sort: Newest` button.
- The `Filters` group: `Unread`, `Starred`, `People`, `Attached` and `Date range`. `Clear filters` shows when a filter
  is not the default.
- The date range dialog `Inbox date range`: `Last 14 days`, `Last 30 days`, `Last 3 months`, `Last 12 months`,
  `Last year`, `Year to date`, `Custom…`.
- In `Prioritized`, the sections `Needs your attention`, `For your information` and `Muted by rule`. Each heading is a
  button that opens and closes its list. `Needs your attention` is open at the start. The other two are closed at the
  start. `Needs your attention` groups its rows under level 3 headings, one for each attention level.
- A conversation row has these controls:
  - The row button, with the Contact, the source and a preview. The row button of the open conversation is pressed.
  - The sender button, named for the Contact. It opens the sender card.
  - The link `<name>: open Contact`.
  - `Done for now: <name>…`.
  - `Star` or `Remove star`.
  - `More for <name>…`, which shows on the row under the pointer and on the current row. Its menu has
    `View Contact`, `Mark as unread` and `Mute conversation`.
- The sender card: a dialog named for the Contact, with the link `View profile for <name>`, the heading
  `Attention rules`, the buttons `Always`, `By priority` and `Never`, and `What do these do?`.
- The reader region `Content reader`: `Nothing open` until a row is opened, then the conversation heading,
  `Expand reader` and `Close reader`. When the reader is expanded, `Expand reader` becomes `Restore split view`.
- The route: `#/inbox`, and with an open conversation
  `#/inbox?record=…&mode=prioritized|standard&bucket=…`. A grouped conversation also has `group=…`. The order of the
  parameters can change, so a test must read each parameter by name.
- `Back` and `Forward` in the top bar. When they are available, their names are `Back to <title> (⌘←)` and
  `Forward to <title> (⌘→)`. When they are not available, their names are `Back` and `Forward` and they are disabled.

NOTE: The routine shifts every date of the fixture by one offset. The default range, `Last 14 days`, can show no
conversation. Each scenario that needs rows sets `Last 12 months` first. If that range has no row, the fixture is more
than 12 months old, and the scenario is skipped with the instruction to build the fixture again.

NOTE: `More for <name>` is not in the page until the pointer is on the row or the row is current. A test must move the
pointer onto the row before it finds `More`.

## Scenarios

### 1. Open the Inbox from the left navigation

1. Start on the page the app opens.
2. Click `Inbox` in the left navigation.

Expected: the route is `#/inbox`. The heading `Inbox` shows. The tab `Prioritized` is selected. The reader shows
`Nothing open`. The `Needs your attention` button is expanded. The `For your information` and `Muted by rule` buttons
are not expanded.

### 2. Widen the date range

1. Click `Date range` in the filters.
2. Click `Last 12 months` in the dialog.

Expected: the dialog closes. The button reads `Date range: Last 12 months`. `Clear filters` shows. A section lists one
conversation or more.

### 3. Open a conversation in the reader

1. Do scenario 2.
2. Click the first conversation row.

Expected: the route has `record=` and `mode=prioritized`. The reader shows a conversation heading and `Close reader`.
`Nothing open` does not show. The row button of that conversation is pressed.

### 4. Close the reader

1. Do scenario 3.
2. Click `Close reader`.

Expected: the reader shows `Nothing open`. The route has no `record=`. The list keeps its rows and its date range. No
row button is pressed. The focus is on the row button that was open.

### 5. Go to a Contact and come back

The links of the left navigation start a new history, so `Back` is not available after them. A link into a detail page
adds to the history.

1. Do scenario 3 on a row that has the link `open Contact`.
2. Click that row's `open Contact` link.
3. Click `Back`.
4. Click `Forward`.

Expected: after step 2 the route is `#/contact/…`. After `Back` the route is the Inbox with the same `record=`, the
reader shows the conversation, and the date range is still `Last 12 months`. After `Forward` the route is the Contact
again.

### 6. Open a second conversation while one is open

1. Do scenario 3.
2. Click the second conversation row.

Expected: the `record=` value changes. The reader stays open. One row button is pressed, and it is the second row.

### 7. Expand and restore the reader

1. Do scenario 3.
2. Click `Expand reader`.
3. Click `Restore split view`.

Expected: after step 2 the region `Inbox items` is not visible, the reader stays open and the route does not change.
After step 3 the region `Inbox items` is visible again, and the date range is still `Last 12 months`.

### 8. Switch between the two views

1. Do scenario 2.
2. Click the tab `Standard`.
3. Click the tab `Prioritized`.

Expected: after step 2 `Standard` is selected, the panel `Standard` shows and its date range is `Last 30 days`. After
step 3 `Prioritized` is selected and its date range is still `Last 12 months`.

NOTE: If a conversation is open, it stays open in both views. The route changes `mode=` and keeps `record=`.

### 9. Open and close a section

1. Do scenario 2.
2. Click the heading button of `Needs your attention`.
3. Click it again.
4. Click the heading button of `For your information`.

Expected: after step 2 the button is not expanded and its list does not show. After step 3 the list shows again.
After step 4 `For your information` is expanded and its list shows. If a conversation is open, the reader stays open
in each step.

### 10. Open and close the sources dialog

1. Click `Sources`.
2. Move the pointer into the card.
3. Press Escape.

Expected: after step 1 the dialog `Inbox sources` shows. After step 3 it does not, the route is unchanged and the
focus is on `Sources`.

NOTE: Immediately after the click, with the pointer still on the button, Escape did not close the card. This occurred
in both exploration runs. In the 2026-12-17 run the focus was in the card, on `Check all connections`, so the focus is
not the cause. This is recorded as an observation for review, not as a test.

### 11. Clear the filters

1. Do scenario 2.
2. Click `Unread`.
3. Click `Clear filters`.

Expected: after step 2 `Unread` is pressed. After step 3 `Unread` is not pressed, the date range is the default and
`Clear filters` does not show.

NOTE: In the 2026-12-17 run a conversation was open before step 3. After step 3 the reader showed `Nothing open`, the
route was `#/inbox?mode=prioritized` and the focus was on the heading `Inbox`. This is recorded as an observation for
review, not as a test.

### 12. Open and close the sender card with the keyboard

1. Do scenario 2.
2. Move the focus to the sender button of the first row that has the link `open Contact`.
3. Press Enter.
4. Press Escape.

Expected: after step 3 a dialog named for the Contact shows. After step 4 the dialog does not show, the focus is on the
sender button and no attention button changes. The route does not change.

### 13. Open and close the sender card with the pointer

1. Do scenario 2.
2. Move the pointer onto the sender button of the first row that has the link `open Contact`.
3. Move the pointer off the row and the card.

Expected: after step 2 a dialog named for the Contact shows, no row button is pressed and the route does not change.
After step 3 the dialog does not show.

### 14. Open a Contact from the More menu and come back

1. Do scenario 3 on a row that has the link `open Contact`.
2. Move the pointer onto that row.
3. Click `More for <name>`.
4. Click `View Contact`.
5. Click `Back`.

Expected: after step 4 the route is `#/contact/…`. After step 5 the route is the Inbox with the same `record=`, and the
reader shows the conversation.

### 15. Go back and forward with the keyboard

1. Do steps 1 and 2 of scenario 5.
2. Press `Meta+ArrowLeft`.
3. Press `Meta+ArrowRight`.

Expected: after step 2 the route is the Inbox with the same `record=`, and the reader shows the conversation. After
step 3 the route is the Contact again.

### 16. Use the More menu with the keyboard

1. Do scenario 2.
2. Move the pointer onto the first row that has the link `open Contact`.
3. Move the focus to `More for <name>`.
4. Move the pointer off the row.
5. Press Enter.
6. Press Escape.

Expected: after step 5 a menu shows `View Contact`, `Mark as unread` and `Mute conversation`. After step 6 the menu
does not show and the focus is on `More for <name>`. The route does not change.

### 17. Open a conversation with the keyboard

1. Do scenario 2.
2. Move the focus to the first conversation row.
3. Press Enter.

Expected: the route has `record=`. The reader shows `Close reader`.

### 18. Reload with an open conversation

1. Do scenario 3.
2. Reload the page.

Expected: the route has the same `record=`. The reader shows the conversation. `Back` and `Forward` are disabled.

NOTE: After the reload the date range was the default, `Last 14 days`, because the route does not keep the range. The
open conversation was not in the list, so no row button was pressed. This is recorded as an observation for review,
not as a test.

## Not covered here

- Movement between rows with the arrow keys or with `j` and `k`: in the 2026-12-17 run these keys did not move the
  focus between rows, and no openspec requirement specifies it. Tab moves through the controls of a row.
- `Done for now`, `Star`, `Mark as unread`, `Mute conversation` and the attention buttons of the sender card: they
  change records, so they belong to a plan for Inbox actions.
- `Sort`, `People`, `Attached`, `Starred`, `Custom…` and the choices of the sources dialog: they filter or sort the
  list, so they belong to a plan for Inbox filters.
- Sending and connections: the `live` project.
