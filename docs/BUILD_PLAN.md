# BUILD_PLAN — Brief

> **Historical planning record.** This file is the ladder as it was planned, kept
> for the reasoning behind each increment. Two of its premises were reversed in
> practice: the Seed Connector, described below as "permanent infrastructure",
> was **removed entirely in v1.0.0.0** (Increment 13), and the shipped increment
> order diverged from the numbering here. For how connectors are exercised today
> — per-source fixtures, not a demo-data mode — read
> [`CONNECTORS.md`](CONNECTORS.md) instead. The sections marked **SUPERSEDED**
> below are wrong about the current system; do not build against them.

> Sequence the v1 build into shippable increments. Optimize for **simulating the v1 UX as fast as possible** over building real connectors early. The Seed Connector is permanent infrastructure — every real connector must also define its seed-JSON equivalent so Brief always runs in demo-mode with no network.

## Architectural foundation: the Connector interface

Build this **first**, before any UX. Every connector — including the Seed Connector — implements one TypeScript interface:

```ts
interface Connector {
  readonly id: string;                  // "gmail" | "imessage" | "seed-personal" | ...
  readonly source: ContentSource;       // enum: gmail/slack/imessage/notes/...
  readonly defaultContext: 'personal' | 'work';

  // One-time setup (auth, permission prompts, etc.)
  initialize(): Promise<void>;

  // Bulk historical sync. Yields batches.
  backfill(opts: { since?: Date }): AsyncIterable<ConnectorBatch>;

  // Incremental updates after backfill. Long-running.
  watch(): AsyncIterable<ConnectorBatch>;

  // For Seed Connector parity: read all available data as a snapshot.
  exportToSeed(): Promise<SeedDocument>;
}

type ConnectorBatch = {
  contacts: ConnectorContact[];   // canonical names + identifiers (emails, handles, phones)
  content: ConnectorContent[];    // emails, messages, notes, files, calendar events
  topicHints?: string[];          // optional pre-extracted topics from the source app
};
```

The **JSON schema for `SeedDocument` is the canonical record format** — what the Seed Connector reads, what every real connector writes, what the index stores. This is the universal interface. See [`CONNECTORS.md`](CONNECTORS.md) for the full spec *(written during Increment 0)*.

## The Seed Connector — **SUPERSEDED (removed in v1.0.0.0)**

> None of this exists. `SeedConnector`, `BRIEF_MODE`, `BRIEF_SEED_SET`, the
> Settings mode toggle and `seeds/synthetic/` were deleted in Increment 13.
> Per-source fixtures replaced them; see [`CONNECTORS.md`](CONNECTORS.md) →
> "Exercising a connector without its source" and CLAUDE.md core rule #3. Kept
> for the record of what the early increments actually ran on.

`SeedConnector` reads from `~/Library/Application Support/Brief/seeds/<set-name>/`:

```
seeds/
├── synthetic/           # Ships in repo, used for demos and evals
│   ├── contacts.json
│   ├── content.json
│   ├── topics.json      # manually-tagged for early increments
│   ├── groups.json
│   └── calendar.json
├── personal/            # Hand-exported your-own-data, gitignored
│   ├── contacts.json
│   ├── content.json
│   └── ...
└── manifest.json        # Which set is active; can switch via Settings
```

A Settings toggle picks which seed set is active. Multiple sets can be merged for hybrid demos. **Even after Increment 10+, the synthetic set ships with the app** for first-run demo mode and screencasts.

## Increment ladder

