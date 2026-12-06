# Agent tooling: Superpowers, OpenSpec, repowise and jCodeMunch

How Claude Code and Codex work in this repository. Three tools sit on top of
OpenSpec, each with one job:

| Tool | Job | What it is | Where it lives |
|---|---|---|---|
| **Superpowers** | The process: *how* the agent works | A plugin of skills (brainstorming, writing-plans, subagent-driven-development, test-driven-development, systematic-debugging, requesting-code-review, verification-before-completion, finishing-a-development-branch) that trigger on their own | Claude Code `superpowers@claude-plugins-official`, Codex `superpowers@openai-curated-remote` |
| **OpenSpec** | The record: *what* was agreed | `openspec/changes/<name>/` (proposal, design, spec deltas, `tasks.md`) and `openspec/specs/` | This repo; skills in `.claude/skills/` and `.agents/skills/` |
| **repowise** | The map: the repo's shape, history, decisions and risk | Local index of the call graph, git history, a generated wiki and health scores, served over MCP (`get_overview`, `get_context`, `get_answer`, `get_why`, `get_risk`, `get_change_risk`, `get_health`, `get_dead_code`, `search_codebase`, `get_symbol`) | `.repowise/` in the repo (gitignored). Claude Code: the `repowise@repowise` plugin (server, skills, hooks). Codex: user-level MCP server `repowise` |
| **jCodeMunch** | The lens: the exact code | Tree-sitter symbol index served over MCP behind a three-tool front door (`order`, `route`, `menu`): symbol search, one symbol's source, file outlines, text search, importers, references, blast radius | `~/.code-index/`; user-level MCP server `jcodemunch` in both apps |

Open [diagrams/agent-toolchain.html](diagrams/agent-toolchain.html) for the
swimlane: Superpowers runs the steps, OpenSpec holds the record from proposal
to archive, repowise feeds orientation and change risk, and jCodeMunch feeds
exact code to the plan and the build.

## Precedence

[AGENTS.md](../AGENTS.md) is the shared project contract. CLAUDE.md is the
Claude Code adapter. Direct user instructions take precedence; project rules
replace generic skill defaults. OpenSpec owns proposal/design/spec/task
artifacts; Superpowers supplies discovery, test-first execution and review.
Keep their planning boundary: Propose does not authorize implementation.

## Why the tools are enforced, not just described

Installed and described, repowise and jCodeMunch went unused. Measured on the
same exploration prompt (2026-10-11, `agent-scorecard`, below):

| Setup | jCodeMunch share of code exploration | repowise calls | Whole-file code reads |
|---|---|---|---|
| 84 earlier sessions in this repo (64 Claude Code, 20 Codex) | 0% | 0 | median 47 |
| Tools installed, rules in CLAUDE.md | 0% | 0 | 5 |
| + directive at the top of CLAUDE.md, jCodeMunch strict mode | 70% | 1 | 2 |
| + `alwaysLoad`, the shell guard, the repowise plugin | 88% | 0 | 0 |
| + the pre-edit `get_risk` rule, on a real five-file edit | 92% | `get_risk` before every edit | 0 |
| Codex (gpt-6-sol), this AGENTS.md and no hooks, same edit | 100% | `get_context`, then `get_risk` before the patch | 0 |

In Claude Code two things moved behaviour, and advice alone (rules, a
briefing, a skill description) never did. Codex followed the AGENTS.md
directive on its own in the one run measured, though it read code mostly
through jCodeMunch's whole-file `get_file_content` rather than by symbol:

1. **The tools are loaded.** Claude Code defers MCP tool schemas behind
   `ToolSearch` by default, and a deferred tool the agent never loads is
   never called. jCodeMunch is registered with `"alwaysLoad": true`. The
   repowise plugin's server cannot take that setting, so the directive at the
   Claude adapter points here for the deferred-tool setup. Load the needed
   repowise tools with `ToolSearch` before calling them.
2. **The shortcut is refused.** jCodeMunch's own docs say it: installing the
   tools "does not guarantee your agent will use them … A prompt policy can't
   stop this." Hooks refuse the native route and name the call to make
   instead.

### Claude Code deferred-tool lookup

Load the repowise tools in one ToolSearch call before using them:

```text
ToolSearch select:mcp__plugin_repowise_repowise__get_risk,mcp__plugin_repowise_repowise__get_change_risk,mcp__plugin_repowise_repowise__get_context,mcp__plugin_repowise_repowise__get_answer,mcp__plugin_repowise_repowise__get_overview,mcp__plugin_repowise_repowise__search_codebase
```

