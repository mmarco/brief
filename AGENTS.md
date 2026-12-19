# AGENTS.md — Brief

Brief is a local-first Electron/TypeScript desktop app for a person's email, messages, meetings, notes and contacts. macOS has the established native flow; Windows ARM64 parity remains in validation. This is the shared project contract for every agent. Direct user instructions take precedence; project rules override generic skill defaults.

Read this file once, then load only the references needed for the task. Linked current rules are binding in their area. Use docs/history/ and archived changes only as historical evidence.

## Always preserve

- Never migrate, reset, delete or crash-test the real Brief profile. Use owned isolated temporary profiles or the owned personal root `Brief-Validation/personal/` ([personal test profiles](docs/agent-reference/personal-test-profiles.md)); preserve the exact authorized read-only exceptions in the validation reference.
- Launch development only with `npm run dev`. On macOS keep the shared bundle at `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` and its LaunchServices wrapper. Do not relocate/re-sign/rebuild it casually: grants depend on its identity. Windows uses its native launcher.
- Keep source acquisition read-only. Provider writes require the existing explicit user action, account permission and durable attempt owners. Uncertain sends never retry automatically. Ask/MCP has no write tool; stored credentials (the AI provider keys) use safeStorage, and no source stores a provider token. Every source but iMessage and Obsidian acquires and writes only through the browser-session path: provider sessions stay in the Brief-owned Chrome profile, no header, cookie or token leaves the page, and an import never marks mail read ([browser-session sources](docs/designs/browser-session-sources.md)). Brief's own Teams history calls are `GET` only; opening the self-chat lets the Teams client itself write the read mark of the user's own notes-to-self chat, and no other conversation is opened. New outbound destinations require authorization.
- Ask, priority matching, row summaries and group suggestions use the one selected AI vendor; OpenRouter alone adds a Shortlist model; a missing cloud key is refused, never routed elsewhere. Ollama is the user's own, on the loopback address only; Brief never installs, starts or stops it ([Priorities](docs/priorities.md), [Ask](docs/ask.md)). Contexts are stored/reported, never used to route or filter. Account modes (All accounts, Work, Personal) show whole accounts by each account's kind, never by a record's context (`openspec/changes/add-account-modes`). No product seed/demo mode or dormant retired feature switches.
- Preserve unrelated edits. Make no permission, profile, provider, signing or publication claim beyond observed evidence.

## Architectural rules

- Sources implement `Connector` and store versioned source-specific payloads through their existing repositories. Local preparation state is not source evidence.
- Keep heavy acquisition/deletion in backfill, search in retrieval, and display reads in the foreground/background readonly reader catalog. Main owns user-facing mutations, effects, authorization, grants and runtime state.
- Cross process boundaries through the shared typed IPC contract. Preserve account/generation fences; attachment actions carry stored IDs, never paths. Source/model text uses inert Markdown. The one exception is a mail body's original view: main sanitizes the stored HTML, and only the script-free email frame shows it. Media and email images use verified main-owned grants.
- Keep SQL in noun-scoped db owners. Migrations stamp their own version row; parent-table rebuilds use `foreignKeysOff` when required. Refuse newer profiles; no down migrations. Read `LATEST_SCHEMA_VERSION` and `PREFS_VERSION` from their code owners.
- Keep Contact recognition, explicit attention choices and source-owned memberships in their existing owners. Message-only names remain suggestions; known status requires qualifying evidence or explicit user recognition.
- Share rules and controllers instead of adding parallel implementations. Existing composers own sends, `useAskSession` owns Ask state, and shared readers/media owners retain their lifecycles.

Details: [Architecture](docs/ARCHITECTURE.md), [Engineering rules](docs/agent-reference/engineering.md), and the matching subsystem row below.

## Conventions worth keeping

