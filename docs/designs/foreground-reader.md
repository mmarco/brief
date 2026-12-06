# Foreground and background app reads

The shared reader's queue could prioritize waiting pages, but could not preempt a synchronous SQLite query already running for quiet refresh. Brief now uses two independently supervised instances of `src/main/workers/reader-worker.ts`, each with its own readonly connection and queue, through `ReaderLanes`.

Initial/dependent reads and explicit selection, paging, expansion, Refresh, Retry and Back use foreground. Quiet event/timer/resume revalidation with usable data held, warm refills and model-driven scope queries use background. Initial automatic retries stay foreground. The same operation can run in either lane; intent is validated transport metadata and stays request-scoped across awaits.

All app database display reads share noun-owned catalogs, including Content detail, Contact history, Today, Inbox, provider Chat/local preparation, saved Ask/live/frozen sources and Slack picker rows. Main keeps bounded authorization and runtime overlays, file verification, grants and writes. Search/Settings retrieval, media conversion and acquisition keep their current specialized owners.

This supersedes only the one-process assumption in refactoring-roadmap-2026-10 D5 / `dec-one-reader-prioritised`. Fairness, queued-only sharing, two-second count aging and thirty-second deadlines remain per lane. Neither lane can settle the other's promises, and shutdown stops both before the profile closes. Shared CPU/disk load can still slow either process; no machine-speed guarantee is made.

See [architecture](../ARCHITECTURE.md), acceptance and tests, and the archived OpenSpec change for the complete decision and scenario record. No schema, preferences, source eligibility, provider permissions or Ask/MCP result contract changes.
