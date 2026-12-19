---
name: Brief
description: The Manuscript system for a local-first relationship intelligence app.
colors:
  paper: "#f4f3ee"
  surface: "#ffffff"
  sidebar: "#f4f3ee"
  ink: "#1c1c1a"
  ink-soft: "#4a4a46"
  muted: "#65645e"
  outline: "#e5e4e0"
  input: "#d9d8d3"
  rubric-red: "#d9231a"
  rubric-red-text: "#a41612"
  answer-blue: "#2b4c7e"
  press-blue: "#2f5fd0"
  hover-wash: "#e9eefd"
  error: "#a5262e"
  paper-dark: "#191a18"
  surface-dark: "#252623"
  sidebar-dark: "#20211e"
  ink-dark: "#f4f3ee"
  ink-soft-dark: "#d9d8d2"
  muted-dark: "#a8a79f"
  outline-dark: "#4c4d47"
  input-dark: "#62635d"
  rubric-red-dark: "#ff817b"
  rubric-red-text-dark: "#ffaaa5"
  answer-blue-dark: "#a9c5f4"
  press-blue-dark: "#9cbbff"
  hover-wash-dark: "#343e54"
  error-dark: "#ffaaa7"
typography:
  display:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "30pt"
    fontWeight: 400
    lineHeight: 1.1
  title:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "15pt"
    fontWeight: 400
    lineHeight: 1.3
  account-title:
    fontFamily: "Lato, system-ui, sans-serif"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: "24px"
  reader-heading:
    fontFamily: "Newsreader, Georgia, serif"
    fontSize: "21pt"
    fontWeight: 400
    lineHeight: 1.2
  body:
    fontFamily: "Lato, system-ui, sans-serif"
    fontSize: "11.25pt"
    fontWeight: 400
    lineHeight: 1.55
  small:
    fontFamily: "Lato, system-ui, sans-serif"
    fontSize: "10pt"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Lato, system-ui, sans-serif"
    fontSize: "10pt"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "0.08em"
  mono:
    fontFamily: "IBM Plex Mono, ui-monospace, monospace"
    fontSize: "10pt"
    fontWeight: 400
    lineHeight: 1.3
rounded:
  none: "0px"
  tail: "6px"
  tile: "10px"
  bubble: "18px"
  pill: "999px"
spacing:
  xxs: "4px"
  xs: "8px"
  sm: "12px"
  md: "16px"
  lg: "24px"
  xl: "32px"
  xxl: "48px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "36px"
  button-primary-hover:
    backgroundColor: "{colors.press-blue}"
    textColor: "{colors.surface}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "36px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "36px"
  button-compact:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "32px"
  navigation-history:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    height: "32px"
  button-disabled:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    rounded: "{rounded.none}"
    padding: "0 14px"
    height: "36px"
  segmented-trigger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.none}"
    padding: "0 12px"
    height: "32px"
  segmented-trigger-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
  scope-tab:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "8px 0 9px"
  record-row:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "10px 14px 10px 12px"
  record-row-selected:
    backgroundColor: "{colors.hover-wash}"
    textColor: "{colors.ink}"
  record-row-person:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "12px 22px 12px 74px"
  intro-card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.none}"
    padding: "16px"
  check-status:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.none}"
    padding: "0 8px 0 12px"
    height: "36px"
  status-mark:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink}"
    typography: "{typography.small}"
    rounded: "{rounded.none}"
    size: "8px"
  settings-nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.none}"
    padding: "8px 12px 8px 10px"
    height: "44px"
  settings-nav-item-selected:
    backgroundColor: "{colors.hover-wash}"
    textColor: "{colors.ink}"
  menu-item-highlighted:
    backgroundColor: "{colors.press-blue}"
    textColor: "{colors.surface}"
    rounded: "{rounded.none}"
    padding: "6px 9px"
    height: "36px"
  citation-chip:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.mono}"
    rounded: "{rounded.pill}"
    padding: "1px 7px"
  message-bubble:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "10px 14px"
  message-bubble-mine:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.bubble}"
    padding: "10px 14px"
---

# Design System: Brief

## Component library

[Storybook](storybook.md) is the official catalog for Brief’s shipped UI. Each story imports its production renderer owner. Use Subframe for design work and derive its shipped reference library from the merged stories.

## Overview

**Creative North Star: "The Manuscript"**

Brief reads like an edited document of your relationships: warm paper, black ink, a serif voice for names and titles and one plain sans for everything you read or operate. The interface is set, not decorated. Rows, rules and type hierarchy carry the structure, so a Contact's page full of mail, messages, notes and meetings scans like a well-kept manuscript rather than a dashboard of cards.

Controls are firm and tactile: square ink blocks and hairline-bordered fields that sit on the page like stamped marks, and answer every hover with one decisive blue. Color is rationed. Red is the rubric, the scribe's ink that marks where you are; blue is the press of your hand and the voice of an Ask answer. Everything else is paper and ink.

The system favours reading over packing. Text uses four general sizes and the approved 28px embedded reader-heading exception; nothing is smaller than 10pt. Body copy, rows, buttons and messages are all one 15px Lato, metadata is 10pt, and the serif uses 20px sections, 28px reader headings and 40px page titles. Density comes from rules, rhythm and one-line rows, not from small type. Dark mode is a peer, not an afterthought: every role has a dark value, and the page reads as ink-dark paper with light ink, never as inverted chrome.

**Key Characteristics:**
- Structural corners stay square; roundness is reserved for conversation bubbles, Contact media and pills you pick.
- Flat paper surfaces; the only shadow lifts layers that float above the page.
- Six general type roles on four sizes (40, 20, 15 and 13.33px), plus the reader-only 28px heading: Newsreader for names and titles, Lato for all body text, IBM Plex Mono for literal values. Nothing below 10pt.
- Red marks place; blue marks interaction and Ask's answers. Side rules are rationed to three meanings.
- One component per job: one record row, one date formatter, one status mark, two switches, two button heights.
- Settings is organised the way people hold accounts: by brand (Apple, Google, WhatsApp, Obsidian, Slack), then by account, then by app.
- Light and dark are equal themes, switched on `.brief-theme[data-theme='dark']`.

## Adoption Status

This file was rewritten on 2026-10-01 from an audit of every visible screen, then simplified the same day to four type sizes with a 10pt floor and a brand-first Settings. The renderer was moved to it the same day (tighten-manuscript-design):

- **Tokens and type:** six general roles on four sizes, plus the approved reader-only 28px heading, sentence-case metadata, the spacing steps and dark Muted `#a8a79f`. The legacy `:root` palette and font stack are gone, and only Lato 400/700, Newsreader 400 and Plex Mono 400 load. `tests/designTokens.test.ts` checks the general token system; the reader acceptance checks cover the scoped heading exception.
- **Settings:** brand → account → app (see "Settings").
- **Content, Inbox and Search:** one Record Row and one date form (`lib/listDate.ts`). Search excerpts read as prose.
- **Switches and buttons:** one Segmented control and one Scope Tabs component. Buttons are 36px, or 32px compact, and a disabled button is a dashed outline.
- **Rules, monograms and unavailable features:**
  - Side rules stay within the budget.
  - Monograms come from names only, and avatars are square.
  - Sidebar links are sentence-case Body.
- **Manuscript Red polish (2026-10-08, polish-manuscript-red-screens):** layouts follow the Brief 4 Manuscript Red designs while type stays as this file defines it.
  - Inbox has one toolbar holding Check Status, and three-line person-first rows.
  - The embedded reader now opens on a content title, with a subordinate source line (redesign-source-readers, 2026-10-12).
  - Contact rails read as facts, and each region has at most one Primary button.
  - Unbuilt features are not drawn, except the explicitly approved reader-control placeholders listed under Unbuilt features below.

- **Inbox filters (2026-10-12, consolidate-inbox-filters):** Inbox's filters moved into the sidebar (see "Navigation"), the toolbar lost its All / Unread tabs and gained an owned source menu, a list head names each view, the source choice is remembered in the profile, and stars, Threads, Drafts & Sent and Mark all read joined Inbox (see "Inbox toolbar and list head" and "Stars"). The approved prototype is `design-mocks/inbox-consolidation/index.html`; this file still owns type and tokens.

- **Priorities (add-inbox-priorities):** the Priorities page replaces the Today calendar page at `/` (see "Priorities page"). Needs your attention groups its rows by priority, each waiting row has a Done button, and the For your information and Muted by rule headers stay pinned at the bottom of the list pane (see "Inbox toolbar and list head" and "Inbox priority groups"). The design reference is the Subframe canvas Priorities (pages 1, 1b, 2 and 3); this file still owns type and tokens.

Deliberate differences, kept on purpose:

1. **Conversations** keep rounded bubbles: the Contact conversation retains its existing bubbles/media tiles; iMessage and WhatsApp source readers use the approved 16px bubble radius. Search's people chips and citation chips stay round as pills you pick. Structural surfaces stay square.
2. **Debug** (`/__debug`) is a development surface. Open diagnostics from Settings › Search and Assistant › Search. A direct visit opens the standalone debug page.

Still open:

1. **Real-data acceptance.** The Manuscript real-data specs passed on a copy of the real profile (10 of 11 run), with two exceptions, both recorded in `openspec/changes/archive/2026-10-09-tighten-manuscript-design/acceptance.md`. P3 expects its Gmail account to be connected, but in this profile that account is disconnected with its data kept. P6's real-model Ask was not run.
2. **Apple account grouping.** Group iCloud apps by exact account identity. Keep Messages under This Mac.
3. **The filled star glyph** (consolidate-inbox-filters). The local Material Symbols font is static and has no FILL axis, so `Icon`'s filled star draws an outline; Inbox's filled star (a set star control) is an inline SVG of the same Material path in the current color (`StarGlyph`, `components/inbox/InboxStar.tsx`). It is a stopgap, not a pattern for other icons; a separate fix gives the font its FILL axis, and the star then moves to `Icon`.

Add an item here when a screen diverges from this file; remove it when the screen matches.

## Colors

A warm paper-and-ink neutral system with two rationed accents: rubric red for place, and two blues for interaction and for Ask's voice.

### Primary
- **Rubric Red** (`rubric-red`): the active marker. The 2px left rule on the current sidebar link, the current Settings item and the selected record row; a checked box. It marks where you are; it never fills a surface, a pill or a tab.
- **Rubric Red Text** (`rubric-red-text`): the same red darkened for legibility in text: the italic *Brief* wordmark, navigation links ("← Content"), and a missing-permission status.

### Secondary
- **Press Blue** (`press-blue`): what an interaction turns into. Hover and highlight fill for buttons, segmented triggers, menu items and the dialog close control, the hover text of a scope tab, and the 2px focus outline (offset 2px). The live reader's collapsed reply opener is the approved local exception at rest. It uses existing contrasting action ink. Other buttons retain their existing defaults.
- **Hover Wash** (`hover-wash`): the faint blue wash behind a hovered row or sidebar link, and behind the selected record row or Settings item. It is also the tint behind an Obsidian highlight in a reader.

### Tertiary
- **Answer Blue** (`answer-blue`): Ask's voice in a Brief summary block and, on People Details, text links (see Links). Ask detail answers use plain text without a blue rule or visible author mark.

