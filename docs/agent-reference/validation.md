# Validation and account permissions

Current detailed rules referenced by [AGENTS.md](../../AGENTS.md). Read only the section relevant to the task. AGENTS.md owns workflow and verification scheduling; this reference preserves domain/operational constraints. Root-relative code paths in backticks are repository paths.

## Real-cloud test authorization

Use synthetic fixtures and an isolated profile by default. Before a real-cloud test, get explicit approval from the owner of the account and the data for the named provider, model and test. Keep credentials, real records and private logs outside the repository.

The real-tool Ask test can send records to the selected provider and its upstream model. Use an isolated profile with data the owner has approved for that destination. A contributor must obtain permission for each real account or profile they use.

For live sends, get the account owner’s explicit approval for each test and its recipients. Configure the local allowlist and keep the live send guard active. See [Personal test profiles](personal-test-profiles.md).

## Testing

- Working in a git worktree: read [docs/WORKTREES.md](../WORKTREES.md) first (setup is `npm ci`, nothing else; running a worktree's code in the shared Brief-Dev.app without losing grants).
- Unit tests: `npm test`. Check: `npm run check` (typecheck, `prettier --check .` and `eslint .`; `npm run format` writes Prettier's style). ESLint enables only `no-floating-promises`, `switch-exhaustiveness-check` and
  `no-explicit-any` (a warning); import cycles are `no-import-cycles` in `tests/architecture.test.ts`. `pretest` refuses a `node_modules` older than `package-lock.json` (`scripts/check-install.cjs`), naming the package and saying
  to run `npm ci`.
- Latency tests: `npm run test:latency` runs the `*.latency.test.ts` files alone, one at a time (`pretest:latency` runs the same `check-install.cjs`); `npm test` excludes them (unless `BRIEF_LATENCY=1`), because their wall-clock
  bounds fail under full-suite load (`personResolution.latency` measured 513 ms against 500 ms on 2026-10-09). That 500 ms is the default bound, five times the user's 100 ms: the strict bounds of `personResolution.latency` and
  `contactConversation.latency` also need `BRIEF_RESOLVER_LATENCY_QA=1` or `BRIEF_CONVERSATION_LATENCY_QA=1`, as in `BRIEF_LATENCY=1 BRIEF_RESOLVER_LATENCY_QA=1 npx vitest run src/db/contacts/personResolution.latency.test.ts` (without
  `BRIEF_LATENCY=1` Vitest finds no file to run).
- E2E: `npm run test:e2e` (`pretest:e2e` fetches Electron, rebuilds the native modules, builds and refreshes Brief-Dev.app). It runs one spec file at a time on Windows for native-window/focus and frame-timing acceptance, and up to three on macOS (run-e2e-in-parallel); a file's tests stay in order on one
  worker. Two Playwright projects, split by file name in `e2e/helpers/projects.ts` (`tests/e2eProjects.test.ts` pins it): `real` (`qa-real-*`, `manuscript-*`, `sqlite-consumer-real-*`) runs one at a time beside `gate`, everything
  else. A new spec that reads a real store or shares something outside the machine (an account's request limit, a consent screen, a person, a fixed folder) takes one of those prefixes. Debug a failure serially with `npm run
  test:e2e -- --workers=1`. Concurrent Brief-Dev.app instances interleave their lines in `main.log`.
- **Scheduling:** follow [AGENTS.md](../../AGENTS.md#verification-targeted-during-work-full-at-the-end). During implementation/review run affected unit tests and relevant E2E specs. The full check/unit/E2E gate runs only on the completed integrated candidate after review fixes, before merge; repeat only gates invalidated by later changes. Documentation-only edits retain runtime evidence when execution/test inputs are unchanged. There is no automatic duplicate full run on unchanged main.

### Electron execution modes

| Mode | Command and scope |
|---|---|
| Focused iteration | `npm run test:e2e:targeted -- --explain` selects QA Quick and affected fixture specs, including transitive helpers. Repeat `--spec=e2e/<name>.spec.ts` for explicit smoke files. Exact file filters disable dependency expansion. Two audited delivery workers finish before one foreground worker. List reporting preserves full-gate HTML evidence. |
| Complete local gate | Prefer `npm run test:e2e:parallel`: every case belongs to the audited two-worker delivery phase, serial foreground phase or serial real/opt-in phase. The ordinary `npm run test:e2e` remains a complete default/serial diagnostic alternative on Windows. Tests within files stay ordered. |
| Independent fixture shards | `npm run test:e2e:shard -- --shard=1/2 --run-id=<unique-id>` uses a clean committed candidate, one worker per isolated machine/VM with its own checkout/home, and duration-balanced whole-file assignments. Never run native foreground shards concurrently on one desktop. |
| Validated collection | `npm run test:e2e:merge -- --run-id=<id> <runner-directories...>` requires every matching successful shard. It checks revision, recorded runtime versions, plan, ZIP integrity and every actual case/outcome against the current gate listing before publishing HTML. Then run `npx playwright test --project=real --workers=1` separately on the same prepared candidate, preserving permissions/opt-in flags. Fixture collection alone is not a complete gate. |

Focused and local parallel commands prepare once per invocation, before workers. `--no-build` on the focused runner requires unchanged prepared source/resources; `--workers=1` serializes delivery, and higher counts are refused. The shared allowlist is in `scripts/e2e-execution.mjs`: keyboard, focus, geometry and frame acceptance remain serial. Add entries only after profile/stub/chooser isolation review and repeated native two-worker evidence; split independent scenarios before widening concurrency. Private snapshot evidence retains its existing owner and is refused by fixture shard commands. Timing weights affect scheduling, never coverage. See measured runtime and commands.

On Windows ARM64, build the local unsigned package for the same candidate with `npm run package:win:arm64:dir` before the complete gate (or supply that candidate's package through `BRIEF_PACKAGED_TEST_DIR`). The packaged PDF/native tests use this artifact. `pretest:e2e` prepares development output but does not refresh the ignored `release/` package; an older package can reject a newly seeded owned profile as too new and leave Playwright waiting for a window.

### Fixtures and special checks

The opt-in write proofs of Gmail, Outlook Mail, Slack and WhatsApp run through the check runner (`npx tsx scripts/browser-session-check.ts --profile <dir> --source <kind> --write <approved recipients file>`), only to a recipient that the approved file lists. Run a write proof only with the account owner's explicit approval.


- Dev: `npm run dev` (always real connectors unless a fixture flag is set).
- Re-download helpers: `npm run install:helpers` (or `install:imsg`).
- Component gallery (`e2e/component-gallery.spec.ts`): `npm run pretest:e2e` builds `out/component-gallery`. On macOS the spec needs Playwright's headless Chromium: `npx playwright install chromium-headless-shell` (a download; ask first). Under Node 26 the install can stop during extraction with 0% CPU. If it stops, copy the downloaded zip from the `playwright-download-*` temporary folder, stop the install, then unpack the zip with `ditto -x -k <zip> ~/Library/Caches/ms-playwright/chromium_headless_shell-<build>`.
- `BRIEF_SETUP_FIXTURE=skipped` (dev only, set by `playwright.config.ts` for every launch) reads a profile with no Setup recorded as Setup skipped, so empty fixture profiles open as before instead of first-run Setup; `e2e/setup.spec.ts` launches with `off` to drive Setup.
- `BRIEF_OLLAMA_ORIGIN=http://127.0.0.1:<port>` (dev only; simplify-ai-provider-settings task 8.1) points "Ollama · this Mac" (Ask, the model lists, matching) at a loopback stub in place of the user's Ollama at `127.0.0.1:11434`; any other value is refused (`src/main/localOllama.ts`, `userOllamaOrigin`). The stub is `e2e/helpers/ollamaStub.cjs`; `e2e/helpers/scriptedModel.ts` serves the same Ollama API beside its scripted chat answers. A spec that wants no local model reachable sets `http://127.0.0.1:1`. Smoke: `e2e/ollama-stub.spec.ts`.
- `BRIEF_ASK_KEYS_FIXTURE=1` (dev only) stores Settings › AI provider keys with the identity cipher instead of `safeStorage`, so Playwright's stock Electron never touches the Keychain; `e2e/ask-backend-required.spec.ts`.
- `BRIEF_PRIORITY_MATCH_FIXTURE=<absolute path to JSON>` (dev only, through the dev fixture port; add-inbox-priorities D13) replaces the priority matcher's llmapi.ai call with scripted answers. The file is a list of `{ "contains": string, "answers": { "<priority text>": number } }`. A message gets the answers of the first entry whose `contains` is a case-sensitive substring of its text; a priority that the entry does not name, or every priority when no entry matches, gets `0`. Matching is on when `llm.priorityMatching` is true, with no LLM API key. The file must be inside the test profile (the app's `userData` directory, after links are resolved); a file outside it stops the start. Main reads the file once at start; a missing, non-JSON or misshapen file stops the start with an error that names the variable only.
- Fixtures (dev only): `BRIEF_GMAIL_FIXTURE=1` (the fixture Google sign-in page and the fixture Gmail, Calendar, Contacts and Drive web apps in the test Chromium, driven through `globalThis.__briefBrowserFixture` and `e2e/helpers/googleBrowserFixture.ts`; the filing and media corpora are e2e helpers, `e2e/helpers/gmailFixtureMail.ts` and `e2e/helpers/gmailMediaCorpus.ts`, and `IMSG_STUB_SCENARIO=media` with `IMSG_STUB_ATTACHMENTS_ROOT` at `src/connectors/testing/media` gives iMessage's media corpus; `BRIEF_GMAIL_FIXTURE_STATE=<file>` keeps the mailboxes across a relaunch; `BRIEF_GMAIL_FIXTURE_COMPOSE=check-fail` fails Check again's Sent-evidence read; docs/sources/gmail.md), `BRIEF_IMESSAGE_FIXTURE=1` (no FDA; knobs under "iMessage", including `IMSG_STUB_SCENARIO=later-arrival|send-automation-denied`, `IMSG_STUB_NOW`, `IMSG_STUB_SEND_SEQUENCE` with `IMSG_STUB_SEND_STATE`, and a recording Messages launcher that never opens Messages), `BRIEF_APPLE_MAIL_FIXTURE=1`, `BRIEF_APPLE_NOTES_FIXTURE=1` and `BRIEF_CONTACTS_FIXTURE=1` (each selects the fixture iCloud pages, `src/connectors/apple-*/browser/__fixtures__/`, in the test Chromium;
  `src/main/browser-session/fixtureMode.ts`). `e2e/contact-docs.spec.ts` drives Contacts and iMessage fixtures together through reimport, Delete and relaunch. `BRIEF_WHATSAPP_FIXTURE=1` (the fixture WhatsApp Web, driven through `e2e/helpers/whatsappSending.ts`); `e2e/whatsapp.spec.ts`, `e2e/whatsapp-sending.spec.ts` and `e2e/whatsapp-sending-recovery.spec.ts`. `BRIEF_OBSIDIAN_FIXTURE=1` (the checked-in `seeds/obsidian-fixture/vault`) or an absolute path to a copy of it, in place
  of the folder picker; `e2e/obsidian.spec.ts`. `BRIEF_SLACK_FIXTURE=1` (knobs under "Slack"); `e2e/slack.spec.ts`. `BRIEF_OUTLOOK_MAIL_FIXTURE=1` (the fixture sign-in page and the fixture Outlook web app; accounts
  `fixture-user@outlook.com` and `fixture-work@contoso.example`; the dev-only `globalThis.__briefBrowserFixture.outlook` hook in `src/main/devFixtures.ts`, through `e2e/helpers/outlookBrowserFixture.ts`); `e2e/outlook-mail.spec.ts` (in-process and worker-mode tests),
  `e2e/outlook-mail-signin.spec.ts`, `e2e/outlook-mail-stars.spec.ts`, `e2e/browser-session-outlook.spec.ts`.
- Real-source checks (each needs the user's go-ahead, uses an isolated temp profile through the LaunchServices wrapper, logs aggregates only, and skips itself without its flag; run `npm run build:test` first, because a plain `npm run build` has no development switches and would drop the fixture and QA names; older validation records that say `npm run build` predate that rule):
  - The 11 browser-session sources (Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp and the 4 Apple sources): `npx tsx scripts/browser-session-check.ts --profile <dir> --source <kind>` on a test profile outside the real Brief data folders. It replaces the earlier `e2e/qa-real-*` specs of these sources (add-browser-session-sources task 17.12). Evidence: `docs/validation/browser-session-sources.md`.
  - iMessage: `BRIEF_IMESSAGE_QA=1 npx playwright test e2e/qa-real-imessage.spec.ts`; read-only store probe: `scripts/probe-imessage.ts`. Evidence: `docs/validation/imessage-source-storage.md`.
  - Obsidian (the real vault read only; a live edit on a fixture copy; checks the bundle's CDHash): `BRIEF_OBSIDIAN_QA=1 BRIEF_OBSIDIAN_QA_VAULT=<vault> npx playwright test e2e/qa-real-obsidian.spec.ts`. Walk timings: `npx
    vite-node scripts/time-obsidian-walk.ts -- --vault <path>`. Evidence: `docs/validation/obsidian-source-storage.md`.
  - Tool-driven Ask over a copy of the normal profile (sends one question to Claude, whose tools send real records, and one to the user's own Ollama at the standard address, skipping when Ollama does not answer; a second test sends one to LLM API on a `VACUUM
    INTO` copy): `BRIEF_REAL_TOOL_ASK_QA=1 npx playwright test e2e/qa-real-tool-ask.spec.ts`. Evidence: `docs/validation/mcp-tool-ask.md`.
  - LLM API model benchmark over its own `VACUUM INTO` copy (real records to llmapi.ai, each model's upstream and, with `--judge`, Anthropic): `npx vite-node scripts/bench-ask-llmapi.ts -- --models <id@effort,…> --questions
    docs/validation/ask-fast-models/questions/sampleA.json --snapshot both --judge`. It paces under the gateway's 30-per-minute limit, prints aggregates only and writes traces outside the repo; `--synthetic` checks the wiring with
    no profile and no network. Evidence: `docs/validation/ask-fast-models.md`. Without `--models` it benchmarks the user's Settings selection with their saved Ask instructions (`--shipped-prompt` for the default ones).
  - **LLM API model ids are never hard-coded outside the default constants.** The real-model checks (`qa-real-llm` LLM API, `qa-real-tool-ask`) and the LLM API scripts take the model and effort from the user's Settings through
    `llmapiSelection` (`scripts/lib/askBench.ts`: `readPrefs` read-only + `resolveAskRoute`); tests compare against `DEFAULT_LLMAPI_MODEL` / `DEFAULT_LLMAPI_EFFORT`.
  - Hot reads on the real profile, in place (the one exception to "on a copy"; see "Profile and migrations"): `npm run probe:hot-reads` (`--counts`, `--sizes`; `--profile <path>` for another file). Read-only and aggregates only:
    never make it write or print a value. Run it before a release and compare with the baseline in `docs/validation/hot-reads.md`.
  - Basic search over a copy of the normal profile (needs an installed Nomic): `BRIEF_REAL_BASIC_SEARCH_QA=1 npx playwright test e2e/qa-real-basic-search.spec.ts`. Evidence: `docs/validation/basic-rag-search.md`.
  - Real LLM Ask (with the account owner's approval): `e2e/qa-real-llm.spec.ts`; run `-g "Tier 0"` after changing the local default model, and `BRIEF_LLMAPI_QA=1 … -g "LLM API"` after touching `llmapi.ts` or `openaiChat.ts`.

## Playwright test agents

The Playwright test agents (planner, generator, healer) drive Brief through the seed `e2e/qa-real-agent-seed.spec.ts`
and `e2e/helpers/agentFixtures.ts`. The fixture gives Brief's Electron context to Playwright's test server through a
private Playwright hook (`playwright/lib/mcp/test/browserBackend.js`). After each Playwright update, run the seed and one
`planner_setup_page` call before you trust the agents.

When a frozen personal fixture exists, the seed opens Brief on a clone of it for that run and removes the clone after
the run. Without a fixture, the seed opens Brief on a new empty temporary profile. To build the fixture, do the
procedure in [personal test profiles](personal-test-profiles.md).

CAUTION: Do not commit a plan, a test, a snapshot or a log that holds content from the fixture. The repository is
public. `.playwright-mcp/` and `test-results/` are not tracked, but they are inside the checkout.

## Before opening a PR: check the Ask tool surface

Ask's model knows Brief only through what the MCP server tells it, so a change that alters what a tool can read, match or return can leave the model working from a stale picture: it then misuses or skips a capability, and no test
fails. Before creating any PR, decide whether the change touches that surface. It often won't; the check must still happen.

**It needs a look when the change alters:**
- what a record carries or how it reads: a new source kind, new or renamed fields in `readRetrievalSource` / `retrievalMetadata`, participants, dates, calendar fields, body statuses;
- what can be found or how: the search engine, query rules, ranking, eligibility (`sourceEligibleSql` and its `active` / `retrieval` purposes), retained-record provenance (`sourceStatus`, `version`), snippets, the person leg, card folding;
- Contacts: resolution (`personResolution.ts`), association (`contactRelations.ts`), kinds, decisions, redirects;
- any tool's handler or its db reader (`src/mcp/tools/`, `recordListing.ts`, `search.ts`, `sourceCalendar.ts`), or how Ask builds its prompt or replays tool results (`src/ask/`).

UI-only, connector-acquisition-only (no change to what is stored or read), build, tooling and docs changes don't need it.

**What to check, and update in the same PR when stale:**
1. Tool descriptions: the `*_DESCRIPTION` constants in `src/mcp/tools/*.ts`.
2. Argument schemas and their `.describe()` text: `src/mcp/server.ts`. The catalogue is exactly the tools in `BRIEF_TOOL_NAMES`; adding or removing a tool needs a `brief-mcp-tools` spec change.
3. The tool guide `brief_context` returns: `TOOL_GUIDE`, `src/mcp/tools/context.ts`.
4. The fixed Ask rules sent ahead of the user's prompt: `ASK_TOOL_RULES` and `ASK_SAFETY_PREAMBLE`, `src/shared/web/askPrompt.ts`.
5. The fields each tool returns: does the model get what the change added (and not what it removed)?
6. The spec: `openspec/specs/brief-mcp-tools/spec.md` (through the change's delta).

When any of 1–4 changes, run the focused unit tests (`src/mcp/server.test.ts`, `src/mcp/tools/context.test.ts`, `src/ask/promptTranscript.test.ts`) and the real-model check `e2e/qa-real-llm.spec.ts -g "Tier 1"` (with approval under "Real-cloud
test authorization"). **Record the outcome in the PR description** as one line, either what was updated or why nothing was needed: `MCP surface: updated search description and TOOL_GUIDE` or `MCP surface: no change (UI-only)`.
Example: align-ask-tool-guidance (2026-09-26) updated items 1–4 after read-contacts-through-identities changed what `search` and `find_people` do.

## After a merge: update the Subframe library

The Subframe project holds the downstream component library and reference pages. [Storybook](../storybook.md) shows the shipped components. Use the merged stories as the source for each Subframe update.

Do this procedure after a squash merge that changes a shipped component, its visible states, or a screen composition.
If the change has no effect on the library, record `Subframe: unchanged, <reason>` in the PR.

**Before you start**

- The PR is merged and the main checkout is at the merge commit.
- You have the Subframe tools (the `subframe:design` and `subframe:import` skills).

**Steps**

1. Quit a Brief-Dev that is in operation.
2. Run `npm run dev` in the main checkout. Brief-Dev starts on the real profile with the merged code. This run is
   also the owned dev-bundle smoke.
   CAUTION: Only look at the screens. Do not migrate, reset or delete the profile, and do not send a message.
3. Open each screen that the PR changed, in light appearance and in dark appearance. Include the compact width when
   the PR changed the shell.
4. Start `npm run storybook` at the merge commit. Open each affected component state and full-screen example.
5. Compare the corresponding Subframe items with those stories. Update the components before their reference pages. Check labels, order, spacing, appearance, and compact layouts.
   WARNING: Use only fictional story data and story captures in Subframe. Keep real-profile content on the device.
6. Compare each updated Subframe item with its source story again. Correct differences that Subframe can represent.
7. Add the merge commit, Subframe item, story ID, and remaining fidelity gaps to **Brief library import — provenance & gaps**.
8. Record the result in the PR as one line: `Subframe: updated <items>`. If an item cannot follow the live UI, name
   it and give the reason.

**Result**

The Subframe library and its reference pages show the UI of the merge commit, with made-up data only.

## Teams checks

Use the [Teams validation procedure](../validation/teams.md). Test chat actions on an authorized conversation only. Verify receipts with an independent sender. Use an authorized existing channel for post and reply checks. Keep each operation unavailable until its evidence is conclusive.
