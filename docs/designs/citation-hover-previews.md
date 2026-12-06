# Ask citation previews

> The current source-opening and layout contract is [Ask content reader](ask-content-reader.md). It supersedes the historical Sources rail, non-message saved-copy destination and Close-to-Sources behavior described below. Frozen preview content and interaction timing remain unchanged.

The inline design reviewed before the OpenSpec proposal adapts `Brief 4.zip`'s
source-inspection card to Brief's manuscript design system. Archive source
inspection established immediate opening, a 120 ms fade, a pointer bridge and
400 ms leave grace; its illustrative Open label had no navigation handler.
The original archive was not interactively browser-tested. The new mock and
the shipped Electron flow have separate acceptance evidence.

`CitationPreview.tsx` owns one controlled nonmodal Radix Popover per Ask surface.
Its virtual anchor points to the active citation Link without remounting it.
An answer-scoped context supplies the exact `ContextItem` selected by
`AskPage.citationMapsByAnswer` alongside its existing title and authorized destination.
Selection remains first-wins across the displayed branch; earlier answers
cannot inspect sources introduced later. The Markdown AST remains the sole
authorization path, and the preview map never makes a token citable. Source
bodies stay outside the Markdown parser memo signature. Unchanged branch maps
and the preview context remain stable during streamed text updates. The rail
and card share a weak saved-entry excerpt cache, so revisiting a large copy
reuses the parsed readable text without retaining discarded source entries.

The card is 360 px wide before pane/viewport clamping, square with a 1 px border,
16 px padding, a local source logo, title, quoted readable excerpt, saved-copy
coverage, incomplete body status and removed-source notice when applicable.
The title shares the citation chip's destination, stays in the title color and underlines
on hover or keyboard focus. Its footer holds the frozen date and says “Open thread →”
for Slack, iMessage, WhatsApp, Gmail and Apple Mail messages, or “Open saved copy →”
for other sources. It uses shipped
type roles and light/dark tokens. A 180-character readable Markdown excerpt
indicates omitted text. Empty text and unknown dates remain explicit.
Images, media and raw HTML are never rendered from the excerpt.

Mouse hover/focus opens immediately. Movement between citation and card cancels
the 400 ms leave timer; the transparent bridge spans both Radix’s arrow and
side offset, and focus in either surface holds it open. Hover never
moves focus. Tab or ArrowDown from the citation enters the title link; Tab continues to
the footer action and Shift+Tab from the title returns to the citation. Escape dismisses and returns focus from the card without reopening.
Outside activation dismisses. Ordinary mouse click and Enter on the citation
keep direct navigation. Touch opens a persistent preview first; its explicit
action navigates. Modified link activation remains conventional.

Only one occurrence is active, including repeated citations to the same copy.
Timers are fenced and cleared on replacement/unmount. Reading-surface scroll,
anchor removal, invalid copy identity and chat/branch replacement dismiss the
card. Collision positioning shifts/flips within the full Ask column and viewport,
allowing more vertical room than the message area alone. Height is capped at
420 px or the available space. Cards have no internal scrollbar: the source
label uses one line, the title at most two and the excerpt at most three.
Below 280 px available height, compact spacing and one-line title/excerpt keep
coverage and the action visible; below 180 px the excerpt is omitted. The full
copy remains available through the Sources rail and any unavailable-target action. Reduced motion removes the opening
animation. This refines the initial 320 px design after user feedback.

Preview presentation runs in the renderer over `getChat`'s already-loaded data.
No hover IPC, source acquisition, attachment decoder, model call or read-state
mutation is introduced. Activating a validated message citation opens its held
native thread in Ask's right pane, including Gmail and Apple Mail. The exact
saved item is authorized on the current head branch before account-scoped native
history/detail reads. Inbox membership is unnecessary. Ask reuses Inbox's reader
frame, data port and presentation with the same equal workspace split above
900 CSS px and a full-width compact reader. Ask's controller, draft, answer and
Sources rail stay mounted; close restores the rail and reading anchor. Only the
selected displayed message is automatically marked locally read. Missing account,
record and branch notices offer View saved copy; operational failures offer Retry.
The Sources rail opens frozen copies directly. Other source citations and Slack
profile cards retain their saved-reader destination. This supersedes the former
Inbox navigation; legacy saved-source `?open=inbox` links enter the Ask pane.
There are no migrations, dependency changes, native permission changes or
dev-bundle changes.

MCP surface: no change (UI-only local thread reads).
Validation and real-data coverage limits are recorded in
the preview acceptance record and
the thread-pane acceptance record.