- Strict TypeScript: preserve `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`; justify any `any` inline.
- Respect enforced import boundaries. Renderer imports renderer/shared-web code; Node helpers belong in shared-node. Use the `brief()` facade rather than `window.brief`.
- Use [Storybook](docs/storybook.md) as Brief’s official UI component library. Find the shipped component there first and import its renderer owner in product code. Keep stories beside their owners. Add or update stories in the same change as their visible states. Use full screens as composition examples. Derive the Subframe library from the merged stories.
- Reuse design tokens, owned Radix controls and shared components. Existing paging uses cursors, normally 50 rows (Inbox/Chat windows 25); only approved continuous histories virtualize with react-virtuoso.
- Put Vitest tests beside their owner and changed user flows in Playwright Electron specs. Use existing source fixtures/real-account contracts; inject clocks in date-sensitive tests.
- Use established vocabulary and names; let formatters/linters enforce style. Keep only conventions that prevent incorrect behavior or incompatible integration here; detailed examples belong in the linked reference.

## When to use which tool

| When | Use |
|---|---|
| Entering an unfamiliar area or understanding ownership/history | repowise `get_overview` once, then `get_context` / `get_why` as needed |
| Finding code, a symbol, its implementation or exact text | jCodeMunch `order` with `get_ranked_context`, `search_symbols`, `get_file_outline`, `get_symbol_source` or `search_text` |
| Editing existing code | Batch repowise `get_risk` for the files before editing; read only the ranges needed |
| Renaming, moving or deleting code | jCodeMunch `find_importers`, `check_references` and `get_blast_radius` first |
| Finishing code edits without a reindex hook | jCodeMunch `register_edit` for changed paths |
| Reviewing a branch or opening its PR | repowise `get_change_risk` on the actual base-to-head range after the last code edit |
| Searching docs, specs, data, SQL or YAML | `rg`; use native code search only after an index miss and document the miss |
| Every Superpowers or OpenSpec skill run, and the text it produces | Also load the `ste-hybrid` skill (Claude Code: `anthropic-skills:ste-hybrid`) every time, and pass it to subagents that write artifacts: STE for procedures, `tasks.md` steps, specs, docs, PR and commit bodies; plain prose for reasoning and trade-offs |
| Requirements are unclear | Superpowers `brainstorming` or OpenSpec Explore; reuse decisions already agreed in chat |
| A behavior/spec change is ready to plan | OpenSpec Propose creates the required artifacts; `writing-plans` refines its existing `tasks.md` in place |
| Implementing an approved plan | OpenSpec Apply plus `executing-plans`; delegate only when permitted and useful |
| A behavior regression, feature test or unexpected failure | `test-driven-development` / `systematic-debugging`; reproduce, then change the owner |
| A completed change needs review and shipping | `requesting-code-review`, `verification-before-completion`, then repository integration rules |
| Tool setup, hooks, indexing, plugin defaults or measurement | [Agent tooling](docs/agent-tooling.md); never let indexes rewrite agent files or send code to providers without approval |

Follow the indexed-code rules even without enforcement hooks. A missing/stale index is not evidence that code is absent. Follow the tooling guide for safe refresh/setup.

## When to load which reference or library

Read the matching row and its retained [engineering rules](docs/agent-reference/engineering.md) section before changing that area. Follow only relevant links, not this whole reference library.