```
INCREMENT 0  ──▶  Schema + Seed Connector + Empty Electron Shell        (~1 week)
INCREMENT 1  ──▶  Contact View on seed data (no Brief, no AI)            (~1 week)
INCREMENT 2  ──▶  Topic View on seed data (manually-tagged)              (~1 week)
INCREMENT 3  ──▶  Search overlay (keyword only, no AI Mode)              (~3-4 days)
INCREMENT 4  ──▶  Pre-Meeting Brief surface, template stub-Briefs        (~1 week)
                  ────── Working seed-data UX demo: ~4-5 weeks ──────
INCREMENT 5  ──▶  Add Tier 0 (Ollama) + Tier 1 (Anthropic API)           (~1 week)
                  Real AI Briefs + AI Mode answers on seed data
INCREMENT 6  ──▶  First REAL connectors: Apple Contacts + Apple Notes    (~5-6 days)
INCREMENT 7  ──▶  Gmail connector — first real Content at scale          (~1 week)
                  ────── Brief on YOUR real life: ~7-8 weeks ──────
INCREMENT 8  ──▶  Calendar connector (unblocks real Pre-Meeting Brief)   (~3-4 days)
INCREMENT 9  ──▶  iMessage connector (TCC + chat.db read)                (~4-5 days)
INCREMENT 10 ──▶  One transcript connector (Granola or Otter)            (~3-4 days)
                  ────── Real wedge demo + persona interviews: ~10-11 weeks ──────
INCREMENT 11+ ─▶  Outlook personal, Slack/Teams via browser extension,
                  WhatsApp, Notion, Dropbox, additional transcript
                  connectors, Groups auto-suggest, contact entity-
                  resolution polish, onboarding flow.
                  Each ~3-7 days, ship one at a time.
```

## Increment-by-increment detail

### Increment 0 — Schema + Seed Connector + Empty Shell (~1 week)

**Goal:** Prove the end-to-end pipeline: JSON file → Connector → SQLite index → empty UI reads from index.

**Build:**
- Electron + React + TypeScript + Vite scaffolding. Menu bar app skeleton (icon in tray, click → empty popover).
- Schema migration: `contacts`, `content`, `content_contacts`, `topics`, `content_topics`, `groups`, `group_contacts`, `briefs`, `brief_jobs` tables. `better-sqlite3` + `sqlite-vec`.
- `Connector` interface defined in `src/connectors/types.ts`.
- `SeedConnector` reads `seeds/synthetic/*.json`, calls `index.upsert()` for every record.
- `seeds/synthetic/` ships ~30 Contacts, ~200 Content items, ~10 Topics, ~3 Groups, ~5 calendar events. Hand-crafted with intentional weirdness.
- One CLI command: `brief seed reload` re-runs the seed connector.
- One UI: a debug page at `/__debug` showing the row counts in each table. Proves data made it in.
- **Write `docs/ARCHITECTURE.md`, `docs/VOCABULARY.md`, `docs/CONNECTORS.md`, `seeds/README.md`** during this increment alongside the code, so the docs reflect what was actually built.

**Done when:** `brief seed reload` populates the index from JSON; the debug page shows the right counts.

### Increment 1 — Contact View on seed data (~1 week)

**Goal:** First magical-moment surface visually rendered. No Brief, no AI yet.

**Build:**
- Contact list page (sidebar): scrollable, alphabetical, with avatars from seed.
- Contact view page: header (name, avatar, email/phone/handles list), then a virtualized list of Content rows (use `react-virtuoso`).
- Content row component with **per-source visual treatment** — different icons/colors for email/Slack/iMessage/note/file. The visual variety is non-negotiable; this is the "every tool on one page" moment.
- Sort by recency. No filtering, no Brief, no Topics rail yet.
- Seed set extended: at least one Contact with 1000+ Content items to actually exercise virtualization.
- **Write `docs/DESIGN.md`** at the start of this increment — the design partner brief drives the visual decisions.

**Done when:** Open a Contact view for "Anna L." with 1000+ rows of mixed-source Content, smooth scroll, <800ms first-paint.

### Increment 2 — Topic View on seed data (~1 week)

**Goal:** Second magical moment. Topic extraction is NOT YET — manually-tagged in seed.

**Build:**
- Topic list page: alphabetical or recency-sorted.
- Topic view page: header (topic name, summary line), participating-Contacts rail, virtualized Content list.
- Click any Content row → "Open in source" placeholder (no real deep-link yet, just a console.log of the would-be URL).
- Seed set extended with manual `topics` and `content_topics` join entries.

**Done when:** Open Topic view for "Q3 launch", see contributing Contacts and Content across multiple sources.

### Increment 3 — Search across the index (~3-4 days) — **SHIPPED v0.4.0.0**

**Goal:** Third magical moment in basic form, no AI yet.

