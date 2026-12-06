---
name: brief-release-notes
description: Use when the user asks what shipped in Brief, for release notes, a changelog or CHANGELOG entry, a "What's new" page, or whether a change is user-visible, naming PRs, a version, an OpenSpec change or a range such as "the last N PRs on main" or "since v1.86". Also use for research-only asks ("what's in #229", "did this ship"), which stop at the scope summary.
metadata:
  adapted-from: release-docs-generator 4.0 (sofia)
  version: "1.0"
---

# Brief release notes

Four steps: scope it from PRs and OpenSpec, verify it in the code, ask what the code can't answer, then draft the
notes. AGENTS.md outranks this skill. Merging to main is not public publication, and neither is drafting notes.

**Not this skill:** diagnosing a reported bug (`systematic-debugging`); writing a spec or plan (`openspec-propose`).

## Step 1 — Scope from PRs and OpenSpec

Repository: `mmarco/brief-assistant`, default branch `main`. The anchor sets the PR list:

| Ask | Command |
|---|---|
| Last N PRs | `gh pr list --state merged --base main --limit N --json number,title,mergedAt,files` |
| Version range | `git log --format='%h %s' vA..vB` (squash titles carry `(#N)`) |
| One change | its PRs in `openspec/changes/archive/*-<name>/` and the PR that archived it |

Read each PR with `gh pr view <n> --json title,body,mergedAt,files`. Then sort them:

- **User-facing:** touches `src/` behavior a person sees (`feat`, `fix`, `perf`, and anything with a CHANGELOG
  line). Find its OpenSpec change: `proposal.md` (why), `design.md` (D-numbered decisions), `tasks.md`.
- **Internal:** `docs`, `test`, tooling, agent instructions, and `docs(openspec): archive …` PRs. List them in one
  line each. An archive PR adds no behavior, but its synced spec text in `openspec/specs/` is the settled wording.

Shipped vs. not:

- Unchecked `- [ ]` tasks, "deferred" items in the PR body and matching `TODOS.md` entries are **not shipped**.
- **Done but gated:** Windows ARM64 parity still in validation, a source the PR says was not checked (no account),
  real-source checks that were blocked, full gates the PR says were not run. Say which.

**Output:** what shipped, what didn't, what is done but gated, and the internal list. Present it. **Stop here if
that is what they asked for.**

## Step 2 — Verify in the code

**Read the newest merged PR body first, then the last task groups of its `tasks.md`.** Owner requests often land
as late task groups after the PR body and the CHANGELOG bullet were written; they can reverse both.

Then confirm each claim in source, through jCodeMunch (`search_text` for the exact UI string, `search_symbols`,
`get_symbol_source`) and repowise `get_context` / `get_why`. Where facts live:

| Claim | Look in |
|---|---|
| Button labels, header contents, empty states | `src/renderer/src/pages/`, `src/renderer/src/components/`, and their `*.test.ts` |
| Links, what a source stores | `src/connectors/<source>/source-mapper.ts` |
| Migration number, what it rewrites, upgrade lock-out | `src/db/migrations/NNN_*.sql`, `docs/migrations.md` |
| Exact user-visible behavior | the `#### Scenario` blocks in `openspec/specs/<capability>/spec.md` |
| What Ask can read | the PR's `MCP surface:` line, then the `brief-mcp-tools` spec |

A search hit is not proof a surface exists; find where it renders. When a claim can't be settled from source,
mark it `[UNVERIFIED]` in the draft and list it for the user. Never open the real Brief profile to check a claim.

**Output:** a verified fact list with `file:line` evidence, and every contradiction with the PR body, the
CHANGELOG or the spec flagged first.

## Step 3 — Ask what the code can't answer

Two to four questions, only what remains open:

1. **Version.** The squash title's `vX.Y.Z.W`, `VERSION` and `package.json` can disagree. Which number heads these notes?
2. **Audience.** CHANGELOG only, or also a "What's new" page for people outside the repo?
3. **Caveats.** Ship unverified or gated items with a caveat, or hold them back?
4. **Fixes.** A contradiction found in Step 2: fix the CHANGELOG line, the code, or both?

## Step 4 — Draft the notes

**CHANGELOG entry**, in the `## Unreleased` section, matching the entries already there:

```markdown
### <Plain-language title> (<openspec-change-name>)

- **Fixed:** **<Exact UI label>** <what went wrong, as the user saw it>. It now <what happens>.
- **Changed:** ...
- Migration NNN <what it does to stored data>. Older builds cannot open the upgraded profile.
```

Bold the labels exactly as the UI renders them. One bullet per thing a person notices; say what they saw, not
what the code did. Edit `CHANGELOG.md` only when the user asks; otherwise present the draft.

**What's new page** (only when asked in Step 3): sanitize it. Strip OpenSpec change names, D-numbers, file paths,
IPC channels, test IDs, migration file names and schema numbers, then search the draft for each of those patterns
rather than trusting a read-through. Publish it as a private Artifact; never post or send it anywhere.

## Rules that keep this honest

- **Done ≠ shipping.** A checked task can still be platform-gated or unverified on a source. Say so.
- **Bug-fix PRs are the best "known issues" source.** They name the exact failure the user saw.
- **Use the product's words:** `docs/VOCABULARY.md` for nouns (Contact, Content, Ask, Inbox), the UI for labels.
- An internal PR never gets a user-facing bullet, even when it is large.

## Never

- Read `.env`, `.env_local*`, `*.pem`, `*.key`, credentials, tokens or the real profile.
- Echo a credential, a real account address or message content into a draft.
- Publish, post or send notes on the user's behalf.