## What is enforced, and where

Claude Code, through hooks in `~/.claude/settings.json` and the repowise
plugin:

| Rule | Mechanism |
|---|---|
| Whole-file Read, Grep and Glob on code are refused; a partial Read (`offset`/`limit`) of the lines being changed passes, since Claude Code needs a Read before an Edit | jCodeMunch strict mode: `jcodemunch-mcp hook-pretooluse` with `JCODEMUNCH_ENFORCE=strict` |
| `rg`, `grep`, `find`, `fd`, `cat`, `sed`, `head`, `tail` and `awk` on code inside the repo are refused; docs, specs, data, piped output and files outside the repo pass; `# index-miss` at the end of a command is the fallback after jCodeMunch came up empty | `~/.local/bin/agent-index-guard pre` (PreToolUse on Bash); jCodeMunch's documented "Read Guard", which its strict hook only advises on for Bash |
| An Edit, Write or MultiEdit of an existing, non-test code file needs a prior `get_risk` naming that file or its folder; tests and new files are exempt, so red-green TDD starts unhindered | `agent-index-guard pre` (PreToolUse on Edit, Write, MultiEdit), recording `get_risk` targets through `agent-index-guard post`; the repowise plugin's `pre-modification` skill as a rule |
| `gh pr create` needs `get_change_risk` or `get_risk` after the session's last code edit | `agent-index-guard`; the plugin's `change-review` skill as a rule |
| Every edited file is re-indexed | `jcodemunch-mcp hook-posttooluse` |
| Session start: index freshness and the standing decisions for the working set; edit-time decision and bug-history notices | the repowise plugin's hooks (`repowise-augment`) |
| Subagents get jCodeMunch's brief | `jcodemunch-mcp hook-subagent-start` |

Exploration is deliberately not gated: repowise's design delivers orientation
through its session-start briefing and keeps its MCP tools "for deeper
questions".

Codex has the two MCP servers and the same shared rules, but none of the
Claude Code enforcement hooks. Follow AGENTS.md deliberately in either app.

## One change, step by step

1. **Discover when needed.** Use brainstorming or OpenSpec Explore for open
   requirements. Reuse agreed decisions; use the indexes and only relevant
   references from AGENTS.md.
2. **Propose.** Keep using `openspec-propose`. It creates every required
   schema artifact: proposal, design when required, spec deltas (unless
   explicitly skipped), and `tasks.md`. Follow CLI dependency order and the
   planning-only boundary.
3. **Refine the same plan.** Use `writing-plans` on that existing `tasks.md`:
   owners/interfaces, acceptance assertions and `Verify:` commands. One plan
   means one implementation checklist, not removal of the other artifacts.
   Do not create a parallel `docs/superpowers/` plan or copy implementation
   bodies into prose. Later revisions update the existing OpenSpec artifacts.
4. **Apply after authorization.** Use OpenSpec Apply and `executing-plans`
   inline by default. Delegate independent work only when permitted/useful,
   under AGENTS.md's explicit model limits. Use focused red-green checks for
   behavior changes; tick tasks as actual work completes.