| Task | Reference and existing owner/library |
|---|---|
| Product scope or data vocabulary | [Product](docs/PRODUCT.md), [Vocabulary](docs/VOCABULARY.md) |
| Process/IPC/database boundaries, migrations, storage | [Architecture](docs/ARCHITECTURE.md), [Engineering rules](docs/agent-reference/engineering.md), [Migration history](docs/migrations.md); Electron utility processes, better-sqlite3, shared zod IPC contract |
| Setup, launching, native bindings, helper pins, signing/TCC, packaging | [Build](docs/BUILD.md), [Worktrees](docs/WORKTREES.md), [Environment rules](docs/agent-reference/environment.md) |
| Adding/changing a source or account acquisition | [Connectors](docs/CONNECTORS.md), the matching `docs/sources/<source>.md`, [source contract](docs/designs/new-model-source-contract.md); `Connector` and per-source repositories |
| Foreground/background reads or read scheduling | [Foreground reader design](docs/designs/foreground-reader.md), reader acceptance; shared readonly catalog and ReaderLanes |
| Inbox, Chat or Contacts | [Inbox](docs/inbox.md), [Chat](docs/chat.md), [Contacts](docs/contacts.md), matching design/spec; existing composers, Contact resolution and local-state owners |
| Search, Ask, model prompts/tools or evidence | [Search](docs/search.md), [Ask](docs/ask.md), `brief-mcp-tools` spec; sqlite-rag-mcp port, sqlite-vec, in-process MCP and `useAskSession` |
| UI, typography, controls, long lists | [Storybook contributor guide](website/pages/contribute/storybook.md), [Design system](docs/DESIGN.md); local tokens/fonts, owned Radix controls, existing cursor paging and react-virtuoso for approved continuous histories |
| Markdown, citations or Obsidian grammar | [Ask](docs/ask.md), [Obsidian](docs/sources/obsidian.md); shared MarkdownViewer, react-markdown/remark-gfm and shared grammar owners |
| Attachments, reader media or PDFs | [Filename policy](docs/designs/attachment-filenames.md), [Reader media](docs/designs/reader-media.md); existing grants, YARL/plugins, Plyr, sandboxed PDF.js and pinned conversion worker |
| Back/Forward, routes, restoration or reading anchors | [Navigation history](docs/designs/navigation-history.md); renderer trail and existing domain restoration owners |
| Tests, fixtures, real accounts/models, latency or Ask/MCP review | [Validation rules](docs/agent-reference/validation.md); Vitest, Playwright Electron, existing BRIEF_* fixtures and approved real checks |
| Personal fixture or live profile, the `personal` and `live` projects, live test sends | [Personal test profiles](docs/agent-reference/personal-test-profiles.md); `npm run test:personal:setup`, the live test send guard (`src/main/liveTestGuard.ts`) |
| Existing behavior or deferred work | Relevant `openspec/specs/<capability>/spec.md`, focused `docs/designs/` reference and TODOS.md; consult old changes only for a missing decision |

## Keep the workflow proportional

Behavior changes and anything an existing spec covers use `openspec-propose`. Keep its proposal, design when required, spec deltas and `tasks.md`; follow the selected schema and explicit `skip_specs` rules. Propose plans only: implementation starts through OpenSpec Apply after the user asks. Docs/tooling fixes agreed in chat need no product spec.

Use `/ste-hyb` together with the Superpowers and OpenSpec skills every time, not only for documentation. Load it when a Superpowers or OpenSpec skill starts. It controls the language of each artifact that skill writes: proposal, design, spec deltas, `tasks.md`, review findings, PR description and commit body.

One plan means one authoritative `tasks.md`, not one document for the whole change. Let `openspec-propose` create it, then use `writing-plans` to refine that same file with owners/interfaces, acceptance assertions and `Verify:` commands. Keep decisions in proposal/design/specs and reference them. Expand only where ambiguity risks rework; create no parallel plan or implementation transcript.

Use focused failing-then-passing tests for behavior changes. Implement inline by default. Use independent branch review for substantive changes; avoid repeated full reviews of unchanged code. Update canonical documentation when its rule/contract changes, with a plain-language changelog for user-visible behavior. Link decisions instead of copying them across records.

## Verification: targeted during work, full at the end