**Shipped:**
- Always-visible top-bar input with `Cmd+K` to focus from anywhere. (Original plan called for a global Cmd-Shift-Space modal; user chose the in-app top bar in Inc 3 planning to avoid the macOS Accessibility prompt. Recorded in the `search-surface-top-bar` learning.)
- FTS5 (`unicode61 remove_diacritics 2`) for Content body via `002_search_fts.sql`; LIKE-based search for Contact and Topic names. Multi-token AND semantics; bm25 ranking.
- Two render modes: dropdown anchored to the input (typing from any non-Home page), full-window at `/search?q=…` (typing from Home auto-routes; Expand control swaps from dropdown).
- Three result groups (Contacts / Topics / Content) capped per-group, control-char snippet markers + JSX `<mark>` for safe highlighting (no `dangerouslySetInnerHTML`).

**Done when:** ✓ Type "launch" anywhere → see Contacts/Topics/Content groups, click through navigates.

See docs/history/INCREMENT_3.md for the full retrospective.

### Increment 4 — Brief surface (template-rendered) (~1 week) — **SHIPPED v0.5.0.0**

**Goal:** All three magical moments visually complete on seed data. Briefs are template-rendered, not LLM-generated.

**Shipped:**
- `<BriefCard />` mounted between header and Content list on every Contact / Topic / Group page. By Topic / By Contact toggle filters the reference list.
- Home (`/`) is the Today surface — calendar events from local-midnight to local-midnight, each with an inline Meeting BriefCard. Empty state falls back to brand + nav.
- New `/groups` and `/group/:id` routes mirror the Topic shape.
- Template-driven overview text with `{{cite:KIND:ID}}` placeholders. The renderer parses placeholders into `<CitationChip />` JSX inline pills (same marker-split pattern as Increment 3's snippet renderer; never `dangerouslySetInnerHTML`). Round-trip invariant enforced at the data layer with 16 unit tests.
- Calendar timestamp re-anchor (`reanchorCalendarEvents`) shifts seed events so the earliest lands at start-of-today-local on every load. Today is never empty in dev.
- 4 new DB query modules + 10 new IPC channels + DST-aware time helpers in `src/shared/time.ts`.

**Deferred from the original plan** (carried into TODOS.md):
- Menu-bar popover / Tray API (D1 deferral — Today in-app surface satisfies the magical moment without the macOS Accessibility prompt).
- Pre-meeting scheduler / desktop notifications.
- Brief "Show all N" affordance when groups exceed 5 rows; CitationChip hover preview; Today refresh-on-tick.

**Done when:** ✓ Open `/` → see today's events with inline Meeting BriefCards. ✓ Open Anna's Contact → BriefCard between header and Content list with toggle and citation chips that route back to topics/contacts. ✓ Same shape on `/topic/:id` and `/group/:id`.

> **Milestone: end of Increment 4 → working seed-data UX demo (~4-5 weeks in).** You can demo Brief to a friend or potential user. UX is complete, AI isn't real, data isn't real, but the magical moments are visible.

See docs/history/INCREMENT_4.md for the full retrospective.

### Increment 5 — Real AI: Tier 0 + Tier 1 Briefs and AI Mode (~1 week) — **SHIPPED v0.6.0.0**

**Goal:** Replace template-Briefs with real LLM-generated Briefs. Wire up AI Mode search answer.

**Build:**
- Tier 0/1/2 router (`src/llm/router.ts`) with personal/ambiguous content pinned to Tier 0 (privacy contract).
- Background Brief worker (`src/briefs/worker.ts`) — first scheduled-job pattern in the project, since `runBackfill` is one-shot. Pops `brief_jobs` rows, calls the router, validates the `{{cite:KIND:ID}}` round-trip post-generation (rejects non-conforming output and falls back to the template Brief).
- Read-through cache: `getXBrief` IPC handlers serve cached `briefs` rows when `source_input_hash` matches; on miss they enqueue a regen and return the Increment-4 template Brief synchronously so the page never blocks.
- Backfill enqueue: `runBackfill` writes a `brief_jobs` row per affected entity whose Content set changed in the last 30 days.
- AI Mode chat surface in the search dropdown — single-turn from the search input, citation chips reuse Increment 4's component.
- Six prerequisite decisions (D1-D6 in INCREMENT_5.md) need user input before coding starts: on-device runtime, default Tier-0 model, routing surface, worker scheduling, staleness model, citation-faithfulness validator.

**Done when:** Open Anna's Contact view → see a real LLM-generated Brief with citation chips that point to seed Content. Search "what's the latest with Anna on Q3?" → get a synthesized AI Mode answer with citations.

See docs/history/INCREMENT_5.md for the cold-start brief.

### Increment 6 — Apple Contacts + Apple Notes connectors (~6-7 days) — **SHIPPED v0.7.0.0**

**Goal:** First real-data connectors. Local reads only, no OAuth, no network. Establish the identity substrate every later connector merges into.

**Build:**
- Apple Contacts connector via direct `Contacts.framework` binding using `node-addon-api`. TCC permission flow with pre-prompt explainer screen. (Choice: native binding over `node-mac-contacts` for zero npm-supply-chain exposure; trade-off is +1 day for binding scaffold + a second native module in the `electron-rebuild` ABI matrix.)
- Apple Notes connector reads `~/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite` directly via `better-sqlite3` (`readonly: true`). Plain text + folder hierarchy + timestamps in v1; protobuf rich text deferred. Full Disk Access pre-prompt explainer reused by iMessage in Inc 9.
- `exportToSeed()` for both connectors round-trips through SeedConnector — enforced by tests.
- Settings page with `seed | real` mode toggle, persisted in `<userData>/preferences.json`. `BRIEF_MODE` env var stays as the dev/test override.
- `connectors/registry.ts` picks connectors by mode. Boot loops the registry list through `runBackfill`; brief worker (Inc 5) auto-picks-up the new Content.
- Trivial `src/index/classify-context.ts` (Notes → personal). Real domain-rule classifier ships with Gmail in Inc 7.

**Done when:** Real macOS Contacts populate the Contact list; real Apple Notes appear as Content rows tagged as `notes` source; mode toggle round-trips between seed and real cleanly.

See docs/history/INCREMENT_6.md for the cold-start brief.

### Increment 7 / 12 — Gmail connector — **SHIPPED (Inc 12, 2026-09-10)**

> Shipping label is **Increment 12** (engineering-cheapest sequence
> locked 2026-05-10: iMessage → Calendar → Mail → Gmail). The
> ladder kept the original "Increment 7" number for referenceability;
> ship order is Inc 9 → Inc 8 → Inc 11 → **Inc 12 (Gmail)**.

See docs/history/INCREMENT_12.md → "What landed" for the shipped
shape and the six post-probe corrections; docs/history/INCREMENT_7.md
is the original brief. D3/D6/D7 were amended at the 2026-09-10 eng review
(client secret is config; `watch()` implemented but undriven; no modal —
detached backfill + Cancel). Next rung: docs/history/INCREMENT_13.md
(transcript connector).

**Goal:** First real Content at scale. Real OAuth flow.

**Build:**
- Gmail OAuth via `googleapis` Node module. Refresh token persistence in OS keychain.
- Backfill: incremental message sync via `messages.list` + `messages.get`. Pagination. Rate-limit handling (Gmail API: 250 quota units/user/sec).
- Watch: Gmail's `watch` push notifications via Pub/Sub OR polling fallback (every 60s for v1 — push is v2).
- Per-Content thread aggregation (don't show 12 individual emails for one back-and-forth — collapse threads into one Content row with expansion).
- `exportToSeed()` writes a sanitized snapshot to `seeds/personal/`.

> **Milestone: end of Increment 7 → Brief running on YOUR real life (~7-8 weeks in).** This is where you find out if the Contact View magical moment actually lands on real data. Run those persona interviews now.

### Increment 8 — Apple Calendar via EventKit — **SHIPPED v0.9.0.0**

See docs/history/INCREMENT_8.md for the cold-start brief.

**What landed:** Custom NAPI binding (`src/connectors/apple-calendar/native/`) over `EventKit.framework`, mirroring the Inc 6 apple-contacts scaffold (binding.gyp + .mm + ad-hoc signing). Exposes `getAuthStatus`, `fetchEventsInRange(startMs, endMs)`, `subscribeChanges` (wraps `EKEventStoreChangedNotification` with 1s debounce). `node-mac-permissions` adopted as the single OS-prompt layer for every Apple connector — `src/connectors/_macPermissions.ts` adapter, `apple-contacts/permission.ts` retroactively refactored. Source-scoped windowed reconcile in `upsertBatch` (`reconcileWindowedSource`) deletes stale `calendar_events` rows for a `(source, start_ts BETWEEN window)` slice without touching iMessage/Notes/seed data — canceled meetings disappear automatically. EventKit's recurring expansion produces one row per occurrence; stable id pattern `apple-calendar:<externalId>:<startMs>`. `BRIEF_CALENDAR_FIXTURE=1` in-process fixture for offline dev + E2E. *(Removed in master increment 6: Apple Calendar has no fixture; its evidence is a real-store run.)*

**Out of scope (deferred):** Event create/edit/delete (read-only, same posture as every connector), Reminders (`EKEntityTypeReminder` is its own increment), cross-calendar dedup (Apple + Google show up as two rows), pre-meeting menu-bar timer + desktop notifications.

**Done when:** Settings → Connect Apple Calendar → real OS prompt → grant persists across relaunch → Today surface populates with real meetings → editing/canceling a meeting in Calendar.app reflects in Brief within ~1s.

### Increment 11 — Apple Mail connector — **SHIPPED v0.10.0.0**

See docs/history/INCREMENT_11.md for the cold-start brief.

**What landed:** Read-only Apple Mail via the `Envelope Index` SQLite store under `~/Library/Mail/V<N>/MailData/`. Direct `better-sqlite3` open with `readonly: true, fileMustExist: true`. Schema discovered via `scripts/probe-mail-schema.sh` (V10 on macOS 26.x): `messages` table with `sender`, `subject`, `summary` columns as FK INTEGERs into side-tables (`addresses`, `subjects`, `summaries`); RFC 2822 Message-ID header lives in `message_global_data.message_id_header` joined via the `messages.message_id` INTEGER. Stable id pattern `apple-mail:<rfc2822-header>` with `apple-mail:rowid:<rowid>` fallback. Sender display name comes from `addresses.comment` so no RFC2822 `"Anna" <a@x>` parsing required. Recipients gathered via the `recipients` table per-row. 60s mtime polling for `watch`. Backfill window user-selectable (3/6/12/24 months, default 12) persisted to `<stateDir>/apple-mail-config.json`. Shares the `full_disk_access` permission key with Notes + iMessage — a user who granted FDA for either of those gets no second prompt. `BRIEF_APPLE_MAIL_FIXTURE=1` mounts the in-process `buildFixtureEnvelopeIndex` fixture (mirrors Inc 8 calendar fixture pattern).

**Out of scope (deferred):** Sending/replying (read-only posture); full-body `.emlx` parsing (P3 — subject + snippet from the index is enough for v1 surfaces); attachment ingestion (P3, same shape as Notes attachments TODO); cross-account dedup beyond Message-ID best-effort; Gmail OAuth (Inc 12).

**Done when:** Settings → Connect Apple Mail → backfill runs → mail subjects appear in Search → editing/disconnecting Mail in Brief leaves apple-contacts entries intact.

### Increment 9 — iMessage connector (~4-5 days) — **SHIPPED v0.8.0.0**

Sequenced chronologically before Inc 8 (the user picked engineering-cheapest order on 2026-05-10: iMessage → Calendar → Mail → Gmail). Numbers stayed stable for referenceability; shipping order followed engineering cost. See docs/history/INCREMENT_9.md for the cold-start brief.

**What landed:** Embedded `imsg` v0.8.1 Swift CLI in `Brief.app/Contents/Resources/imsg/`, talks JSON-RPC 2.0 over stdio. TCC inheritance: embedded binary signed under parent bundle's identity so granting FDA once covers chat.db reads. Capability-gated client (`'read' | 'write'`) — read-only today, write methods statically unreachable. Per-chat fetch model: `chats.list` → per-chat `messages.history({chat_id, start, limit, attachments})`. Cursor at `<stateDir>/imessage-backfill.json` stores `{chatTips: Record<chatId, lastSeenIso>}` for per-chat resume. Entity resolution: imsg-resolved name → `findContactsByPhone` (new in Inc 9, mirrors Inc 6's email predicate) → `findContactsByEmail` → handle-stub. Phones normalize to E.164 before predicate calls. Backfill window 3/6/12/24 months user-selectable, default 12.

**Out of scope (deferred):** Attachments (Inc 9.5), send/react/edit (capability gate exists; future increment flips to `'write'`).

**Done when:** Recent iMessages with a Contact who's also in your Gmail show up unified in their Contact view.

### Increment 10 — One transcript connector (~3-4 days)

**Goal:** First spoken-context Content. Choose Granola (local files) or Otter.ai (API) based on which you actually use.

**Build:**
- Granola: file watcher on `~/Library/Application Support/Granola/transcripts/` or wherever Granola persists. Parse markdown + speaker diarization.
- Otter: OAuth + API polling. Map speakers to Contacts via name match.
- Either way: a transcript becomes one Content row of `source: meeting-transcript` with attendees as participating Contacts and the meeting Topic auto-suggested.

> **Milestone: end of Increment 10 → real wedge demo (~10-11 weeks in).** Pre-Meeting Brief for a real meeting, with real Gmail context, real iMessage context, real meeting transcripts from last week. **This is when you bring Brief to persona interviews.**

### Increments 11+ — Remaining connectors and polish

Each ~3-7 days, shipped one at a time:

- **Outlook personal** (work email connector — uses `microsoft-graph`).
- **Browser extension** (TypeScript) — Slack/Teams/Confluence/SharePoint web ingest via localhost.
- **WhatsApp** via Baileys (TypeScript port of `whatsmeow`). Pairs as a linked device using the WhatsApp Web protocol. No FDA, no encrypted-DB problem — messages stream from WhatsApp's servers into our SQLite. Reference: [wacli.sh](https://wacli.sh).
- **Notion**, **Dropbox**, **OneDrive** — straightforward API connectors.
- Additional transcript connectors (Zoom AI Companion, Apple Intelligence summaries via Notes ingest).
- **Groups auto-suggest** pipeline (co-occurrence on calendar/email/Slack).
- **Contact entity-resolution polish** (the fuzzy-match + user-confirm UX).
- **Onboarding flow** (relationship-first first-run experience). Important to defer this to LATE — onboarding is what you build *after* you know the product.
- **Topic auto-extraction** (replace manually-tagged seed topics with extracted topics; ship the eval harness alongside).
- **Personal/work classifier** (the tri-state tagger from the architecture decisions).

## Seed Connector parity rule — **SUPERSEDED (removed in v1.0.0.0)**

> The parity rule is gone with the Seed Connector. `exportToSeed()` is no longer
> on the `Connector` contract, and the rule that replaced it is: every connector
> ships a FIXTURE behind its own `BRIEF_<SOURCE>_FIXTURE=1` env var, plus an
> integration test that drives the real client against it
> ([`CONNECTORS.md`](CONNECTORS.md) → "Adding a new connector", step 5).

Every connector built in Increments 6+ MUST implement `exportToSeed()` that produces the same record shape Seed Connector reads. Enforced as:

- **A test:** `connector.exportToSeed()` round-trips through Seed Connector → produces equivalent index state.
- **A CI check:** every connector PR must include a synthetic seed entry demonstrating its record format.
- **A demo command:** `brief seed import-from-real --connector gmail` writes your live Gmail snapshot into `seeds/personal/`.

This is what makes the Seed Connector permanent infrastructure. It's the contract that keeps the system simulatable forever.

## What this buys you

| Week | Milestone | What you can do |
|------|-----------|-----------------|
| 4-5  | Seed-UX demo | Show a friend the full Brief UX. Validate visual hypothesis. |
| 7-8  | Real-life Brief | Use Brief on your own Gmail + Apple Contacts/Notes. Validate value. |
| 10-11 | Real wedge | Pre-Meeting Brief on real meetings with real conversation history. **Persona interviews.** |
| 14-18 | More connectors | Slack, iMessage, WhatsApp, Outlook, transcripts. Brief covers most of your daily life. |
| 20-26 | Full v1 | Onboarding, classifier, topic auto-extraction, Groups auto-suggest, polish. |

The original "build all connectors first, then UX" path was 20-26 weeks before any user feedback. This path gives you actionable user feedback at week 5, real-data signal at week 8, and a real demo at week 11. **Three to five months earlier on the feedback loop that actually matters.**