### Neutral
- **Paper** (`paper`): the page background, the sidebar and the Settings list.
- **Surface** (`surface`): raised paper. The top bar, dialogs, menus, message bubbles from other people, secondary buttons, segmented groups.
- **Ink** (`ink`): primary text, and the primary control color (filled buttons, the active segment, your own message bubbles, a connected status mark).
- **Ink Soft** (`ink-soft`): secondary prose that still reads as text: excerpts, deks, descriptions.
- **Muted** (`muted`): metadata, timestamps, place lines, section labels and placeholders. In dark mode it is `#a8a79f` so that it stays one clear step below Ink Soft (7.2:1 on dark paper, against Ink Soft's 12.2:1).
- **Outline** (`outline`): hairline rules and borders between rows, panes and sections.
- **Input** (`input`): the slightly stronger border of fields, selects, segmented groups, secondary buttons, and the dashed outline of a disabled primary.
- **Error** (`error`): failure text, a failed status mark and the 3px left rule on an error message.

Each neutral and accent has a dark counterpart (`*-dark`) applied under `data-theme='dark'`; dark accents are lightened for contrast on dark paper. There is no green and no warning yellow: success is Ink, failure is Error.

### Named Rules
**The Rubric Rule.** Red is a mark, not a fill. It appears as a 2px rule, a wordmark, a date line or a check, and never as a button, pill, tab, banner or background.

**The Two Blues Rule.** Press Blue answers the user's hand; Answer Blue is Ask's voice. Never swap them: a hover is never Answer Blue, and an Ask answer is never marked in Press Blue.

**The Ink Is Primary Rule.** The primary action color is ink, not an accent. A filled control is black on light paper and paper-white on dark.

## Typography

**Display Font:** Newsreader 400 (with Georgia, serif)
**Body Font:** Lato 400 and 700 (with system-ui, sans-serif)
**Mono Font:** IBM Plex Mono 400 (with ui-monospace, monospace)
**Icons:** Material Symbols Outlined 400, local, for icon glyphs only; its size is the icon's size, not a type role.

**Character:** A literary serif for names and titles, set against one sturdy, readable sans that carries every sentence, row, control and message. Mono appears only where a value is literal.

### Roles
Six general roles on four sizes, plus the approved reader-only 28px heading exception. Sizes are written in points, the unit people set type in; CSS reads `pt` directly (1pt = 1.333px).

| Role | Face | Size | Line height | Use |
|---|---|---|---|---|
| **Display** | Newsreader 400 | 30pt (40px) | 1.1 | The large title: Content, an Ask conversation, a Contact's name, a record in a reader. |
| **List title** | Newsreader 400 | 24px | 30px | The page heading of a main page: Inbox, Priorities, People, Settings and each Settings section, and "Ask a question" on the Assistant (`--brief-type-list-title`). A main page starts 16px from the left nav, and its title sits where the Inbox title sits in its 55px band (`--brief-page-inset-side`, `--brief-page-inset-top`). |
| **Title** | Newsreader 400 | 15pt (20px) | 1.3 | Section heads ("Attachments"), rail heads, names in a list (People rows), a quadrant's subtitle on Priorities ("Do these."). |
| **Settings account title** | Lato | 19px | 24px | Account names and new-account headings in source Settings. |
| **Settings source heading** | Newsreader 400 | 27px | 1.25 | Brand heading above the account list. |
| **Reader heading** | Newsreader 400 | 28px | 1.2 | Embedded reader titles only, scoped by `--brief-type-reader-heading` in source-readers.css. Approved mock alignment exception. |
| **Body** | Lato 400, 700 | 11.25pt (15px) | 1.55 prose, 1.35 single-line | All body text, one size: messages, record bodies, Ask answers, excerpts, descriptions, menus, fields, sidebar links. 700 for row titles, buttons, field labels and emphasis. Prose stops at 68ch. |
| **Small** | Lato 400 | 10pt (13.33px) | 1.45 | Metadata in Muted, sentence case, tabular figures: place lines, timestamps, counts, status labels, field hints, the line under a bubble. |
| **Label** | Lato 700, uppercase | 10pt (13.33px) | 1.2, tracking 0.08em | Section labels in the sidebar and the Settings list, segmented triggers, Brief's answer mark. One to three words. |
| **Mono** | Plex Mono 400 | 10pt (13.33px) | 1.3 | Literal values only: shortcuts, citation chips, counts in scope tabs, the version string, debug values. Never dates or times. |

Nothing is set below 10pt, and nothing is set at any size not in this table: no 12px "small-but-not-quite", no 18px serif, no compact display. Hierarchy between rows comes from weight (Body 700 over Body 400) and color (Ink, Ink Soft, Muted), not from extra sizes. Weights are only the font files Brief ships: Newsreader 400, Lato 400 and 700, Plex Mono 400.

### Dates and times
One formatter for every list timestamp (`formatListDate`, `lib/listDate.ts`, which Search also uses), and `formatRecordDate` for a reader's header, set in Small with tabular figures and never in mono, never with seconds:
- today: `11:38 PM`; yesterday: `Yesterday`; earlier this year: `Sep 1`; before this year: `Dec 10, 2019`;
- a reader's header: `Wed, Sep 30, 2026 · 11:38 PM`;
- an all-day record or note: its date alone, `Wed, Sep 30, 2026 · All day`.

### Named Rules
**The Four Sizes Rule.** 40, 20, 15 and 13.33px are the general sizes, with the approved 28px Reader heading exception confined to embedded reader titles. Other sizes are drift; change this file before a stylesheet.

**The One Body Rule.** Everything a person reads or operates is Body: 15px Lato. There is no separate "reading" size, "row" size or "interface" size. Small is for facts about a thing, never for the thing itself.

**The Serif Speaks Rule.** Newsreader is for names and titles. Never set a button, label, metadata, row title, body text or table cell in it.

**The Sentence Case Rule.** Metadata, sidebar links, buttons and section heads read in sentence case. Uppercase belongs only to the Label role: one to three words.

**The Prose Excerpt Rule.** An excerpt or preview is text, not source. It goes through the readable-preview rules in `markdown.ts` (no heading marks, list dashes, link or wikilink syntax) before it reaches a row.

## Layout

A fixed 256px sidebar beside one flexible main column, under a 64px top bar. At desktop widths its search field is centered in the row and is at most as wide as the Inbox list pane; at compact widths it fills the row. Two-pane views pair the main column with a rail of 400px (or two equal panes for the live reader). The window narrows in three steps: at 1280px two-pane views stack, the rail moving below the main column behind an Outline rule; at 1100px the sidebar column drops and a top-bar menu opens it instead; and at 700px rows and headers compact (Contact header avatar 64px → 48px, Settings becomes a drill-in list).

Spacing steps are 4, 8, 12, 16, 24, 32 and 48px: 4 between stacked lines, 8–12 inside controls and between a label and its field, 16 for row and block padding, 24 for dialog and sheet padding and between sections, 32 above a page header, 48 between major regions. Single-column forms and Settings detail cap at 760px. Long lists page at 50 rows rather than scrolling forever.

### Page header
Every page opens the same way: the Display title, an optional one-line dek in Body Ink Soft, and actions aligned to the title's baseline on the right. No eyebrow or kicker above the title. Sticky sub-navigation (scope tabs, toolbars) sits below the header and never over it. Tool screens (Inbox, Search) have no Display title; they open on a toolbar of compact controls. Search's leftmost item names the screen. Inbox opens with a compact Title band above the subnav. Priorities has no dek: the matcher status line sits under its title only while matching is not idle (see "Priorities page").

**The Rule Not the Box Rule.** Separate content with a 1px Outline rule, not by putting it in a card. A section is a Title over a rule, not a grey box.

**The Side Rule Budget.** A colored left rule means one of three things and nothing else: 2px Rubric Red, *you are here* (the current sidebar link or Settings item, the selected row); 3px Answer Blue, *Brief said this* (a summary block); 3px Error, *this failed*. Ask detail answers have no side rule. Featured blocks are marked by their Title, notices by plain Surface, quotes by a 1px Outline rule with an indent.

## Elevation & Depth

The system is flat. Paper and Surface tones separate the page from raised paper (top bar, bubbles), and hairline rules do the rest. Shadow is reserved for layers that float above the page and could be dismissed: dialogs, sheets, menus, tooltips and the search dropdown. A modal overlay dims the page at 62% near-black.

### Shadow Vocabulary
- **Float** (`box-shadow: 0 8px 24px rgb(28 28 26 / 12%)`, dark `0 8px 24px rgb(0 0 0 / 38%)`): every floating layer. One shadow, used everywhere it is used.
- **Hairline lift** (`box-shadow: 0 1px 3px rgb(28 28 26 / 8%)` to `0 3px 8px rgb(28 28 26 / 7%)`): two existing exceptions only: the Inbox draft composer and the Inbox list pane's edge (`3px 0 9px rgb(28 28 26 / 7%)`). Don't add new ones.

### Named Rules
**The Only-Floats-Cast Rule.** If it is part of the page, it casts no shadow. Only a layer that sits above the page and can be dismissed gets Float.

## Shapes

Square by default: Tailwind's radius scale is zeroed and every control, field, tab, menu, dialog, card and avatar uses a 0px corner. Roundness is a signal, not a style, and it lives in two places. The Contact conversation is soft because it is speech: bubbles use an 18px radius with a 6px tail corner on the speaker's side (and on continued messages), speaker avatars are round, media tiles and file rows 10px, note cards 14px, and event cards 22px. Tokens you pick are pills (999px): citation chips, person chips and search-row badges. Everything else is square, including the Contact header's avatar, every People row and every brand logo tile. Borders are 1px hairlines.

**The Square Unless Spoken Rule.** A corner is rounded only inside the conversation (where shapes stand for speech), or on a token you pick. Everything structural is square.

## Components

### Buttons
Firm, square ink blocks that turn decisively blue under the hand.

Use `Button` for ordinary actions. Use `IconButton` for named icon actions. Use `InlineAction` for text actions within content. Keep destination navigation as a link. Supply public `variant` and `size` props instead of private `brief-ui-button--*` classes. Preserve explicit submit types, refs, native events and unavailable reasons. Busy state does not disable an action automatically.

When an action is unavailable and the reason must stay reachable, pass `unavailableReason` instead of `disabled`. The control stays in the Tab order, sets `aria-disabled`, announces the reason, ignores activation and uses the disabled look.

There is no quiet Button. If a control needs screen CSS to cancel the Button hover, it is not a Button. A row, a disclosure or a field-trigger is a native `<button>` with its own class and a reviewed record in `docs/designs/component-control-exceptions.json`. A low-emphasis text action is an `InlineAction`.

`InlineAction` forwards native button attributes and refs. It has no navigation or `asChild` mode. Keep the existing shared skins until their specialized, Radix and editor consumers no longer need them.

`InlineAction` is never a button-shaped control: no border, fill, padding or minimum height. It underlines on hover. Choose its look with props, not screen CSS:

- `tone`: `brand` (the default) uses the region's tone, which is Rubric Red Text unless the region is a link-tone region. `link` is always Answer Blue, Press Blue on hover.
- `size`: `inherit` (the default) keeps the surrounding type. `small` uses Small.
- `strong`: weight 700.

Screen and component stylesheets place shared controls; they do not restyle them. A rule outside `components/ui/ui.css` that selects `.brief-ui-button`, `.brief-ui-icon-button` or a `brief-ui-button--*` modifier needs a reviewed record in `docs/designs/component-style-exceptions.json`, with its pattern and reason. The adoption guard fails on an unrecorded or stale rule. Prefer a shared variant or size.

The global native-button skin in `styles.css` reaches only native buttons: `button:not(.brief-ui-button, .linklike)`. Shared controls own their whole skin. Do not write a rule that selects every button in a region, such as `.chat-page button`, because it also restyles shared controls there. Select a named class, or exclude shared controls with `button:where(:not(.brief-ui-button, .linklike))`. The `:where()` keeps the rule's specificity: a bare `:not()` adds the specificity of its argument. A rule that only places elements (margins, order, flex or grid self-alignment, width limits, text wrapping and alignment) may select any button. The existing region rules are a migration backlog in `docs/designs/component-button-region-rules.json`, and the guard fails on a new one.

A link-tone region sets `--brief-inline-action-ink` and `--brief-inline-action-hover` once on its container: the Contact details pane, the Chat pages, Chat thread cards and chat records in the Inbox reader. Do not restyle `.linklike` in screen CSS. The recorded exceptions are the thread-card footer (Ink, Press Blue on hover) and outgoing iMessage and WhatsApp bubbles (inverse ink).

- **Shape:** square (0px). Labels are Body 700 (15px), sentence case.
- **Heights:** 36px by default (forms, dialogs, page actions); 32px compact (toolbars, rows, rails, Settings app rows). No other height. A button spans its container only in a sheet or a narrow dialog footer.
- **Primary:** Ink fill, Surface text, 0 × 14px padding. At most one Primary per region: the action the region exists for (a brand's add action, New contact, New brief). Actions repeated per row or per app (Grant access, Connect, Reconnect, Open in Gmail) are Secondary.
- **Secondary:** Surface fill, Ink text, 1px Input border.
- **Ghost:** transparent, Ink text.
- **Hover / Focus:** fill and text switch to Press Blue / white in 150ms; focus is a 2px Press Blue outline offset 2px.
- **Disabled:** Surface fill, Muted text, 1px dashed Input border, `not-allowed` cursor. A disabled button never looks like a grey filled button. A Ghost has no box at rest, so a disabled or unavailable Ghost is Muted text with no fill and no outline. A disabled `InlineAction` is Muted text without the underline.
- **Icon:** 36 × 36px (32 × 32px compact) square, no padding. The Inbox message action bar uses `size="small"` for 28 × 28px buttons with 16px icons. On a coarse pointer, the small buttons keep 44px targets. `size="inline"` is the Remove inside a picked chip: 20px wide, 36px tall on every pointer, Muted at rest, the chip's round radius for the standard hover fill.
- **Links:** Rubric Red Text, Body or Small size, for navigation only. An action is a button.
- **Contact page exception:** on People Details, text links and text-styled actions in Contact details, in the reply box's channel menu and in the conversation (Show more, Show less, Show email) are Answer Blue, Press Blue on hover. Reason: the owner's 2026-10-25 decision to follow the Subframe Contact page mocks (align-contact-page-with-mocks), extended to the conversation's text actions on 2026-11-02 (unify-inline-action-tones).
- **Chat exception:** text actions on the Chat pages, in Chat thread cards and in chat records in the Inbox reader are Answer Blue, also on hover. Reason: the owner's 2026-11-02 decision to keep Chat's existing blue (unify-inline-action-tones). Every other page keeps Rubric Red Text links and text actions.

### Destination navigation

The shell's icon actions use `IconButton` from the existing `ui/button.tsx` owner. Supply a non-empty `label` and local decorative icon. Choose standard 36px or compact 32px explicitly where needed. The navigation toggle retains standard sizing. Back and Forward use compact sizing. Coarse pointers receive at least 44px targets. Keep tooltip, ref, pressed, busy and unavailable behavior with each controller. Busy does not disable a control automatically. Existing Button APIs and global control skins remain compatible.

Track adoption and remaining acceptance through the [component consolidation plan](designs/component-consolidation.md).

The 64px TopBar shows Back and Forward directly to the left of the search bar, at every width and on every route (add-collapsible-left-navigation). At compact widths they follow the navigation toggle. The sidebar header, the collapsed rail and the navigation sheet show no chevrons. The version is in Settings › General. The controls use local Material Symbols in 32px square Ghost buttons with a 4px gap. Coarse pointers expand each target to at least 44px square. Accessible names and tooltips name the destination and shortcut. Unavailable controls remain visible, disabled and Muted. At desktop widths the chevrons' group and the Assistant button's group take equal shares of the row, so the search field between them is centered; its width is at most the width of the Inbox list. With the Assistant open, the field is centered in the space left of the Assistant header. Search keeps the query in the top bar. The Favorite star sits beside the source tabs. See [navigation history](designs/navigation-history.md).

Knowledge uses the same sidebar, compact navigation sheet and reader split as Inbox. The library controls appear above the list. A source note or file opens in the reader pane. On a compact window, Close or Back returns to the list and restores focus to the selected row when it is available.

The file preview uses the shared reader header. The first line shows the source and account, then the date, the underlined **Open source message** link, Open PDF, File actions and Close. The second line is the filename. One origin line follows: the message subject, the sender and the file size, or **Added to Brief** and the size. Put Reveal and Save a copy under File actions. Keep the **Open source message** label visible at compact widths. The PDF page controls and **Fit width** stay in a footer below the document scroll region.

### Shared field structure

Use `FormField` from `ui/form-field.tsx` for a native control's label and feedback. Supply a stable `controlId` and spread its render-function attributes on the actual input or textarea. Keep the input, ref, value, native properties and event handlers with the caller. The structure associates descriptions, required indication and current errors. It does not validate, submit, persist or clear values. Required indication uses `aria-required`; it does not add native browser validation. Keep unrelated form errors outside the field. Preserve native datalists and specialized recipient/editor controls.

Uses include Name and Identities in New contact, Name in Brief in Contact details, and the Attach identity value. If an existing alert combines validation and save failures, associate its external ID through `describedBy`. Do not classify every save refusal as invalid syntax. Keep the alert's existing clear timing. Keep shared field appearance in `ui.css`, semantic values in tokens, and placement in the screen.

The 6 AI settings fields and 3 Slack sign-in fields also use this structure. Their controls remain native. The key field remains uncontrolled and clears the secret on Save. Its external save-refusal alert uses `describedBy`, because a refusal does not make the cleared value invalid syntax.

### Shared reader attachment rows

Use `ReaderAttachmentRow` from `components/content-detail` for repeated source-file rows. Supply the stored attachment ID, filename, metadata, existing filename activation props, source feedback, action descriptors and optional progress text. The row uses `AttachmentFilenameButton`, `AttachmentSummary` and compact Ghost actions. It associates each action with its exact filename and preserves the existing DOM order. On screen it shows the filename first, then its actions as 1 group: beside the filename when the group fits, otherwise together on the next line. The file facts, source feedback and progress follow on their own lines. The shared reader styles own this order; do not reorder the row's parts in screen CSS.

Keep availability predicates, labels, callbacks and permission rules in the source adapter. The row does not interpret states, start transfers, acquire media or dispatch IPC. Keep PDF activation with `AttachmentActions` and `ContentMedia`. Keep Outlook cloud links outside file rows. Mail, Messages, Slack and WhatsApp use this shared presentation while retaining their different copy/download, Retry, Cancel and reconnect rules.

Render these rows inside the existing `content-inspector__attachments` list. Keep row placement with the host and presentation with the shared reader styles. Track adoption and acceptance in the archived migration.

### Recipient and composer boundaries

Mail and source-native chat keep separate recipient inputs, suggestion lists and controllers. Their Remove actions share `IconButton`. Preserve email parsing, To/Cc/Bcc, invalid addresses, pending-text commit, account-native identities, stale-response fences and IME behavior.

Mail and chat keep separate frames and send controllers. Both already use `ComposerActions` and the existing `ComposerControls` owner. Keep mail's HTML editor, save/undo and provider-draft states distinct from chat's textarea, quotes, files and source review. Do not add a general composer with source flags.

People rows keep group pills inside the identity region. Activity and the navigation arrow keep their explicit grid positions with or without groups. Imported membership and local removal rules remain with `GroupPills` and the existing group owners.

### Composer controls

Every outbound composer has one layout (`components/compose/ComposerControls.tsx`, `composerControlSet`): a formatting row with formatting icons only, the message field, then a footer. The footer holds the action icons, the save status, any Discard or Close, and Send. Formatting and action controls are `IconButton`s with the app's own tooltip and, when they cannot act, a disabled reason in that tooltip. The tooltip shows after 400ms of pointer hover and at once on keyboard focus; a composer icon has no `title`, so the system tooltip never shows beside it (`ControlButton`; `ComposerTip` for the formatting disclosure and Collapse reply). The mail formatting toolbar is MDXEditor's: its tooltips take the same look and keep MDXEditor's 100ms delay. Save, Discard, Close, Send and the recovery choices stay text buttons. The `composer-controls` spec has the full rules.

| Source | Formatting row | Footer actions |
|---|---|---|
| Email (Gmail, Outlook, Apple Mail when eligible) | the email formatting set | Attach |
| Slack | bold, italic, strikethrough, inline code, code block, quote, link | Emoji, Mention, Preview |
| WhatsApp | bold, italic, strikethrough, monospace | Attach, Emoji; Mention in group chats only |
| iMessage and SMS | no row | Attach, Emoji |

The **Emoji** control (the `add_reaction` icon, tooltip "Emoji") opens the emoji picker. The chosen emoji goes into the draft as ordinary text, at the cursor or in place of the selection. Mention spans move as for typing, and the draft saves under the usual rules. A Slack custom emoji goes in as `:name:`, and the Slack preview shows its saved image. Inserting an emoji sends nothing. While the composer is locked, the control is disabled with the same reason as Attach. Email composers have no Emoji control (add-emoji-reactions-and-picker; reasons in its design, D7).

### Emoji picker

`EmojiPicker` (`components/emoji/EmojiPicker.tsx`) is the one picker for composers and reactions. It knows nothing of either: the caller gives it the trigger, the recent emoji and, for Slack, the custom emoji, and receives the choice.

- **Popover:** the owned `Popover`, opened from a bundled icon through `IconButton`, never from an emoji. Escape closes it and focus goes back to the trigger.
- **Search:** a field at the top, focused when the picker opens. It matches emoji names and keywords, Slack names included, and custom names, in any letter case. When nothing matches, the picker says so. Return in the field chooses the first match, and ArrowDown moves into the grid.
- **Recent:** before the categories, up to 24 emoji that the user chose in Brief, kept in the preferences store. A recent custom emoji shows only in a picker of its own workspace, and only while that workspace still lists it.
- **Category tabs:** the owned `Tabs`, with a bundled icon for each category and its name as the accessible name. The grid shows one category at a time, 8 columns of 32px `IconButton` cells, each named by its emoji's name. Arrow keys move by cell and by row, and Return chooses.
- **Custom section (Slack only):** the saved custom emoji of the draft's or the message's workspace, as saved images that load lazily, in pages of 120. An alias shows what it points to. A custom emoji with no saved image shows its name in a dashed placeholder and stays usable. WhatsApp, iMessage and the other workspaces never show this section.
- **Preview line:** under the grid, in Small Muted, the name of the focused or hovered emoji (`:name:` for a custom one).
- **Offline:** the standard emoji data (`src/shared/web/emojiPickerData.ts`, generated) loads at the first open. The picker makes no network request and downloads no image. Emoji draw as characters in the system font. There is no skin tone choice.
- **Emoji are content:** emoji show only inside the picker, the reaction chips and the reaction status lines (see Don'ts). Every control around them uses bundled icons.

### Component gallery and adoption check

Build the separate gallery with `node scripts/build-component-gallery.mjs`. `npm run pretest:e2e` also builds it. Open `out/component-gallery/index.html`, or run `npx playwright test e2e/component-gallery.spec.ts --project=gate --workers=1` for its isolated browser checks. Windows uses the installed Edge browser. The gallery uses actual local components, static examples, local fonts and inert callbacks. It adds no product route or provider/IPC flow.

The gallery covers light/dark, wide/narrow, long labels and filenames, image fallbacks, groups, native fields, focus, hover, disabled, busy and unavailable states. Its People example demonstrates Avatar and GroupPills. The separate native `people-row-foundations` test validates the full product row layout.

Run `npx vite-node --script scripts/lib/componentAdoption.ts` to check renderer adoption. The [exception record](designs/component-control-exceptions.json) permits 26 specialized controls and the canonical inline renderer. It records exact owners, selected attribute shapes and counts. Review exception changes explicitly. Do not regenerate the record to accept new ordinary actions.

The guard detects new raw actions and caller assembly of private button modifiers. It does not replace behavior tests or review of roles, handlers and disabled policy. The native input, textarea, select and checkbox compositions remain deliberate exceptions.

### Switches
Two kinds, chosen by what changes.
- **Segmented** (a different view of the same thing: Search / Ask, People / Services / All, Light / Dark / System): a square group with a 1px Input border on Surface, triggers split by Input rules, Label type, 32px tall (36px when it is the page's main control); the active trigger is ink-filled; hover is Press Blue.
- **Scope tabs** (the same list narrowed by source or collection: Search's sources, Content's sources, Content's Records / Apple cards / Google cards, Inbox's Drafts / Sent, a Contact's conversation filters): Body 700, sentence case, with a Mono count in Muted; 24px apart over a 1px Outline rule; the active tab gets a 2px Ink underline; hover turns the text Press Blue. A count is a keyword or record count, never a decoration.

### Chips
- **Contact mention:** Use a removable person pill for a selected Contact in Search and Ask. The pill stays in the text where the user typed `@`, in the top bar, the Search page, the Ask composer and the Assistant dock, and wraps with a long question. In a field the pill is 22px tall, so it fits the 34px top bar: Small text in 700, Hover Wash fill, Outline border, and a 16px round Remove control with a 12px close icon inside the pill. The caret moves over the pill as one unit. The first Backspace after the pill selects it (Action Hover fill, Action Hover Ink text), and the second removes it. A long name ends with an ellipsis. Show local Contact suggestions in a square list with a keyboard highlight, with its left edge at the typed `@`. A saved Ask question shows its Contact pill without a Remove action (inline-contact-mention-pill).
- **Citation chip:** a pill (999px) in Paper with a 1px Outline border, Mono, 1px × 7px padding, inline in an Ask answer.
- **Person chip:** a pill with a 24px round monogram, a Body 700 name and Small facts, in the search dropdown.
- **Group pill:** a pill (999px), 24px tall, in Surface with a 1px Outline border and Small Ink Soft text, naming a group the user put a Contact in; on the Contact page it carries a Muted × to remove it. Never filled with a level's meaning.

### Record Row
The one row for a source record, shared by Content, Search and the search dropdown; Inbox uses its person-first variant below. It keeps Search's two lines (D110): what it says, then where it lives.
- **Grid:** a source logo column, then the two lines.
- **Line 1:** the lead in Body 700 (the title, or a message's sender or "You"), a separator, then the excerpt in Body Ink Soft, all on one line with an ellipsis.
- **Line 2:** in Small: source › account, folder, DM or group · people, any badges, and the date at the right end (D110). People shorten first; the source and date never do. In Content and Inbox, a mail row's people is its sender, "Me", a verified Contact's name, else the address (`mailSenderLabel`, `src/db/contacts/recordContacts.ts`). A row never shows a name the sender wrote in place of the address; the reader shows it beside the address. Context (personal or work) appears only when it is not Mixed, the default.
- **Padding:** 12px top and bottom, 12px left (after a 2px rule slot), 16px right; 1px Outline rule between rows; about 68px tall.
- **States:** hover is Hover Wash; selected is Hover Wash with a 2px Rubric Red left rule; unselected rows have no side rule and no colored title.

**Person-first variant (Inbox).** Inbox's rows lead with the people behind a record, not with a source logo, in two lines in every Inbox view (compact-inbox-density-and-controls D1; Subframe "Inbox density and controls") (`components/inbox/InboxRow.tsx`).

- **Geometry:** at least 60px tall with a 12px horizontal and 8px vertical inset, 2px between the two lines, and a 1px Outline hairline under each row. The row is a button, so its hairline and its 2px leading rule are set on `button.brief-inbox__row` (search.css clears a button row's border and background).
- **Avatar column:** a 42px square as tall as the two lines, 12px inside the row's 2px leading rule, then 10px to the text column.
  - A verified Contact gets their photo, else their initials, on Paper.
  - The user gets a "Me" mark, and a group chat a group glyph.
  - Anyone else gets the neutral person glyph, outlined with no fill, so verified people stand out.
- **Line 1:** the person, the 14px source logo directly after the name, a "|" separator in Small Input, then the subject (or, in a group chat, who wrote), ellipsized subject first; the date at the right end in Mono Muted, Ink when unread. The date and the logo never shrink.
- **Read state is weight alone:** an unread row's person or title is Body 700, a read one Body 400. There is no dot or badge, and a screen reader hears "Unread:".
  - The user's read choice in Brief wins. Otherwise, use the provider's read flag or read point. Incoming Messages and WhatsApp records without verified evidence use the account's fixed unread start. See [Inbox](inbox.md#unread-state).
  - The sidebar's **Unread** filter (`/inbox/unread`) narrows the list to unread items under the current source choice; a row read under Unread stays on the page, drawn read, until the list is read again, while its count drops at once.
  - Opening the record in the reader marks it read in Brief. Each message's **Mark unread** sets that exact record locally unread; U toggles the selected record.
  - Brief keeps the choice locally (`src/db/inbox/recordReadState.ts`, migration 053) and never writes a provider.
  - Calendar, notes and files have no read state and read as read.
- **Line 2:** the excerpt in 14px Ink Soft inside curly quotes, as the source wrote it, on one line. A generated priority summary shows complete wording beside its sparkle. It switches to compact wording as the pane narrows. On hover or keyboard focus, show one line of original wording and preserve the row height.
- **No third line.** The account, conversation or channel moves to the sender card's header. The message count stays in the row's accessible name only. The context and "<Name> wrote last" are not drawn.
- **Who leads** (`rowPerson`, `src/db/contacts/recordContacts.ts`), by the anti-spoof rule (`contactName`):

  | Record | Who leads |
  |---|---|
  | Mail | The sender; for the user's own mail, the first recipient ("To Anna Lopez", "+2" for more) |
  | Direct chat | The other person: a verified Contact's name, else the number, never the chat's own name (WhatsApp can set it from the sender's push name) |
  | Group chat | The group |
  | Calendar occurrence | Its organizer |

- **Unverified people** show by address or number. A number is formatted as People shows a nameless Contact, and a WhatsApp linked id reads "Hidden number". A photo or initials appear only for a verified Contact.
- **Before the Contact pass reaches a record**, a person source keeps the avatar column with a neutral glyph and its chat or sender label.
- **Notes, vaults and files** name no one, so they stay title-first, without the avatar column.
- **Markup:** the avatar is a link to the Contact page, a sibling after the row's record button (never nested in it), so focus restore lands on the record. Hovering or focusing it opens the Intro Card.

**Sender trigger and card** (compact-inbox-density-and-controls D4; `InboxRow.tsx`, `components/inbox/InboxSenderCard.tsx`). The row shows no reason: there is no Why control, no Why panel, no deciding sentence and no "wrote last" line.

- **Trigger:** only the visible sender name is a focusable trigger, a sibling of the record button (never inside it). On a channel or group row the trigger is the writer's name after the separator; the channel name is plain text. A row that names no sender has no trigger. The name is underlined on hover and while its card is open. An unread row draws the name in 700.
- **Opening:** pointer hover after the owned tooltip delay, Enter, Space or a tap. Escape and an outside press close the card and return focus to the trigger. Opening the card never selects the row, loads a body or marks a record read.
- **Card:** the owned Popover is 356px wide at the reference desktop width. It opens 4px under the row at the start of the text column, on Surface with the Outline hairline and `--brief-shadow`. The identity area leads with the displayed Contact. When its profile is available, the avatar, name and identity text form one profile link, with no separate **View profile** text. Hovering the avatar or name, or focusing the link, underlines only the name. The whole link keeps visible keyboard focus. A known unavailable profile has no link. The muted source logo, source name and account, channel or conversation sit outside the link at the bottom right and wrap when long. Drafts & Sent and Starred also name the item's place. A divider separates an editable Contact from **Attention rules**. Reset sits beside the heading only for an explicit override. The full-width `AttentionSetting` keeps Always, By priority and Never, with no second Reset. The **What do these do?** disclosure starts closed and opens its 3 level explanations below the setting. A shared sender gives each holder a separate profile link and no editable setting. An absent or ambiguous sender has no editable setting. No card shows a provenance line.
- **Matched priority** (add-inbox-priorities; `InboxSenderCard.tsx`, `.inbox-sender-card__priorities`): while Priority matching is on and the row's target message matches a priority, show **Matched priority** and each matched priority as plain wrapping text. Active priorities come first in group order, then the others by quadrant and rank. A priority with a Today mark starts with **Today:**. The label and text follow the setting when one exists. They can appear below identity details for a shared sender without an editable setting. They have no control. With no match, or with matching off, the card shows no label, list or placeholder.
- **After a save:** if the row stays in its section, the card stays open. If the row leaves its section, the card closes and a toast names the change ("Anna Lopez set to Never") with Undo. A refused save keeps the previous value with the adjacent alert of `AttentionSetting`.
- **Done for now** (`InboxDoneButton`, `components/inbox/InboxQuickActions.tsx`; add-inbox-priorities 6.2): on Needs your attention rows only, a small (28px) Ghost `IconButton` with the 16px check icon on line 1, just before the date, visible in every state. It is a sibling of the record button, anchored over `.inbox-row__done-slot`: a 28px slot with no height that line 1 keeps before the date, so the row keeps its 60px. It has no box in any state: Muted at rest, Ink under the pointer, and the 2px Focus outline at a 3px offset for keyboard focus. Its accessible name is "Done for now: <row name>". Its help text (`title` and `aria-description`) is "Done for now · The conversation leaves the list and counts as done." On a coarse pointer the slot and the button are 44px wide, and the button starts at the row's top edge. Enter and Space activate it. Done never selects the row, opens the conversation or changes read state. After a saved Done the row leaves, the count in the group’s done toggle goes up by 1, and the toast says "Conversation marked done" with Undo. When the row leaves while the button has the focus, the focus goes to a stable place in the list.
- **More.** Eligible conversation rows show a visible ellipsis at the end of line 1, beside the date. This compact control is a sibling of the record button. The menu uses 16px icons and a divider before Mute conversation. It shows the applicable actions in order: View Contact, Mark as read or unread, and Mute conversation. More never offers Done for now. Escape returns focus to More if the row remains.
- **Open row:** while its sender card is open, the record button uses the existing Hover Wash (`--brief-hover`).
- **Failure:** a failed Done, Undo or Mute keeps the row and shows an alert with Retry in the list head area.

### Intro Card
A small floating sheet that introduces the person behind an Inbox avatar. It opens on about 400ms of hover or on keyboard focus (Radix Tooltip), Escape closes it, and it carries the floating-layer shadow.

- **Content:** the avatar, then the name: Title for a verified Contact, Body 700 for an address or number. Then, in Small Muted:
  - "Not on your contact cards" when unverified;
  - Person or Service · identities · source items;
  - "Here as" the identity this record used, when it differs from the name;
  - the last interaction.
- **Action:** "Open Contact →" in Rubric Red Text, Body 700.
- **Data:** read from `getContact` once per list page, on first open.
- **Never:** CRM actions, a sender-written name, or a photo for an unverified Contact.

### Inbox Sources

- **Trigger.** Use one outlined 32px trigger in the center of the subnav. Show Sources or the selected scope or account name. A narrowed choice keeps the neutral Outline border and uses Hover Wash and Ink. Show one Rubric warning glyph when an enabled account needs attention. The accessible name carries the scope and full status summary.
- **Popover.** Use an Outline border, Float shadow and a width of about 284px. Show All sources, Email only and Messaging only, then providers. Each provider shows its logo, status and count. For multiple accounts, the provider entry opens the account choices and per-account status. Pending and failed counts have distinct marks.
- **Status and actions.** The summary gives priority to the worst enabled status. When all checks are healthy, it describes the oldest successful check. Hover opens the popover after 400ms. Click pins it open. Coverage stays available in Sources. Inbox views opens the nested view menu. The footer keeps Refresh Inbox and shows Open Settings when recovery is available. Refresh Inbox reloads the list.
- **Focus.** Escape from an account or view menu returns to its entry. Escape from Sources returns to the Sources trigger. View navigation gives focus to the destination list.

### Inbox toolbar and list head
- **Split** (compact-inbox-density-and-controls): the list pane takes 3 parts of the width beside the sidebar and the reader 5, so at a 1440px window the list is the 444px reference (with its right rule) and the reader 740px. The list never goes under 444px while the reader keeps half; in a narrower window both take half. At 900px and under the panes stack.
- **Scrolling** (pin-inbox-pane-scroll): in the desktop split, the sidebar rail, list and conversation history scroll independently. The window, toolbar, pane-level pager, reader header and reply tray stay in place at the scroll boundaries. The Threads pager sits below its scroll area. Prioritized section pagers stay with their sections.
- **Subnav.** Use a 46px band with 8px side insets. Keep Prioritized and Standard at the left on All while Starred is off, Sources centered, and the Filters and Sort icon buttons at the right. The Sources trigger shows "All sources" while no source choice narrows the list, and the name of the choice otherwise. Reflow before the controls can overlap.
- **Inbox views** (move-unread-starred-to-filters). The nested menu shows the current view. It lists 3 entries: All, Threads and Drafts & Sent, with the available counts and a check on the current view. All has the check on All with any state of the Unread and Starred filters. The menu has no Unread or Starred entry: they are toggles in the Filters row. Choosing another view uses the existing route, visit state and filter carryover.
- **Sort** (`components/inbox/InboxSortMenu.tsx`, harmonize-inbox-view-controls D4; compact-inbox-density-and-controls D7): the last control in the toolbar, on All and Unread only. Threads, Starred, Drafts and Sent have one order (newest first) and no Sort button. The trigger is a 32px icon button with the swap_vert icon and no label (refine-dock-citations-and-inbox-controls D4). Its accessible name and tooltip are "Sort: <order>". The menu is the owned dropdown, 144px wide with 34px rows, aligned to the trigger's end; each row has its leading icon and the open order a check. All offers Newest (the default), Oldest and Unread. Unread offers Newest and Oldest. The saved keys (`newest`, `oldest`, `unread`) do not change. Oldest puts the conversation with the oldest latest message first. Unread shows every conversation with an unread qualifying message first, then the others; each part is newest first. Brief saves the choice in the profile, never in browser storage. When Unread is saved, Unread uses Newest and its trigger reads Newest; All keeps Unread. A choice of the checked option saves nothing. A new order opens the list on page 1, in Standard and in each Prioritized section, and keeps the open conversation in the reader.
- **Filters button and row** (`components/inbox/InboxFiltersRow.tsx`): the button is a 32px icon button with the filter_list icon and no label. While N filters narrow the list it shows N in Mono beside the icon. Its accessible name and tooltip are "Filters" or "Filters, N active". While its row is open it uses Hover Wash and Ink. The row opens under the toolbar with a 6px vertical and 8px side inset and 4px gaps. On All it holds, in this order: the Unread toggle, the Starred toggle, the People filter and the Attachments toggle, then. The × at the far right clears active filters. Spread available space between the controls. Keep Unread, Starred, People, Attached, the date range and × on one line at 444 px.
- **Unread and Starred toggles** (move-unread-starred-to-filters): 2 on/off toggles before People, compact Ghost buttons in the source trigger's shape. Unread shows the label "Unread". Starred shows the filled star glyph (`StarGlyph`) and the label "Starred". The toggles show no count (refine-dock-citations-and-inbox-controls D4): the sidebar and the Sources menu hold the counts. Each toggle is pressed (`aria-pressed`) while it is on and then uses the active filter treatment. Its accessible name is its label. The toggles open these addresses: both off `/inbox`, Unread `/inbox/unread`, Starred `/inbox/starred`, both on `/inbox/starred?unread=1`.
- **Unavailable with Starred:** while Starred is on, the People filter and the Attachments toggle stay in the row in the unavailable button state, with the reason "Not available with Starred". Turning Starred on clears them. Turning Starred off makes them available again. Prioritized / Standard and Sort do not show while Starred is on.
- **People popup** (`components/inbox/InboxPeopleFilter.tsx`, D5, D6), on All and Unread only: a compact trigger in the source trigger's shape, with the person icon, "People", "Favorites" or the chosen Contact's name, and an expand_more chevron. Its accessible name is "People", "People: Favorites" or "People: <name>". While a choice is made, the trigger uses the active filter treatment. The popup is the owned Popover, about 256px wide, 4px under the trigger. Its head is pinned: **Attention settings…** (tune icon; a link to `/attention-rules`) over a rule. Under it only the choices scroll (240px at most): a sticky "Search people…" field, **Everyone** (pressed while there is no People choice; it clears People only), **Favorites** with the Favorites count (no number while pending or failed), a rule, then the first 10 Contacts, or up to 10 matches 200ms after typing stops. The popup says "Searching Contacts…", "No Contacts match." or, as an alert, "Contacts are unavailable." A choice closes it. Favorites and one Contact are mutually exclusive; the address uses `people=favorites` or `contact=<id>`.
- **Attachments filter** (D6), on All and Unread only: an on/off toggle in the Filters row after the People filter, a compact Ghost button in the source trigger's shape with the attach_file icon and the label "Attached". Its accessible name is "Attached", and it is pressed (`aria-pressed`) while the filter is on. While on, it uses the active filter treatment. A conversation is listed when one of its held messages has a file that the reader lists as an attachment; an image that the reader draws in place (an image part with a Content-ID, such as a signature logo), a sticker and a deleted file do not count.
- **Active filter** (harmonize-inbox-view-controls D11): a filter trigger that narrows the list (a source choice other than All sources, Unread or Starred on, a chosen Contact, Attachments on) keeps its compact Ghost shape and neutral Outline hairline. Use Hover Wash and Ink for its value ("Email only"). An inactive trigger uses Ink Soft. Use Press Blue for hover and keyboard focus.
- **List title and summaries.** Use a 56px title band with 16px side insets and a 24/30 Newsreader heading. Use the sidebar New message action to open the compose panel. The title is Inbox on All in every state of the Unread and Starred filters. All omits the routine scope and counts line. Unread retains its membership explanation, scope and counts below the subnav. Mark all read stays available under its existing scope and count rules. Preserve Drafts and Sent tabs, source guidance and specific notices.
- **Prioritized sections.** Needs your attention starts open. For your information and Muted by rule start closed and stay pinned at the bottom of the list. All three headers use regular beige (#F4F1EA light, #49443C dark). Priority and Always subheadings use gray (#EEEFF0 light, #343638 dark) and show their conversations immediately. All header colors stay stable on hover. Each subheading shows the unread conversation count. With done conversations, hovering the heading or focusing its action reveals **Show done items (N)** in the count’s place.
- **Pinned lower headers** (add-inbox-priorities D11, task 6.5; `inbox.css`): `.brief-inbox__prioritized` is the scroll container. The For your information and Muted by rule headers stick to its bottom edge, stacked, Muted by rule last: `position: sticky`, `bottom: 0` for Muted by rule and `bottom: var(--brief-inbox-band)` (38px: the 36px toggle and its two 1px rules) for For your information. The rows scroll under them. A header leaves its pin when the scroll reaches its own place, so it never covers its own rows and the last row above it shows in full at the end of the scroll. The two lower `section`s use `display: contents`, so each header sticks inside the whole scroll container; each section stays a named region. A bottom scroll padding of 2 bands keeps a row that keyboard focus reaches clear of the pinned headers. A pinned header keeps its counts and its expand control. The DOM order and the Tab order do not change. With no overflow, the headers follow the rows. When the user opens For your information or Muted by rule from its header and the section's first row is not in view, the pane scrolls that header to its top once, after the section's first page is in the DOM (`components/inbox/revealInboxSection.ts`). The scroll is instant under reduced motion, and the focus stays on the header button. A collapse, a page change, a refresh and an open that the app does itself do not scroll.
- **Pager** (`components/inbox/InboxPager.tsx`, D10): show a Small Muted range label and compact Previous page and Next page buttons. Standard, Starred, and Drafts & Sent show the range and total below the list. Each open Prioritized section with results shows a short range such as "1–25 conversations" at the end of its heading. Its accessible label includes the page number and known total. A single page shows the range alone. A closed, loading, or empty first page shows the section count when available.
- **Favorites** (D5): under People, Favorites lists the conversations in which at least one current Favorite takes part. Zero Favorites gives an empty list with its own text ("No conversations with a Favorite for this selection."), never the unfiltered list.
- **People notice and filtered empty states:** when the chosen Contact is deleted or merged, or an address names a Contact that is gone, the People filter clears and the list returns to the source choice. A status line under the list head then says "The chosen Contact is no longer available. The People filter is cleared." The line stays until the user chooses a Contact or uses Clear filters. Under People, an empty list names the Contact: "No conversations with <name> for this selection.", on Unread "No unread messages in Inbox with <name> for this selection.", and in Needs your attention "Nothing with <name> needs your attention for this selection." A Contact whose name is not yet read shows as "this Contact". Under Attachments, the same texts read "with attachments" ("No conversations with attachments for this selection."), and with both filters "with <name> and attachments".
- **Threads** (`components/inbox/InboxThreadsView.tsx`) lists the Chat thread cards in the list pane for the Slack and Messages accounts under the source choice, and opens a thread's root in the Inbox reader, never a Chat page. A choice with neither says why in one line: WhatsApp replies are quotes; mail threads stay in their conversation, with a compact Secondary *Show Messaging only*.
- **Drafts & Sent rows** use the person-first Record Row led by "To …"; the sender card's header names the account and the place ("Gmail · Work · Saved in Brief", "Gmail · Work · Draft in Gmail"). A local chat draft opens its editor in the reader pane. A Gmail draft's reader offers **Edit draft** (the reader's one Primary, compact) beside a Secondary Open in Gmail, and opens the Gmail composer in the reader pane; an Apple Mail or Outlook draft reads "This draft is edited in Apple Mail." (or Outlook) in Small Muted above the reader and offers no editing.

### Inbox priority groups

Needs your attention lists its conversations in priority groups while Priority matching is on and at least one priority is active (add-inbox-priorities D7, D8, D11; `components/inbox/InboxPriorityGroupHeader.tsx`, `InboxPage.tsx`, `inbox.css`). The group order and the done counts are in [Priorities](priorities.md) and [Inbox](inbox.md).

- **One row shape.** Every Inbox list uses the same entry: `li > [subheader] > div.brief-inbox__item`. The `li` is the entry. `div.brief-inbox__item` is the row's own positioned box, with `data-row-id`. A group with a done toggle uses a separate heading wrapper with `role="presentation"`. Other group headings sit above the first row’s box in its `li`. So the list counts conversations only, and the row's positioned parts and hover rules never reach the band.
- **Subheader** (`InboxPriorityGroupHeader`): a quiet band exactly 30px tall (border box, the 1px Outline rule under it included) with a 4px top, 22px right, 0 bottom and 20px left inset, lined up with the row's text. The title and the done toggle are centered in the space under the top inset, so the band's height never depends on the font's line box. Its fill is lighter than the section band: Paper mixed 40% into Surface (`color-mix`). The Always band has the Surface fill with no tint. The text is an `h3` (one level under the section's `h2`, so a screen-reader user moves between groups by heading) in Small Ink Soft, on one line with an ellipsis, and the full text in its `title`. A priority with a Today mark starts with "Today:" in Ink 700. The group of waiting conversations that match no active priority says "Always". The band is not focusable and is not a button.
- **First row of a page.** The list shows one page at a time, so the first row of each page names its group, also when the group began on the page before. A subheader shows where the group changes between rows.
- **Show done items / Hide done items** (`InboxPriorityDoneButton`): at the band's end, a Ghost `Button` labeled "Show done items (N)" when collapsed and "Hide done items (N)" when expanded. The button appears when the count is above 0. It is small underlined text in Small: Muted at rest, Ink under the pointer and while its done rows show, with no box in any state. Its 24px target fits the band under its top inset, so the band keeps its 30px. Keyboard focus draws the 2px Focus outline inside the button (offset -2px), so the ring stays inside the band and a filled row under the band cannot cover it. It carries `aria-expanded`, and `aria-controls` names the done rows while they show. Activating it shows the group's done conversations; activating it again hides them.
- **Done rows.** The shown done conversations appear directly below the group’s subheader, before its waiting rows, each in its own `li` with the same row box, marked `data-done-row` and `data-row-id="done:<key>"`. A done row has the Paper background when it is not selected, the lead, subject and excerpt in Muted, and the avatar at 60% opacity. The record button's accessible name has a hidden "Done:" before the row's text, after the hidden "Unread:" when the row is unread ("Unread: Done: …"). The filled square and the hidden text mark the row as done, not the color alone. A done row opens its conversation like any row.
- **Take back a Done** (`InboxUndoDoneButton`): where a waiting row has its Done button, a done row has the same 28px button filled: Ink fill and border, the Surface check icon, also under the pointer. Its accessible name is "Undo Done: <row name>". Its help text is "Undo Done · The messages of the last Done wait again." It is visible at rest. It takes back the conversation's last Done only; messages that an earlier Done covered stay done. After it, the focus goes to the next done row of the group, else to the group's done toggle, else to the list.
- **A group with only done conversations** shows as its own `li` that holds only its band, with the done toggle, at its group-order place, and its done rows follow that `li` while they show. With matching off or no active priority, only the Always band can show, after the last waiting row on the last page, and only with a count above 0.
- **Failure.** When a done list cannot be read, the group shows `<p role="alert">` in the list guidance style, "Could not load done conversations.", with a Retry `Button`. The toggle stays expanded. Retry is disabled while its read runs and moves the focus to the group's done toggle.

Keep the Prioritized section heading text in Ink on hover.

### People tabs, board and tooltip (restructure-people-three-tabs)
- **Tabs:** Review (with its count), Attention rules and All contacts are Scope Tabs under the People header. The header holds Identities (Ghost) and New contact (Primary) on each tab.
- **All contacts row:** a 4-column grid: who (avatar, name in the Title role, facts in Small), the read-only attention cell (Level Mark and "‹level› · from ‹source›"; a personal choice in Ink bold as "‹level› · set for ‹first name›"), the last interaction, and **Manage attention** (Secondary, compact, tune icon). Manage attention shows on row hover and row focus and is always in the tab order.
- **Group picker:** a compact Secondary trigger with the group icon opens the owned dropdown with All groups, Favorites, each Group's name, origin and count, No group and Unknown senders. Never a native select.
- **Board column:** a 2px Ink top rule, the level in the Title role and a Mono count. Columns stack below 900px in the order Always, By priority, Never.
- **Board card:** Paper with the Outline hairline; an open card has an Ink border. The head is a chevron, the name and a Mono count; the foot holds **Move** (Secondary, with the level menu) and the rename and delete icon buttons.
- **Chosen for one person:** a dashed Outline block with a Small bold title and a Mono count. Each row has the avatar, the name, **Move** and **Reset to group** (Ghost). A highlighted row has the Hover fill.
- **Temporary record:** a 2px dashed Ink border on the Hover fill, "Not saved yet" in the brand text color, one Secondary button for each other level with an arrow toward its column, and **Keep at ‹level›** (Ghost, pin icon).
- **Notice:** an Ink hairline on the Hover fill with the change in Small, then Undo and Back to All contacts (Ghost).
- **Attention source tooltip:** the owned Tooltip, 200 to 300px wide. A title row (Level Mark and the level), one row for each source with its level, the deciding row in Ink bold with a check, and one rule line in Muted Small.
- **Preview rail:** 300px on Paper. A Label title, 3 count tiles (Attention in the brand text color), rows with the sender in Small bold, a Label section tag and one line of text; a changed row has the Hover fill and "Was ‹section›" in Mono.
- **Review:** a queue column (sections with a Small bold title and a Mono count; the selected row has the Hover fill) and one decision card: 4 answers in an Outline list, each with a Mono key cap, a title and one action button; the selected answer has the Hover fill.
- **Suggestion review:** the name field, reason, supporting conversations and coverage, members with Remove (an added member reads "Added by you"), the always-visible contact search with Add on each result, and the Always / By priority / Never Segmented control with its immediate-effect note. **Create group** is the one Primary action; success shows only from the receipt.

### Stars

Every star control (Inbox row, Inbox reader, exact-message Star and the compact favorite button) uses these states and no others (unify-inbox-stars D7):

| State | Glyph | Color |
| --- | --- | --- |
| Not starred | outline | Muted |
| Not starred, pointer on the star | outline | Ink |
| Starred | filled | Ink |
| Starred, pointer on the star | filled | Muted |
| Keyboard focus | as its state | 2px Focus outline, 3px offset |
| Unavailable or disabled | outline | Input |

- **One control.** A conversation has one star control on its row. Its reader has one star control too: the conversation star for Slack, WhatsApp and Messages, and the selected message's exact-message star for Gmail, Outlook Mail and Apple Mail (unify-inbox-reader-headers D3). A mail reader shows no conversation star; the row star follows the message star. The conversation control is set when the conversation has a star of any origin (a source star, an exact-message star or a Brief star). No read-only star replaces the control or stands beside it. The names are "Star" and "Remove star"; the reader tooltip adds " (S)", and in a mail reader S stars or unstars the selected message only. S acts in the Inbox reader only: a mail thread in the Assistant, on a Contact page or in Knowledge shows the same header and leaves S alone. While a Brief-local "not starred" choice hides a source star, the tooltip and accessible description add the origin ("Star · Still starred in Slack").
- **No box.** The star button has no background and no border in any state. Target sizes do not change: 28px on a row, 32px in the reader, at least 44px for a coarse pointer.
- **Row layout.** The order is the date, the star, then More at the row's end edge. At rest, More and an unset star take no space (`display: none`), so the date sits at the end edge, or directly before a set star. Row hover, focus inside the row (by keyboard or by pointer), an open More menu, an open sender card, or a coarse pointer shows the star and More, and the date moves toward the start. More keeps its place until its menu gives focus back to it. The row's height does not change. `--inbox-row-action-space` is 0 at rest, 28px with a set star and 60px while the controls show.
- **More.** The row's More button has no box either: Muted at rest, Ink under the pointer and while its menu is open. The reader and message toolbar More buttons keep their current look.
- The reader retains its S shortcut. A failed save restores the previous state and shows Retry.
- **Never** Rubric Red or a third color for a star, and never a "not starred" mark for a source whose stars are unknown.
- The filled star is an inline SVG (`StarGlyph`, `components/inbox/InboxStar.tsx`) because the bundled icon font has no FILL axis; it moves to `Icon` when the font gains one (Adoption Status, "Still open").
- On Starred, the sender card's header names every origin ("Starred in Gmail", "Flagged in Apple Mail", "Starred channel in Slack", "Starred in Brief"); the row has no third line.
- **Row read action.** More shows Mark as read or Mark as unread on an eligible conversation. Mark as read saves the choice for all unread qualifying messages. Mark as unread targets the row's message. The action changes Brief's local read state. A failed save restores the row and offers Retry.

### Inbox reader

The shared live reader (Inbox, Knowledge, the Assistant thread pane and the
Contact email pane) uses one header for every source (unify-inbox-reader-headers;
Subframe canvas "Reader header — one header for all sources"). Line 1 has the
source logo, the source name and the account; the Messages reader shows the
conversation kind in the account's position. The end of line 1 has, in this
order and only where each exists: the date (Small, tabular figures), the
underlined "Open in <source>" link (Small, Ink Soft, Ink on hover), the
conversation star, Expand reader and Close. The source and account shrink with
an ellipsis; the items at the end never shrink. Line 2 is the title. A detail in
this frame draws its "Open in <source>" link on line 1 and no button below its
body; a standalone detail keeps its Secondary button. Mail has a wrapping 28px
Newsreader subject, then sender, recipient summary and Message details
disclosure, with the selected message's actions at the end of that line.
Keep the existing three-line title bound, full accessible heading and native title
tooltip so long subjects leave the history and pane controls reachable.
Message details retains full addresses and the exact date. The selected message
supplies these facts from its inspected detail. Other expanded messages retain
their own envelopes. Chat has a conversation or channel heading and no mail rows.
Inbox keeps one star control and the S shortcut in each reader: the
conversation star for a chat, and the selected message's star for mail. Ask has
no Inbox star.

**Mail attachment chips** (unify-inbox-reader-headers D4; Subframe canvas "Mail
attachments — compact treatment", option B; `MailAttachmentChips.tsx`): Gmail,
Outlook Mail and Apple Mail show a message's files as one row of 28px chips
below the body, with 8px gaps, under an Outline rule. The row wraps and has no
visible heading. A ready chip has an Outline border, a 16px paperclip, the
filename in Ink (Small, cut with an ellipsis at 240px), the size in Muted and a
chevron menu with Reveal and Save a copy; Hover Wash under the pointer. A file
that is not ready has a dashed Input border, a Muted filename that is not a
button, a state icon, and one icon button (Retry download, Reconnect to retry or
Cancel download) whose tooltip gives the state and its explanation. The chips
show no MIME type and no byte count. Slack, WhatsApp and Messages keep their
attachment rows with the blue filename button.

Inset chat message thumbnails by 12px, including direct messages and compact replies. Start the body directly below the sender. Keep message actions outside that gap. Set reaction counts to Ink at rest and on hover.

**Compact mail header** (compact-inbox-density-and-controls D9): a 12px top and
20px side inset and 4px between its lines. Line 1: the source logo and account,
then the date, "Open in <source>", Expand reader and Close at the end, with no
star. Line 2: the 28/34 Newsreader subject alone. Line 3: the history
disclosure ("2 earlier messages" with Show / Hide, and the existing earlier, later
and other labels), under the subject and above the envelope. Then a thin rule and
the envelope: the sender in Body Line 700, the recipient summary with its
Message details disclosure, and at the end the selected message's actions
(Star, Reply, Mark unread and, for Gmail and Apple Mail, More). The time is on
line 1. The body starts 6px below
the envelope, at the header's 20px side inset, and a plain-text body keeps a
640px measure (the expanded reader keeps its 760px column).

Eligible readers end with a collapsed, full-width 36px reply opener. This local
control uses Press Blue with contrasting ink at rest. Under the compact mail
header the tray is the pane's footer: its top rule spans the pane, and the closed
opener sits 12px from each edge and from the bottom. The closed opener reads
"Reply to <first name>…" (or "Reply all to <first name>…") when the reply goes
to one person: a mail sender or a 1:1 chat. An address with no display name
shows whole. A group, a channel or a reply to several people shows its whole
label. The full label stays its accessible name. Open the tray to use the
existing source composer. Keep its editor mounted during collapse. Limit the
tray to 60% of reader height and scroll its editor. Keep save/send feedback
visible when collapsed. Block collapse while a blocking error needs the editor.
Apple Mail currently has no eligible composer. Show its reason in the footer
without a tray. Local chat drafts without sending use a neutral opener.

Inbox offers Expand reader and Restore split view above 900 CSS pixels. Hide the
mounted list in expanded mode. Keep app navigation and the reader mounted. Limit
the expanded reading column to 760px. Preserve the visible record and its viewport
offset through width and tray changes. Close or a different opening resets width
mode. A breakpoint transition retains the opening's explicit choice. Escape closes
a nested popup first, then the reply tray, then restores split width, then closes
the reader. Ask retains its existing width. Do not add Previous/Next/Latest or a
pane-header read toggle.

Full-page Content titles retain Display and their complete wrapping title. Labels/mailbox/source flags are inspectable in collapsed Import details. A ready PDF filename delegates the mounted local PDF owner; without a matching ready owner, it stays unavailable with guidance to open the full record. Separate Reveal remains available. Other ready files reveal in Finder, and unavailable files remain disabled with state guidance. Opening Drafts or Sent marks nothing read.

An email body stored as HTML shows in its original view in every full reader (native-email-rendering): the email's own page, sized to its content, on an 8px rounded `--brief-email-paper` surface. That surface is white in both themes. The email keeps its own colors and its light design in the dark theme, and Brief's header, actions and reply box around it keep the theme. Only a wider-than-pane email scrolls sideways, inside its frame. While the email is prepared, a 160px placeholder holds its place; the Markdown body shows only when there is no original view.

### Gmail composer
`components/compose/MailComposer.tsx`, plain text, type roles and `ui/` controls only. Inline it sits under the message it answers inside a 1px Outline border; in the Inbox reader pane (New message, Edit draft) it fills the pane. Rows divided by 1px Outline rules, each a Label head and a Body Line value: From (read-only text; a New message with several sendable accounts offers a `ui/dropdown-menu` until its first save), To, Cc and Bcc as recipient chips (`compose/RecipientField.tsx`), Subject, then the message (Body, `aria-label` "Message"), the attachment list (name in Body Line, size in Small) and a footer: the status in Small, Attach, Discard, Close and **Send**, the region's one Primary. Each recipient is a chip with its name (or address) and a remove icon; typed text becomes a chip on Enter, comma, semicolon, Tab or leaving the field, and two or more typed characters list up to 8 local suggestions ("{name} · {address}") under the field. Separate compact Ghost *Cc* and *Bcc* links sit at the end of the To row, and each opens its own row only. An entry that is not an address stays as a marked chip (dashed Error border and text), is announced politely ("Not an email address: {entries}") and holds Send. In the Inbox reply box there is no summary line: From, To and any Cc show before the draft exists, To and Cc read "Loading recipients…" until the reply preview answers (Subject waits too), and a reply's Subject stays behind a compact Ghost *Edit subject* link beside Cc and Bcc (Forward always shows it). A reply or forward's quoted original sits inside the message as text. Section names: "Reply", "Reply all", "Forward", "New message", "Edit draft".
- **Copy** (exact): "Saving…", "Saved to Gmail", "Not saved", "Retry", "Sending…", "Undo", "Message sent", "Not sent", "Send again", "Check again", "Gmail is busy. Try again.", "This draft is no longer in Gmail.", "Keep as new draft", "Gmail allows attachments up to 25 MB.", "A file could not be read.", "Saving from Brief keeps this draft as plain text.", "Add a subject to save to Gmail.", "Correct the marked addresses.", "Brief could not tell whether this message was sent.", "Not sent — Gmail did not send it." (Brief found the draft still in Gmail after an unknown outcome), "Sending is unavailable right now. Your text stays here.", "Reconnect this Google account in Settings. Your text stays here.", "This Gmail account is no longer connected. Your text stays here.", "Write a message to save it to Gmail.", "Remove" (named "Remove {name}"), "Loading recipients…", "Not an email address", "Not an email address: {entries}", "Edit subject", "Cc", "Bcc", a chip's remove control "Remove {name} ({address})" ("Remove {address}" without a name), the suggestion list "{label} suggestions".
- **Leaving** (`ComposeLeavePrompt`, shown by the composer's own Close or Escape and, on a navigation, by the one app-level `ComposeGuard`): when the last changes could not be saved, "Your last changes are not saved" with "Gmail keeps this draft as it was last saved." and **Keep editing** (Primary, focused) / Leave anyway. "Message sent" and "Not sent" show as the app's toast.

Conversation rows retain the two-line person-first composition and verified Contact treatments. Their qualifying-message count is in the row's accessible name only; their preview/date come from the latest held message in either direction. The group is drawn unread when any qualifying member is unread. Page labels name conversations; the All and Unread list heads, the sidebar's unread counts and source coverage continue to count messages.

The compact mail reader places the selected email's exact-message actions beside its title. It shows other held messages behind one Small Show/Hide history strip. It must not add a separate selected-message toolbar or repeat the thread subject in the collapsed history strip.

There is no Previous/Next/Latest target row, header read toggle, duplicate Email thread heading, visible selection banner or routine held-message/import-status line. Exact selection retains an accessible anchor. The selected email's controls stay visible in the shared header. Other per-message controls reveal on hover/focus and remain directly available on compact/coarse-pointer layouts. Mail disclosures and toolbars are siblings; only the selected body opens initially. Slack uses round avatars and a flat compact transcript; Messages/WhatsApp use bounded white incoming and ink outgoing bubbles with inverse text, including MarkdownViewer, links and quotes. Attribution sits outside the bubble; consecutive sender runs show one time after the final bubble. Edited/Forwarded facts remain visible outside hidden attribution. Each record retains its independent actions and accessible full timestamp. Selected anchors and hidden gaps break runs. Slack/iMessage replies expand independently behind an Outline rule using bounded context-neutral history; WhatsApp retains quotes. Long histories retain Virtuoso/manual boundaries and anchors. In narrow windows the reader replaces the list. Close/Back restore the group; U targets the selected record.

Other source readers use document, event, card or file hierarchy: Notes and Obsidian retain Markdown/provenance/warnings; calendars retain actual time zones and attendee responses; imported contact cards retain source fields and conditional association links; Drive separates held metadata from temporary online previews. Technical Import details starts closed; source-state warnings remain visible.

In the shared Inbox and Ask reader, expanded Slack and iMessage replies use a flat row. Each reply shows a 36 px avatar beside the sender, timestamp and first line. Wrapped text stays in the text column. One Outline rule connects the disclosure and its reply list when the original is held. The reply list shows paging controls when more history is available. In the Inbox Thread, a tall original scrolls inside at most 40% of the Thread, so that the replies stay in view.

Each held Slack, iMessage and WhatsApp message in a live reader has one toolbar (`ChatMessageActions`). Its order is Star, React (Slack and WhatsApp only), Reply (Reply in Messages for iMessage), Mark unread, Show more. A Slack reply in a Thread that shows its own reply field has no Reply: that field already replies in the thread. The Thread's original message keeps Reply, and so does a reply in an expanded discussion or in the Threads feed, where no thread field is present. Show more holds Open record and, for a message with held text, Copy message, which puts that text on the clipboard as Brief holds it and confirms with a toast. iMessage, mail and frozen Ask copies have no React. Revealing the toolbar requests nothing. In the Inbox chat history, with a fine pointer in a window wider than 700 px, the toolbar floats over the top-right edge of the message row, half above the row, with an Outline border and the Surface background. It is the same for incoming and outgoing messages and holds no space while hidden. Below a day label, or on a message near or above the top edge of the history, it stays inside the row at the row's visible top. A freshly opened message sits 24 px below the top edge, so its raised toolbar is whole. At rest, a starred message shows only its star, without a frame, and the rest of the toolbar lets the pointer through to the message above. Narrower windows and coarse pointers keep the inline strip. In an expanded discussion, the action slot sits beside the attribution when space permits. A compact reader or coarse pointer places the slot below the body. For Contact message layout and pointer behavior, see [Contact conversation](designs/contact-conversation.md).

Slack, iMessage, and WhatsApp show one chip per emoji with its reaction count. Hover or focus shows who used that emoji and how many names are unavailable. Activate the chip to open the same attribution with available Contact links and, in Content details, stored times.

**Reactions from Brief** (add-emoji-reactions-and-picker; reasons in its design, D6). A live Slack or WhatsApp message adds these rules. iMessage messages and frozen Ask copies keep the chips only.

- **React** in the toolbar, and the **add-reaction control** at the end of a reaction row that has chips, open the emoji picker. Both are bundled icons through `IconButton`. A Slack picker also lists that workspace's custom emoji, and a WhatsApp picker lists none. Brief sends a reaction only when the user chooses an emoji. After the choice, focus goes back to the control.
- **Own reaction:** a chip that holds the user's own reaction is marked, and its accessible name ends with ", you reacted".
- **Pending and not confirmed:** a requested reaction counts in its chip, or draws its own chip, with a pending mark until the source's own data holds it. When Brief cannot know whether the source received it, the chip shows a not-confirmed mark, and the chip details offer Dismiss. Brief never sends it again by itself.
- **Pending removal:** a requested removal takes the user off the chip at once. When other people also use that emoji, the count goes down by 1. When the user was the only one, the chip stays at 1 until the source confirms. The chip shows the pending mark and no own mark, its accessible name ends with ", pending removal" (", removal not confirmed" when Brief cannot know), and its tooltip says "Pending removal" or "Removal not confirmed". A failed removal changes no count.
- **Chip details** keep the attribution and add one action for the user's own reaction: "Add your reaction" when the user has not used that emoji, "Remove your reaction" when the user has. There is never an action on another person's reaction. While the chip's own request is pending or not confirmed, the action is unavailable with its reason.
- **WhatsApp** holds one reaction per person on a message: a new emoji replaces the user's earlier one.
- **Failure line:** a refused or unsent request draws one line under the reaction row, "<emoji> <reason>", with a Dismiss text button. Dismiss sends nothing. A new request for the same emoji replaces the line.
- **Unavailable:** when the message, account, conversation or helper cannot take a reaction, React is unavailable with its reason. The reason texts are plain sentences, for example "This conversation is archived." or "This version of the helper cannot send reactions."
- **Contact history** rows draw no chips. A request there shows as one small pending or not-confirmed line with the emoji ("Waiting for Slack to confirm the removal." for a pending removal), and a failure shows the same failure line.

A source body keeps its source's formatting (preserve-source-formatting). Each line break of the stored body shows as a line break. An Ask answer keeps standard Markdown paragraphs. Nested bullets use `•`, `◦` and `▪` by level. An Obsidian callout is Paper with a 1px Outline border: its type in Label and Muted, its title in Body 700, then its text. A callout has no icon and no type color. An Obsidian highlight is Hover Wash behind Ink text. A Slack mention is Body 700 in Ink. In a chat message, a body list and a quote end with the 8px space of a paragraph. A quote keeps its 12px space above.

### Priorities page
The home route `/` (add-inbox-priorities D10; `pages/PrioritiesPage.tsx`, `components/priorities/`, `styles/priorities.css`). The page draws its header, the new-day band and the 4 quadrants only: no tasks, time blocks, capacity, week or calendar. What the page does is in [Priorities](priorities.md).

- **Header** (`.brief-priorities__header`): the Display title "Priorities" at the left, with a 12px gap and wrapping. While a line has a Today mark, **Clear today's focus** (a compact Secondary `Button`) sits at the right; with no mark it is absent. A clear that does not save shows "Could not save. Try again." beside the button. When the button or the band leaves and the focus falls to the page body, the title (`tabIndex={-1}`) takes the focus.
- **Matcher status line** (`PriorityMatchingStatusLine`, `.brief-priorities__status`): one quiet line under the title in Body Line Muted. Idle, no saved key, and a status that is not read yet draw no status; the page then shows its description in that place, in the same style: "Your priorities decide which messages Inbox shows under Needs your attention." Ranking shows "Ranking messages for priorities · N of M". Classification shows "Matching N of M messages". A corpus above the supported limit shows "The Shortlist model cannot rank this many messages in one run." Paused, off and refused-key states keep their existing line and Settings link. A visually hidden polite live region (`role="status"`) stays mounted, so matching count changes are not announced.
- **New-day band** (`PriorityDayPrompt`, `.brief-priorities__day-prompt`): between the header and the quadrants, a Paper strip with an Outline rule on top (the grid's top rule closes it), at least 52px tall, with an 8px × 24px inset and a 12px gap. It holds one sentence in Body Ink, "Earlier Today ticks and done counts are still set.", which labels the band (`role="group"`), then **Keep** (compact Secondary) and **Reset** (compact Primary). Both buttons are disabled while the answer is in flight. A failed answer shows "Could not save. Try again." under the sentence and turns the buttons on again.
- **Grid** (`.brief-priorities__grid`): 2 equal columns under an Outline top rule, in the order Urgent and important, Important and not urgent, Urgent and not important, Neither. At 900px and under, the quadrants stack in one column in the same order.
- **Quadrant** (`PriorityQuadrant`, a `section` named by its title): a 24px inset, a 12px gap and an Outline rule at its bottom; the left quadrant of each row has an Outline rule at its right. The head is the title in Label Muted uppercase (`h2`) over the subtitle in Title Ink ("Do these.", "Build toward these.", "Keep off my desk.", "Someday."), and at its end the "Today" column head (48px, Label Muted, centered, hidden from assistive technology because each mark has its own name). The 2 important quadrants are on Surface. The 2 not important quadrants (3 and 4) are the quiet row on Paper (`.brief-priorities__quadrant--quiet`). A move out of a quadrant that does not save shows "Could not save. Try again." under its head.
- **Line** (`PriorityLine`, `.brief-priorities__line`): at least 44px tall, a 4px side inset, an 8px gap and an Outline rule under it, with Hover Wash under the pointer. In order: the drag handle, the text, Remove, and the Today mark.
  - **Drag handle:** a compact `IconButton` with the 18px `drag_indicator` icon in Muted, named "Move <text>", with the grab cursor (grabbing while held). Only the handle starts a drag, so selecting and typing in the text never do. The held line stays above the lines it passes and has Hover Wash. The lines it passes slide in 150ms, and not at all under reduced motion. The keyboard path: Space or Enter picks the line up, the arrow keys move it (Up and Down in its column, Left and Right in its row), Space or Enter drops it and Escape cancels. A polite live region says each new place, for example "Ship it, position 2 of 3 in Neither".
  - **Text:** a one-row `textarea` that grows with its text (`field-sizing: content`), at least 44px tall with an 11px × 4px inset, no border, a transparent fill and Body Line Ink. A long priority wraps and is never cut. The shared focus outline marks the field, at a -2px offset. Enter saves and never inserts a line break; Escape restores the saved text.
  - **Remove:** a compact `IconButton` with the 18px `close` icon, named "Remove <text>". It shows while the pointer is on its line or the focus is in the line, and always on a device with no hover.
  - **Today mark:** a 48px cell at the line's end, a `label` that holds the owned square checkbox, so the whole cell toggles the mark. The checkbox is named "Today: <text>" and shows the saved state only.
- **New line** (`.brief-priorities__line--new`): the last line of each quadrant, with a 32px space where the handle sits, so its text lines up with the text above. Its field is named "New priority in <quadrant>" and shows the Muted placeholder "Write what matters…". Enter adds the text last in the quadrant and keeps the focus in the field. In an empty quadrant the new line reads as a whole line: the space holds a Muted `drag_indicator` for the eye, the line has an Outline rule under it, and its end has a Today mark named "Today: new priority in <quadrant>". A priority added with that mark set is saved with a Today mark.
- **Notices:** a refusal or a failed save shows under its field in the shared field error style (Small, Error, 3px Error rule; `role="alert"`, linked by `aria-describedby`): "The limit is 20 priorities.", "A priority needs some text.", "A priority holds at most 200 characters.", "This priority no longer exists." or "Could not save. Try again." A refusal keeps the typed text. A failed edit shows the last saved text. Typing clears the notice. A first read that fails shows "Could not read your priorities." with a Retry button in place of the quadrants, with no error code. A read-back that fails after a saved move shows the same line above the quadrants and lets moves start again. After a saved Remove the focus goes to the next line's text, else the previous line's, else the quadrant's new line, unless the user moved the focus elsewhere. Keep and Reset in the new-day band, while off, use `aria-disabled`, so a focused button keeps the focus.

### Status Mark
An 8px square and a Small label, used wherever a source, account or job reports its state.
- **Connected / done:** filled Ink square, Ink label ("Connected · checked 2 min ago").
- **Working:** half-filled Ink square ("Importing · 1,240 of 5,000").
- **Off:** hollow Muted square, Muted label ("Not connected"). A queued app is hollow too: "Waiting · starts after Mail" (an Apple app behind another on Apple's shared queue).
- **Failed:** filled Error square, Error label that says what failed.
- **Needs a macOS permission:** Rubric Red Text label naming it in full ("Needs Full Disk Access").
- Never a tinted pill, never green, never an abbreviation like "FDA".
- **Level mark** (add-contact-management): three 8px squares in a row for a group's or Contact's level: three filled Ink for Forward, two for Usual, one for Quiet, the rest hollow Muted; the level's name is its label (shown, or its accessible name). Ink only: a level is never a color.

### Toast
One short notice at the window's bottom right, from the one `ToastHost` (`components/ToastHost.tsx`; `showToast` in `lib/openInSource.ts`). It is Paper text on Ink at 88%, a status region (`role="status"`, polite). A new toast replaces the shown one; toasts never queue or stack.
- **Message only:** it shows for 2 seconds and takes no pointer.
- **One action** (prioritized-attention-by-turn): a toast can carry one optional action, for example Undo after Done for now or after a change that moves a row. The action is a strong `InlineAction` in the toast's inverse ink (Paper). The toast shows for 8 seconds unless the caller gives another time. The timer pauses while the pointer is on the toast or the focus is in it, and runs its full time again when both leave. The action runs once and closes the toast. Escape in the toast closes it and does not run the action.
- **Never** more than one action on a toast.

### Containers
- **Corner Style:** square (0px).
- **Background:** Surface on Paper, or none: a section is a Title over a rule.
- **Shadow Strategy:** none at rest (see Elevation & Depth); Float only for dialogs, sheets, menus and tooltips.
- **Border:** 1px Outline. Side rules follow the Side Rule Budget.
- **Internal Padding:** 16px for inline blocks, 24px for dialogs and sheets.

### Inputs / Fields
- **Style:** 1px Input border, Surface background, square, 36px tall (32px compact), 0 × 10px padding, Body type; the label above in Body 700, 8px gap; a hint below in Small. Selects use the owned square trigger with a chevron, radios and checkboxes the owned square styles: never native chrome.
- **Top-bar search:** a 1px Outline border on the Surface bar, 34px tall to match the Assistant button, Body type, with a Mono shortcut hint that has no border.
- **Focus:** 2px Press Blue outline, offset 2px.
- **Error:** Error text below the field with a 3px Error left rule; **Disabled:** Muted text, dashed Input border.

### Settings: brand, then account, then app
Settings follows how people hold their accounts. A person thinks "my Google account" or "my iCloud", not "the Google Calendar connector", so Settings is grouped by **brand**, each brand lists its **accounts**, and each account lists the **apps** Brief reads from it.

**Frame.** Desktop Settings has a 252px index and an independently scrolling detail pane. The Preferences controls use up to 640px. Source pages use up to 920px and support the desktop rail at window widths of 1040px and above. Other pages use up to 760px.
- Preferences and Search and Assistant come first. People and priorities contains People and Priority rules. Accounts & sources lists Apple on macOS, Google, Microsoft, WhatsApp, Slack and Obsidian. Browse imported content opens the general Content view from the footer.
- Each supported brand has one link. Its summary counts accounts and identifies the most urgent condition. Up and Down move between destinations.
- At 700px and below the list becomes the whole page and an item opens as its own page with a "← Settings" link.

**Brand page.** The heading names the brand. The disclosure describes its supported reads, writes and grants. Account blocks come before settings for the next connection. The add action follows those settings in the same scroll pane.

**Account block.** The account name identifies the address, workspace, vault, device or calendar. Its Work / Personal / Both control aligns with the right edge of the account header. Sign-in recovery follows the name. View imported data opens Content for that account. App rows show per-account status, counts and actions.

**App row.** The app's 20px logo, its name in Body 700, a Status Mark with the record count and last check ("Connected · 12,480 messages · checked 2 min ago"), and compact actions on the right. The action that turns the app on stays a button: *Connect*, *Grant access* when the account lacks the app's permission, *Reconnect*, *Reimport* for an account that is off, and *Cancel* while it imports. Once it is on, the actions that change it go in a compact **More** menu (`components/settings/BrandPage.tsx`): Reimport, Disconnect… for an Apple app, and Delete imported data. Google's account-wide *Disconnect…* covers its four apps through the account menu. A second Small line carries only what still waits or failed (a check waiting to retry, files to copy, Search updates); a source with several accounts on one row lists each account's check instead. Failures read beneath in Error with a 3px Error rule and the fix ("Reconnect needed: Google ended this sign-in after 7 days. Reconnect").

**Import entry** (show-import-progress, `components/settings/ImportEntry.tsx`). While an app imports (a first import, a Reimport, a wider import window, and the search preparation after it), its row opens an entry under the status line. A routine check of a caught-up account never opens it. The entry holds only facts Brief has:
- **Steps** as Status Marks in a row: done filled, current half-filled, not reached hollow, failed Error. Signed in (or Access granted), Listing (only Google Calendar's calendars and Slack's chosen conversations), Reading, Preparing search. A step with a real total shows it ("3 of 5 calendars"); an unknown total is left out, never 0.
- **Reach ruler**, only for a walk verified to be date-ordered (Apple Calendar today): one 1px Input rule across the import window and a 3px Ink span for the dates read, named at its edge ("up to Jun 7, 2026", or "back to …" for a newest-first walk). The span width moves with a 600 ms ease-out, and not at all under reduced motion. It is the one data mark Settings draws.
- **Facts** in Small Muted, joined with " · ": "Latest batch 4 s ago", or after 60 s "No new messages for 3 min" and the reason when the source gives one ("Google is slowing Brief down; it keeps trying"). Nothing on the row animates.

The status line names the activity: "Importing · listing calendars", "Importing · 1,204 messages so far", "Preparing search · 1,204 messages", "Import stopped · 3,120 messages kept". When the import and search are both caught up the entry closes and the line folds: "Connected · 12,480 messages · back to Oct 28, 2025 · checked 2 min ago", without "back to" for a source with no import window.

**Connect block** (clarify-source-connection-settings). Google, Microsoft, Slack, WhatsApp and Apple each have 1 connect block where a sign-in starts, after the account blocks. It replaces the *Add … account* buttons and the printed lists of sign-in facts on those 5 pages. iMessage and Obsidian keep their own connect steps. The same block shows in Setup and in Repair sign-ins. The block is a bordered box (1px Outline, 16px × 20px padding, 12px gap) and holds no text of its own: every string comes from `src/shared/web/browserSession.ts`.

- **Title** in Body 700 names what is connected: "Connect a Microsoft account", "Connect a Google account", "Connect your Apple Account", "Link a WhatsApp number", "Connect a Slack workspace".
- **State line:** 1 Status Mark under the title. Kinds: off for not connected, busy while Chrome opens and while Brief checks, need for "sign in, then close the window", err for a failed result.
- **1 action** on the right: Primary *Connect* or *Try again*, Secondary *Cancel* while Chrome opens or is open, none while Brief checks.
- **4 steps** in a row, drawn with the Import Entry steps (done, now, next, failed): "Chrome opens", "You sign in", "You close the window", "Brief checks". The second step is "You sign in to iCloud" for Apple, "You scan the code" for WhatsApp and "You sign in to your workspace" for Slack.
- WhatsApp says "linked" where the others say "connected".

| Phase | Mark | State line (Microsoft) | Action | Steps |
| --- | --- | --- | --- | --- |
| 1. Before connecting | off | "Not connected" | Connect | all next |
| 2. Chrome is opening | busy | "Opening Chrome. Imports pause until the window closes." | Cancel | 1 now |
| 3. Chrome is open | need | "Sign in to Microsoft in Chrome, then close the window." | Cancel | 1 done, 2 now |
| 4. Chrome closed, Brief is checking | busy | "Checking which account is signed in." | none | 1 to 3 done, 4 now |
| 5. It did not work | err | "Not connected. No Microsoft account was signed in when the window closed." | Try again | the failed step failed, the others done |
| 6. It worked | on | The block returns to phase 1. The account block shows "Connected. Signed in today." and its app rows import. | — | — |
| 7. Connected, with a part that waits | on | The account block shows "Connected. Checked 2 min ago."; the app row shows its set-aside parts. | — | — |

- **Phase 1** names the apps a sign-in connects: "Not connected. Connects Gmail, Calendar, Contacts and Drive.", "Not connected. Connects iCloud Mail, Contacts, Calendar and Notes.", "Not linked. You need your phone with WhatsApp."
- **Phase 3** names the provider's own act: "Sign in to iCloud in Chrome, then close the window.", "Scan the code in Chrome with WhatsApp on your phone, then close the window.", "Sign in to your workspace in Chrome, then close the window."
- **Phase 5** starts with "Not connected." ("Not linked." for WhatsApp) and names the reason in plain words: nobody signed in, another account signed in, the account limit, already connected, Chrome missing, another sign-in in progress, cancelled, or the window open past its time limit. *Try again* shows only for a reason the user can repair (not for the account limit). Several signed-in accounts and none new show the existing list to choose from.
- The phase follows events of main, never a timer. A result stays until the next sign-in starts or the user leaves the page.
- **Under the block, 2 rows** separated by Outline rules: "First import reaches back" with the window control (Segmented: 3 mo, 6 mo, 12 mo, 24 mo, where the source takes a window), and "Sign-in alerts, passkeys, terms and limits" with the *What to know* InlineAction. *What to know* opens a Popover with the facts and limits, and is reachable by keyboard. The page does not print the facts.
- **Google:** the Drive disclosure (`BROWSER_DRIVE_DISCLOSURE`) stays visible in the Google block before a sign-in, with no action needed.

**Account block in the connected form** (clarify-source-connection-settings). Every account of every source has the same form:

- The account name uses the Settings account title role. Work / Personal / Both aligns to the right on desktop and wraps below on compact windows.
- **1 connection status line:** a Status Mark with 1 action on the same line. "Connected. Checked 2 min ago." (on, no action); sign-in needed (need, *Sign in again*); stopped because Brief needs an update (err, *Check again*); disconnected with data kept (off).
- The borderless account menu sits 12px before the kind selector. It holds *View imported data* and the available disconnect or retained-data action.
- A single service shares the account section. Multiple services each have a ruled row.
- **Connection status and import state are 2 separate lines.** The status line says only whether the account is connected. Each app row says only its import state and what Brief holds. A part that failed does not change the status line.

**What Brief holds.** The app row shows a count such as “884 cards” for Contacts. A stopped or signed-out account shows the retained quantity, such as “5,424 messages kept”. The coverage detail starts with “Back to Dec 9, 2025” and includes the last check. An unknown count reads “Counting…”. During an import the row reads “Importing” and its detail shows progress, such as “924 messages so far · back to Dec 9, 2025 · last batch 11 s ago”. The WhatsApp row is named “Chats” and the Slack row is named “Conversations”. Both count imported messages.

- **Set-aside parts:** the label says what is imported and what is set aside, with Status Mark kind need: "5,424 messages imported. 2 conversations set aside." The detail keeps the reach and the last check. The reasons are not under the label: they are in the Sheet. The action is *Show the 2* (*Show it* for 1) and opens a Sheet with 1 line for each part: kind, reason in plain words, first failure, next try. No identifier and no error code. A part that Brief cannot try again (it has no identifier of its own) says "Brief cannot try this one again. It leaves the list after 30 days.", and it leaves the list 30 days after its first failure.

**Reference:** Subframe canvas "Settings · Connection flow and status", pages "Microsoft · Sign-in states", "Google, Apple, WhatsApp, Slack · Sign-in states" and "Per source · Status and what is imported". These pages replace the connect and account parts of the brand pages on "Settings · Preferences and connections".

**The six brands.**
- **Apple** (macOS only) shows This Mac first, followed by iCloud accounts with their Mail, Calendar, Contacts and Notes services, then the connection controls. This Mac holds the 1 macOS permission, Full Disk Access, whose row opens its System Settings pane, and "Messages on this Mac" in its own account block. A stopped Apple Account offers *Check again* on its connection status line.
- **Google**: the connect block "Connect a Google account" starts a sign-in in Chrome and shows the Drive disclosure. Each account block's apps are Gmail (with its import window), Calendar, Contacts and Drive (metadata only, with the line that Drive search sends the typed query to Google). *Disconnect…* is account-wide, because the four share one sign-in; the keep-or-delete dialog follows.
- **Microsoft** shows each Microsoft account in an account block with its Outlook Mail row, then the connect block "Connect a Microsoft account". *Sign in again*, *Check again* and *Connect* of a kept account are on the connection status line.
- **WhatsApp** shows the 1 linked number in an account block with its chats row, its older history and the line about files, then the connect block "Link a WhatsApp number". While a number is linked, the connect block states that Brief links only 1 number.
- **Account kind** applies to the exact stored members of the selected account. A vault uses the same selector. Both corresponds to its stored Mixed context.
- **Obsidian** shows each vault in an account block with its account kind and Notes app. *Add Obsidian vault* opens the folder picker. Obsidian has no connect block.
- **Slack**: the connect block "Connect a Slack workspace" starts a sign-in in Chrome. The channel picker opens before any history read. Each workspace is an account block: *Sign in again* and *Check again* on its connection status line, *Disconnect…*, its own import window, and 1 Conversations row (message count, last check, the file policy line, *Choose conversations…*, *Cancel*, a pause by Slack's rate limit with its end, and *Free up space* when old unopened file copies take room). The line that messages deleted in Slack stay in Brief follows the connect block. Brief sends text and person mentions only when the user chooses Send in an existing conversation or thread, and adds or removes the user's own reaction only when the user chooses an emoji for one message. Acquisition never reacts or marks anything read.

**Grouping rule for Apple.** Brief groups an iCloud Mail, Contacts, Calendar or Notes account under one Apple Account only on an exact shared identifier, never on a similar name. The 4 iCloud apps share that identifier: each stores the Apple Account's address as its account key, so they show in 1 account block. Messages on this Mac has its own key and its own account block in This Mac. Disconnect, pending deletion and Retry stay per source account in every brand, as the retention model requires.

**Brief pages.** Preferences holds appearance, guided setup and the running version. Search and Assistant has Search and AI provider tabs. Search includes semantic model controls and diagnostics. AI provider starts with the "AI vendor" segmented control (OpenRouter, Claude, OpenAI, Ollama · this Mac, LLM API), one disclosure line, and the selected vendor's key field or Ollama status row. Below it are the Ask section (model, reasoning effort for LLM API, instructions) and the Inbox priority matching section. The page shows only the controls that the selected vendor supports (simplify-ai-provider-settings D6). People contains group suggestions and their instructions. Priority rules opens the existing editor in People.

**Inbox priority matching.** The matching section names the selected vendor and discloses the data it receives, including OpenRouter forwarding and optional history. The switch, its hint and its alert stack have a 4px gap.

- **Place.** The matching section shows the switch, the Shortlist model (OpenRouter only), the Matching model, the disclosure line, "Allow background matching" (cloud vendors only), "Use earlier Slack messages for matching" and "Include my sent replies". On OpenRouter, the Matching model list groups Decision models and Chat models.
- **No saved key.** The vendor row shows the key field of the selected vendor. A key only in Brief's environment does not authorize background matching. The stored switch preference and previous answers remain.
- **Refused key.** While main reports `key-refused`, an alert (`role="alert"`, `.settings-page__error`) names the vendor that refused its key. It clears when main reports another state after a vendor, model, key or switch change.

### Unbuilt features
An unbuilt feature is not drawn, with one user-approved exception (`redesign-source-readers`): the hover toolbar's Reply on every mail message and Apple Mail's and Outlook's bottom Reply/Reply all/Forward (Gmail's bottom Reply, Reply all and Forward are built: see Gmail composer); and mail management items inside each message's More menu (Gmail Archive/Report spam/Delete/Snooze/Move to/Labels; Apple Mail Archive/Mark as junk/Delete/Move to mailbox/Flag). Their unavailable reasons are accessible and they issue no provider or persistence calls. Other placeholder regions and session-only drafts remain absent. The roadmap lives in TODOS.md. Truthful source states stay loud and specific.

### Avatars and Monograms
Square, Paper-toned neutral with Ink Soft initials in Body 700: 40px in lists, 64px in the Contact header (48px compact). Initials come from the first two words of a real name. A Contact known only by a phone, email or handle shows a person glyph, never a character of the identifier. Inside the conversation, speaker avatars are round (speech).

### Navigation
- **Sidebar:** 256px on Paper, 24px × 16px padding. The italic Newsreader *Brief* wordmark (Title size, Rubric Red Text) heads it as a link to Priorities. The Collapse navigation button is the first control of the footer row, before the accounts mode menu; the version string is the last line of Settings › General ("Brief v…", Mono, Muted). Inbox is one entry (`components/sidebar/InboxNav.tsx`; compact-inbox-density-and-controls D2): no disclosure and no view links. It always carries the unread count in Mono Rubric Red Text, under the saved source choice; no number shows when there are none, while it is pending, or before the saved source choice has loaded. Choosing Inbox opens All. Select Inbox views in Sources to change views. Inbox keeps the 2px Rubric Red rule in every Inbox view, `/inbox/drafts` and `/inbox/sent` included. New message opens the shared compose panel. The footer is one row behind an Outline rule: the accounts mode menu, then Settings. The accounts mode menu (`AccountModeMenu`) is a menu trigger with no border and no fill of its own on the Paper sidebar, and Hover Wash under the pointer and while open: the mode's 18px icon, the mode's name, and a 16px `expand_more` chevron at its end. It takes the width that Settings leaves and never wraps. Its menu opens above it with three radio items: All accounts (the default), Work and Personal. Its accessible name is "Accounts: <mode>". Brief keeps the choice in the profile. A mode shows whole accounts on every page that shows source records (add-account-modes): Work shows the accounts whose kind is Work or Both, Personal the ones whose kind is Personal or Both. Settings is the footer's only link: the 20px gear alone in a 36px square at the end of the row, named "Settings" for assistive technology and in its tooltip. On the Settings page the gear turns Ink on Hover Wash, with no left rule. Debug has none. Section labels use Label in Muted. Links are Body in sentence case, Ink Soft, 44px tall with a 12px gap between the 20px icon and the label; hover shows Hover Wash; the current page turns Ink 700 with a 2px Rubric Red left rule. In compact windows the sidebar slides in from the left (160ms) as a Float layer.
- **Order and People:** New message, then Priorities, Inbox, Knowledge and People. People has a link that opens the People page and a separate 32px Ghost button that shows or hides its list. The button is named "Hide favorites and recent" while open and "Show favorites and recent" while closed. The People list holds Favorites, then Recent, with Manage sources on the Favorites band. The Favorites and Recent labels show in all caps (`text-transform`, Label role, Muted). Their labels and row icons start 24px from the sidebar's edge, half of the People label's 48px, so a name has more room. The list opens when the device has no saved choice.
- **Collapsed rail:** Collapse navigation replaces the sidebar with a 60px rail at desktop widths. From the top: the *B* wordmark as a link to Priorities, New message, Priorities, Inbox, Knowledge and People; the accounts mode menu and Settings are at the bottom, below a rule. The Expand navigation icon sits directly above that rule. Each control is a 40px square with its icon only, the name of its wide entry for assistive technology, and that name as a tooltip on hover and focus. The current destination is a square on Surface with a 1px Outline border, with no red rule. The Inbox count is text below its icon, inside the 40px control: Rubric Red Text, Mono 10px (below the Mono role), no fill and no border (unify-inbox-reader-headers D6). The size is below the type scale; it is the owner's approved exception for this count only, and the type guard names it (`tests/designTokens/scan.ts`). People has no count in the rail; the All people row of its menu shows it. A count above 999 shows as whole thousands with a K (1,999 is 1K, `lib/railCount.ts`); the name for assistive technology keeps the full number. In the rail People opens a 264px menu beside it with All people, a rule, then the same Favorites and Recent. Each new desktop window starts collapsed. The People list preference persists on this device. Compact windows have no rail: the sheet is always wide.
- **Rail width:** Expand navigation and Collapse navigation change the desktop sidebar width. Hover and keyboard focus show individual control tooltips.
- **Top bar:** 64px Surface strip with a bottom Outline rule. The ⌘K hint follows the placeholder directly; the bar has no page slot. Ask Brief and ⌘↵ (Ctrl+Enter on Windows) submit a fresh chat in the Assistant dock. Enter opens full Search results.

### Conversation Bubble (signature)

Contact, Chat and Inbox use flat Slack rows and paired Messages and WhatsApp
bubbles. Slack uses 36 px rounded-square avatars. Align reactions with the
message text. Put 4 px below the last text line and 6 px before a following
reply summary. Use Surface with an Outline border for incoming bubbles. Use
Ink with Surface text for outgoing bubbles. At desktop widths, the Contact
timeline and rail use a 60/40 split beside navigation.

### Ask Answer (signature)
On the Ask page, each answer starts at the same content edge without a visible author mark or blue side rule. The article names Brief for assistive technology. The answer is Body. Citations are inline Mono pills with previews; no repeated Sources list follows the answer on the Ask page or in the Assistant dock. After the text come the read line in Small Muted ("Read 4 Gmail messages · 1 Slack message"), then "Tool activity": a sentence-case Small Muted disclosure button with a 16px chevron that turns a quarter when open. Tool activity starts open during streaming and closed on a finished answer.

In a Contact's Ask pane, answers start at the pane's content edge. The heading has named icon controls for New question and, for a saved session, Open in Ask. While the answer streams, Tool activity starts closed above the answer and shows the current status. After the answer finishes, the read line and Tool activity follow the answer. Sources starts closed with the validated citation count. Disclosure choices stay with their answer as the pane updates.

The Ask question box names the model in Small Ink Soft, cut with an ellipsis when long, with a compact ghost info button ("About this model") beside it. Its tooltip says where the records the model reads go and "Change the model in Settings." A blocked box (no key, local model not ready) shows its full guidance and Settings link in place of the model.

### Ask thread reader

Ask starts without a right pane. Citation chips and preview open actions open current Content through the complete shared reader assembly; messages retain Inbox's native thread reader. Above 900 CSS px the workspace uses the Inbox split: Ask takes 3 parts and the reader 5, and Ask is never narrower than the smaller of 444 CSS px and half of the workspace. The
reader matches Inbox's width within 2 CSS px at the same window/sidebar size.
The shared title, subordinate source/date, per-message controls, Close, native replies/quotes, mail
disclosures and media controls keep their Inbox presentation. Ask and the reader
scroll independently; the composer stays pinned. Closing restores the answer-only workspace and the answer's reading anchor. At 900 CSS px and below the reader
fills the workspace, while Ask remains mounted and hidden. Escape/Close returns
to the retained draft and answer. Preview text and View saved copy remain frozen.

## Do's and Don'ts

### Do:
- **Do** use the six general roles and four sizes, or the dedicated 28px Reader heading for embedded reader titles.
- **Do** set everything a person reads or operates in 15px Lato, and keep 10pt for facts about it.
- **Do** keep every structural corner square (0px); use the approved 16px iMessage/WhatsApp bubbles, existing Contact conversation shapes and tokens you pick.
- **Do** use Ink as the primary control color and Press Blue (`#2f5fd0`) for hover, highlight and focus, plus the local reader reply-opener exception.
- **Do** spend side rules only on place (2px Rubric Red), Brief summary blocks (3px Answer Blue) and failure (3px Error).
- **Do** use the Record Row, the date formatter and the Status Mark wherever a record, a time or a state appears.
- **Do** choose Segmented for a change of view and Scope tabs for a narrower list.
- **Do** organise anything about sources by brand, then account, then app.
- **Do** give every color role a dark value and test both themes.
- **Do** separate rows with 1px Outline rules and page long lists at 50 rows.
- **Do** honor `prefers-reduced-motion`: transitions are 120–160ms color and opacity changes, and none at all when reduced motion is set.

### Don't:
- **Don't** set any text below 10pt (13.33px), or outside the four general sizes and the reader-only 28px exception.
- **Don't** put a kicker or eyebrow label above a page title.
- **Don't** make a card grid the primary layout, or box a settings section in a rounded grey card.
- **Don't** write uppercase metadata, links or buttons, dates with seconds, dates in mono, or a weight Brief does not ship.
- **Don't** list the same Google account under four separate sources; it is one account with four apps.
- **Don't** add a third switch style, a third button height, or a native select, radio or checkbox.
- **Don't** use green, tinted status pills or abbreviations for state.
- **Don't** show raw Markdown in an excerpt.
- **Don't** draw a feature Brief does not have outside the enumerated reader-control exception above.
- **Don't** build a monogram from an identifier's first character.
- **Don't** use purple, violet or indigo gradients, or gradients of any kind as decoration.
- **Don't** use the three-column feature grid (icon in a circle, title, two lines, repeated three times).
- **Don't** center body text or descriptions.
- **Don't** use emoji as design elements or bullet substitutes. This rule is about Brief's own interface. An emoji that a person typed in a message is content: it shows as the source shows it, a Slack custom emoji as its saved image.
- **Don't** borrow CRM patterns ("Add Activity", "Log Call", pipelines). Keep source acquisition read-only; explicit Slack composition has its own durable delivery controls.
- **Don't** add decorative shadows, blobs or wavy dividers; empty space is the design.
- **Don't** fill a button, pill, tab, banner or background with Rubric Red.
- **Don't** give a monogram avatar a bright auto-generated color; fall back to a muted neutral.
- **Don't** use staggered fade-ins, parallax or scroll-triggered reveals; content loads already in place.

## Attention preference controls

People adds independent All/Known/Unknown recognition scopes with exact local
counts; unknown rows lead with their identifier, an honest status, attention and
source-labelled Name suggested text. Inline name review keeps source alternatives
and explicit evidence separate from the official name. Approval and its attention
choice share one form; the result shows Known and the saved preference together.
Never is selected when no explicit preference exists. An existing explicit choice
stays selected. Pending writes disable the whole decision; errors retain the
draft, and stale review reloads without automatically approving it. Success focuses
the result heading; Cancel returns focus to Review name or the surviving header.
Linking shows the destination's policy before confirmation. Brief Group controls
say Manage members; imported Groups say View members and expose no membership,
rename, reorder or deletion mutation. Conversation roster reads happen only on
View members. Preserve Manuscript's type, square controls, ruled rows and existing
compact breakpoints; no separate visual theme is introduced.

`AttentionSetting` composes the existing Segmented and compact ghost Button with
the current small metadata role. Its options are Always, By priority and
Never. All three remain reachable when the control wraps at compact widths.
The sender card opts in with `fullWidth` (class `brief-attention-setting--full`):
the three options have equal widths. Each uses sentence case and Small type
without tracking. Long labels wrap inside their segments. Every other use (Contact details, Attention rules, conversation rules)
keeps the uppercase Segmented look at its natural width.
Selecting the inherited current option creates an explicit preference; other
Segmented views retain their existing behavior. The committed pressed option
stays visible during Saving. A refused write shows an adjacent alert and retains
that value. Contact and source exceptions display provenance and Reset; default
rows have no personal Reset. The Rules screen uses ruled rows and the existing
primary/rail layout, square avatars, type tokens and focus treatment. Its rail
stacks under the controls at the existing compact breakpoint.

## Assistant and messaging

The sidebar starts with the compact Ink button for New message, with 24px under
it. It then lists Priorities, Inbox, Knowledge and People. Favorites and Recent
follow People directly as its list, with no rule (see "Navigation"). Put the
200px Manage sources menu beside Favorites. Saved conversations in the Assistant list use the type roles
of an Inbox row: Body Line Ink, Body Line Ink Soft and a Mono Muted date.
Keep the trigger visible when the selection is empty.

Recent lists up to 15 conversations across channels, direct messages and
group messages. Show all opens the alphabetical catalog. Use the existing
kind glyphs and local source marks.

Place the compact Assistant button immediately after Search. At 520px and below, the button shows its leading icon and keeps its accessible name. This gives the Search input and shortcut enough space in a narrow window or at high zoom. The dock starts at 336px on the right, with an aligned header. The reader takes the remaining space and keeps its reply composer inside the reader.

The dock's left border is an 8px resize handle over the 1px rule (`components/ask/AssistantDockResizer.tsx`). The handle shows Press Blue on hover, on focus and during a drag. The width stays between 300px and 720px, with a maximum of 55% of the window. The heading follows the dock width. Left Arrow and Right Arrow change the width by 16px. Home and End set the limits. Double-click restores 336px. Brief keeps the width on this device. At 900px and below, the dock fills the available space and hides the handle.

Put Collapse Assistant at the right edge of the Assistant heading. Use the right-panel collapse icon. The dock toolbar contains History and New chat. The context picker anchors to the + button inside the question composer.

A dock answer uses the shared Ask components and the `brief-ask` style scope: the same citation pill, hover card, tool activity and notes as the Assistant page. The dock keeps its own column layout: the right-aligned question bubble and the actions that show on hover. A citation in the dock opens the cited record in the main area (`/cited/<chat>?thread=<item>`) and the dock stays open.

The separately routed Ask workspace uses Inbox's 3:5 split. Use a 56px title band and 36px Paper date
bands. Each session row has a one-line question and a one-line answer preview.
Use the 2px Rubric Red rule and Hover Wash for the selected row. At 900px and
below, show one pane at a time.

Put Collapse conversation at the end of the conversation header. When the
pane collapses, the list fills the workspace and keeps the selected row.
Select that row to reopen the conversation at its reading position.

Use a 760px maximum panel width for New message. Align Send via, To and Subject
with a 96px label column. Use a square Outline border and the Surface token.

Use a Surface search field with a 1px Muted border and a 2px Focus outline, on the top bar and on Search. Put
the shortcut inside the trailing edge of the empty top field.

Slack's existing-conversation composer exposes text formatting, an inert Preview,
the Emoji control (see "Composer controls") and a keyboard-accessible person
mention picker using held workspace identities.
The saved target remains visible. Send and Cmd/Ctrl+Enter authorize one saved
revision; Enter inserts a newline. Attached files disable Send with an explanation.
Delivery controls show the durable state and retain every held uncertain attempt's
Check delivery action after draft discard. A resend previews current text and
requires an explicit duplicate-risk acknowledgement. Other sources remain local-only.
