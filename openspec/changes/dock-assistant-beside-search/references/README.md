# Right-of-Search visual references

Brief Subframe project, canvas **Ask Brief — Right of top search bar**. Exported in light appearance on December 2, 2026 at native 1440 × 1100 CSS pixels, 1×. Use the local PNGs for scoring. The links open the editable source for inspecting component tokens, sizes, padding, type and icons.

| Subframe composition | Frozen baseline |
| --- | --- |
| 1 · Inbox — Assistant closed · Email reply actions | [1.png](1.png) |
| 2a · Inbox — Suggested prompts · Email reply draft | [2a.png](2a.png) |
| 2b · Inbox — Context picker · Email reply draft | [2b.png](2b.png) |
| 4a · Thread reply — Assistant closed | [4a.png](4a.png) |
| 4b · Thread reply — Resumed assistant chat | [4b.png](4b.png) |
| 5 · Chat history · Channel message | [5.png](5.png) |

## Capture sequence

Seed isolated owners with the displayed synthetic names, messages, group rows, timestamps, unread states and saved Ask turns. Hold locale, timezone, fonts, clock, color scheme, zoom and scroll positions constant. Capture the Electron renderer content surface at 1440 × 1100 device pixels and device scale 1. Exclude the OS title bar. Wait for local fonts, saved state and content to settle. Capture using the normal controls.

| Frame | Enter the state |
| --- | --- |
| 1 | Select Anna Lindqvist’s “Q3 pricing review” with Assistant closed. Show the three mail actions after the sign-off. |
| 2a | Open Reply, then Assistant. Use a fresh question draft. Show two Inbox suggestions, the short mail editor and its footer. |
| 2b | Populate the multi-paragraph mail draft to the overflow boundary. Open the + context popover and show its three typed results. Compare with 2a for shared dock and reader anchors. |
| 4a | Select Jonas Berg’s finance-sync channel original and open its two replies. Show the parent once, then Anna and Jonas. Assistant is closed. |
| 4b | Keep the same thread open. Resume “What did we decide?” with its completed answer, citation and two context chips. Hover the second chip to expose its X. |
| 5 | Return from Thread to the channel, then open Assistant History. Show the parent, reply summary, channel message composer, inline history search and five dated rows. |

## Comparison contract

Use the same pixel comparator and settings throughout. Compare two equally sized opaque sRGB PNGs with pixelmatch’s color threshold 0.10 and count antialias differences (`includeAA: true`). Hide the blinking caret in the captures. Do not mask regions, align after capture, rescale or regenerate these reference files from the app. Score = 100 × (compared pixels − differing pixels) / compared pixels. Require an unrounded score ≥95 for **each** full frame and **each** applicable rectangle below. Coordinates are [x, y, width, height] from the top-left in native pixels. Rectangles include boundaries and adjacent spacing.

| Region | Frames | Rectangle |
| --- | --- | --- |
| Compact Assistant trigger | 1, 4a | [1280, 0, 160, 64] |
| Top Search and navigation | All | [256, 0, 848, 64] |
| Inbox list and row rhythm | All | [256, 64, 444, 1036] |
| Expanded Assistant header and controls | 2a, 2b, 4b, 5 | [1104, 0, 336, 116] |
| Email source header | 1, 2a, 2b | [700, 64, 404, 144] |
| Email reply actions | 1 | [710, 350, 360, 58] |
| Short inline email draft | 2a | [716, 362, 375, 220] |
| Tall inline email draft and footer | 2b | [716, 362, 375, 725] |
| Suggestions and question composer | 2a | [1116, 906, 314, 186] |
| Context popover and composer | 2b | [1116, 873, 314, 219] |
| Parent and thread replies | 4a, 4b | [700, 64, 404, 335] |
| Thread reply composer | 4a | [711, 957, 718, 135] |
| Thread reply composer | 4b | [711, 957, 389, 135] |
| Resumed answer and citation | 4b | [1116, 122, 314, 180] |
| Selected context and follow-up | 4b | [1116, 941, 314, 151] |
| History search and saved rows | 5 | [1116, 118, 314, 230] |
| Channel summary and composer | 5 | [711, 207, 389, 48] and [711, 986, 389, 106], scored separately |

The user explicitly chose thread-only Slack delivery. Omit the “Also send to #finance-sync” checkbox in 4a and 4b. Keep the original exports, count the difference, and record the decision alongside the results. The open-state control is the full dock header. The earlier same-position selected-button experiment is outside the target.

Keep expected, actual and highlighted diff images and a table of differing pixels, total pixels and scores with the tested commit, Electron version, font environment and capture settings. A failing region or failed functional assertion fails acceptance even when the full frame passes. Visually inspect each comparison at native size for geometry, typography and missing affordances.