| Phase | Required action |
|---|---|
| Implementation and review fixes | Affected Vitest tests, file-scoped checks and relevant Electron specs. Use `npm run test:e2e:targeted -- --explain` for branch selection, or repeat `--spec=e2e/<name>.spec.ts` for explicit smoke files. Delivery uses two audited workers, then serial foreground, without unrelated dependencies. Defer full fixture selections to final verification. |
| Final candidate, after review fixes and integration with current main | Run `npm run check`, `npm test` and one complete Electron gate: prefer `npm run test:e2e:parallel`, or use `npm run test:e2e`, or complete validated fixture shards plus the separate serial real/opt-in project on the same candidate. All three must pass before merge; no CI substitutes for them. Complete the Ask/MCP review below. |
| Failure or executable/test/build/dependency changes after final verification | Reproduce and fix with focused checks, then rerun the final gates whose inputs changed. A passing old full run does not validate changed runtime/test inputs. |
| Documentation-only edits after a pass | Keep runtime evidence when execution/test inputs are unchanged. Rerun affected formatting/docs checks; a config edit that affects tests/build is not documentation-only. |
| Unchanged code after merge | Perform the required owned dev-bundle smoke. Do not automatically repeat the full suite just because the merge changed a commit hash. Release or changed integration inputs require fresh relevant verification. |

The final phase is once per completed integrated change, not once per task or reviewer. Record the tested candidate/input-equivalent range and actual outcomes; skips, blocked real-source checks and platform limits remain explicit. Focused runs, including a hub's fixture selection, never substitute for a complete gate. Tooling/docs-only handoffs without a PR/merge may explicitly leave broad gates pending; never call those merge-verified. Use the [validation reference](docs/agent-reference/validation.md#electron-execution-modes) for preparation, mode isolation and existing real-cloud authorization.

## Before opening a PR: check the Ask tool surface

Always assess whether records/fields, search/query rules, Contacts, tool handlers or prompt building changed what Ask can read, match or return. If so, check tool descriptions, argument descriptions, TOOL_GUIDE, fixed Ask rules and the `brief-mcp-tools` spec; update stale parts and run the authorized Tier 1 real-model check when descriptions/prompts change. Full checklist and commands: [Validation rules](docs/agent-reference/validation.md). Record `MCP surface: ...` in the PR, including a reason when unchanged.

## Subagents

When delegation is permitted, use only gpt-6-sol/high or Claude Opus 5.5/high unless the user specifies otherwise; at most two of each run simultaneously, nested workers included. In Codex explicitly set `model: "gpt-6-sol"`, `reasoning_effort: "high"`, `fork_turns: "none"`. Claude Code dispatch syntax is in CLAUDE.md. Never silently substitute another model.

Pass the task, owned paths, project/index rules, relevant references and this model policy. Workers share the checkout: preserve others' edits. Give only the context required; do not copy full chat history.

## Merging and releases

For every merge, compare the final change with its base and review the contributor site in `website/pages/`. Update affected guides and their diagrams in `website/pages/public/diagrams/` in the same change. For renderer changes, check the Storybook examples and the [contributor guide to the component library](website/pages/contribute/storybook.md). Check platform setup, helper access, profile isolation, features, ingestion, retrieval, priorities and Ask tools against the changed code and locks. Update navigation and cross-links when a page moves.

Build the site before merge with `npm --prefix website run build` (install the site's locked dependencies with `npm --prefix website ci` in a fresh checkout). Open each changed page in the local preview and check its links, diagram labels and narrow layout. Record the pages updated and the check result in the PR. If the change has no documentation impact, record the reason.

Complete final verification above and the Ask surface check before merge. Use squash with `vX.Y.Z.W <type>: <summary> (#N)` and the appropriate CHANGELOG entry. Follow existing dev-bundle smoke and local packaging instructions; merging to main is not public publication. After a merge that changes what the renderer shows, run Brief-Dev on the real profile (`npm run dev` from the main checkout, look only) and update the Subframe library from the merged Storybook examples; never send real-profile content to Subframe. Record `Subframe: ...` in the PR. Procedure: [Validation rules](docs/agent-reference/validation.md#after-a-merge-update-the-subframe-library). Sync/archive completed OpenSpec changes, keeping genuinely outstanding platform acceptance explicit.