5. **Review, then final gates.** Request one independent branch review for
   substantive work, fix material findings with targeted checks, and integrate
   current main. Then run the full gates once at the end, before merge, as
   [AGENTS.md specifies](../AGENTS.md#verification-targeted-during-work-full-at-the-end).
   Repeat only gates whose inputs changed; documentation-only edits do not
   invalidate runtime evidence. Complete the Ask/MCP surface review.
6. **Integrate.** Follow AGENTS.md's squash/release policy, authorized merge
   scope and OpenSpec sync/archive lifecycle. Unchanged post-merge code needs
   the owned dev-bundle smoke, not another automatic full E2E cycle.

Behavior/spec changes use OpenSpec. Agreed docs/tooling and one-line fixes
need no product specification. Update changed canonical contracts and link
existing decisions rather than reproducing them across documents.

The full Electron gate may use `test:e2e:parallel`, the ordinary `test:e2e`, or
complete validated fixture shards plus separate serial real/opt-in acceptance.
Focused runs never replace it. Commands, isolation and report validation live
in [the validation reference](agent-reference/validation.md#electron-execution-modes).

## Which index for which question

| Question | Tool |
|---|---|
| What is this area, its layout, its entry points? | repowise `get_overview`, `get_context` |
| How or where does X work? | repowise `get_answer`, `search_codebase`; jCodeMunch `get_ranked_context` |
| Why is it built this way? | repowise `get_why`, then AGENTS.md and `openspec/specs/` |
| Where is X defined, what is its source, what is in this file? | jCodeMunch `search_symbols`, `get_symbol_source`, `get_file_outline` |
| Where does this text or literal appear in code? | jCodeMunch `search_text` |
| Who imports or references X; what breaks if I rename or delete it? | jCodeMunch `find_importers`, `check_references`, `get_blast_radius`, `check_rename_safe` |
| Is this file risky to edit (bug history, co-changes, test gap)? | repowise `get_risk` |
| How risky is this diff; which tests should run; what is missing? | repowise `get_change_risk`, `get_risk` with `changed_files` |
| Text in docs, specs, migrations' SQL, JSON or YAML | `rg` |

Every jCodeMunch action goes through `order` (`order {"action":
"search_text", "args": {"query": "..."}}`); `menu` lists them and `route`
picks one from a sentence. An empty result is not proof of absence unless its
`_meta` verdict says the scan is citable.

## Keeping the indexes fresh

Git hooks keep both indexes current as PRs arrive. Each calls
`~/.local/bin/agent-index-refresh`, which returns at once and refreshes in the
background:

| Hook | Fires on | Refreshes |
|---|---|---|
| `post-merge` | `git pull` | repowise and jCodeMunch |
| `post-checkout` | a branch switch (not `git checkout -- <file>`) | repowise and jCodeMunch |
| `post-rewrite` | rebase, `commit --amend` | repowise and jCodeMunch |
| `post-commit` | a local commit | jCodeMunch; repowise's own block in the same hook updates repowise |

- After a squash merge, `repowise update` finds no changed files and would
  keep recording the branch commit; the refresh script then records `HEAD`
  (`repowise update --since HEAD`), so new worktrees can seed from the main
  index instead of re-indexing from scratch.
- Refreshes are serialized per worktree. Log: `.git/agent-index-refresh.log`
  (in a linked worktree, under its own git dir).
- **A new worktree** is indexed once by hand, because Claude Code's worktree
  creation does not fire `post-checkout`:
  `repowise init --yes --no-prose --no-claude-md --no-agents --no-codex --no-distill-hook --no-editor-setup`
  (it seeds from the main checkout in seconds) and
  `jcodemunch-mcp index "$PWD"`.
- In Claude Code, jCodeMunch re-indexes each edited file itself; elsewhere,
  `register_edit` the changed paths.

## Measuring it

`~/.local/bin/agent-scorecard` scores a session from its transcripts
(subagents included) against the checks above:

```bash
agent-scorecard claude <session-id> --repo <worktree> --change <openspec-change>
agent-scorecard codex <thread-id or rollout path>
agent-scorecard baseline --repo-name brief-assistant --before 2026-10-11 --rows
```

| Check | Expects |
|---|---|
| S1–S6 | brainstorming before code, writing-plans before the build, an execution skill, a failing test before each implementation burst, code review and verification, targeted checks during work and final gates on the completed integrated inputs (per AGENTS.md) |
| O1–O4 | a complete, valid OpenSpec change; `tasks.md` ticked as work progresses; nothing in `docs/superpowers/` |
| R1–R2 | repowise orientation before the first code edit; a risk check after the last |
| J1–J4 | ≥ 70% of code exploration through jCodeMunch (refused calls and the partial Reads an Edit needs do not count as native); ≤ 3 whole-file reads of code never edited; safety checks before a rename or delete; edits re-indexed |

The external scorecard may still report legacy workflow expectations; interpret
its results against AGENTS.md. This change does not modify machine-wide hooks
or scoring scripts.

repowise keeps its own ledger (`repowise hook stats`, `repowise saved`), and
jCodeMunch reports per-session savings (`get_session_stats`).

## Rules for the tools themselves

- **Never let a tool rewrite CLAUDE.md or AGENTS.md.** Both are maintained by
  hand. Never run `repowise generate-claude-md`; run `repowise init` only
  with the flags above and `jcodemunch-mcp init` only with `--minimal`.
- **Nothing leaves the machine.** repowise's semantic search embeds with local
  Ollama (`nomic-embed-text:v1.5`, set in `.repowise/.env` as
  `OLLAMA_EMBEDDING_MODEL`); with Ollama stopped, search falls back to
  keywords. repowise's `--prose`, `generate` and an LLM-backed `get_answer`
  would send code to a provider: ask first. Telemetry is off for both
  (`repowise telemetry disable`; jCodeMunch `share_savings: false`).
  Superpowers' optional visual companion loads a logo from its maker's site;
  `SUPERPOWERS_DISABLE_TELEMETRY=1` stops it.
- **jCodeMunch's license** is free for non-commercial use; commercial use
  needs a paid license from its author.

## Setup on another machine

The three helper scripts live outside this repo, in `~/.local/bin`
(`agent-index-guard`, `agent-index-refresh`, `agent-scorecard`); copy them
from a machine that has them, or keep them with your dotfiles.

```bash
brew install uv ollama
ollama pull nomic-embed-text:v1.5
uv tool install repowise
uv tool install jcodemunch-mcp
repowise telemetry disable
jcodemunch-mcp init --client none --minimal --no-share-savings --yes
```

**Claude Code:**

```bash
claude plugin install superpowers@claude-plugins-official --scope user
claude plugin marketplace add repowise-dev/repowise
claude plugin install repowise@repowise --scope user
claude mcp add-json -s user jcodemunch '{"type":"stdio","command":"'"$HOME"'/.local/bin/jcodemunch-mcp","args":[],"alwaysLoad":true}'
```

Then add to `~/.claude/settings.json` (absolute paths: Claude Code runs hooks
with a minimal `PATH`):

| Event | Matcher | Command |
|---|---|---|
| `PreToolUse` | `Read\|Grep\|Glob\|Bash` | `~/.local/bin/jcodemunch-mcp hook-pretooluse` |
| `PreToolUse` | `Bash\|Edit\|Write\|MultiEdit` | `~/.local/bin/agent-index-guard pre` |
| `PostToolUse` | `Edit\|Write` | `~/.local/bin/jcodemunch-mcp hook-posttooluse` |
| `PostToolUse` | `Edit\|Write\|MultiEdit\|mcp__.*repowise.*__.*` | `~/.local/bin/agent-index-guard post` |
| `SessionStart` | `compact\|resume\|fork` | `~/.local/bin/jcodemunch-mcp hook-sessionstart` |
| `SubagentStart`, `PreCompact`, `TaskCompleted` | (all) | `jcodemunch-mcp hook-subagent-start`, `hook-precompact`, `hook-taskcomplete` |

plus `"env": {"JCODEMUNCH_ENFORCE": "strict"}`. The repowise plugin brings its
own hooks; don't add repowise's hooks by hand as well, or they fire twice.
jCodeMunch's `WorktreeCreate` and `WorktreeRemove` hooks are left out: in
Claude Code a `WorktreeCreate` hook takes over worktree creation.

**Codex:** install Superpowers from the plugin browser
(`superpowers@openai-curated-remote`) and add both servers to
`~/.codex/config.toml`, pre-approved so unattended runs can call them:

```toml
[mcp_servers.jcodemunch]
command = "/Users/<you>/.local/bin/jcodemunch-mcp"
default_tools_approval_mode = "approve"

[mcp_servers.repowise]
command = "/Users/<you>/.local/bin/repowise"
args = ["mcp", "--transport", "stdio"]
startup_timeout_sec = 60
default_tools_approval_mode = "approve"
```

**In each repository:**

```bash
repowise init --yes --no-prose --no-claude-md --no-agents --no-codex --no-distill-hook --no-editor-setup
repowise hook install
for h in post-merge post-checkout post-rewrite post-commit; do
  [ -e ".git/hooks/$h" ] || printf '#!/bin/sh\n' > ".git/hooks/$h"
  printf '"$HOME/.local/bin/agent-index-refresh" %s "$@"\n' "$h" >> ".git/hooks/$h"
  chmod +x ".git/hooks/$h"
done
printf 'OLLAMA_EMBEDDING_MODEL=nomic-embed-text:v1.5\nOLLAMA_EMBEDDING_TIMEOUT=120\n' >> .repowise/.env
OLLAMA_EMBEDDING_MODEL=nomic-embed-text:v1.5 repowise reindex --embedder ollama
jcodemunch-mcp index "$PWD"
```

and add `.repowise/` to `.gitignore`. Both MCP servers resolve the repository
from the agent's working directory.

## Windows machine and worktree setup

Use the pinned PowerShell setup and index-only worktree commands in [the Windows validation record](validation/windows-arm64.md). Git Bash supplies compatible supporting shell scripts; do not assume every downloaded skill command is portable. Preserve the existing subagent model policy. The audit reports missing references and Apple-command examples without rewriting plugin bundles. repowise stays local/no-prose, jCodeMunch sharing stays disabled, and index hooks never install tools. MCP stdio entries use absolute executable paths and a 120-second startup budget. Reconnect servers after their first install.
