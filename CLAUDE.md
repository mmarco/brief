# CLAUDE.md — Claude Code adapter

Read [AGENTS.md](AGENTS.md) before working. It is the shared project contract for architecture, conventions, tools, reference libraries, model limits and verification. Keep shared rules there.

Claude Code specifics:

- Load deferred MCP tools through `ToolSearch` before calling them. Exact repowise tool names, setup and `alwaysLoad` details: [Agent tooling](docs/agent-tooling.md).
- Respect the configured index/risk hooks; partial reads needed for edits are allowed. Hook details and recovery live in the tooling guide. The shared rules still apply without hooks.
- For permitted Opus subagents, explicitly set `model: "opus"`, `effort: "high"`; honor AGENTS.md's model/concurrency limits.

On macOS, preserve the shared `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app` identity; follow AGENTS.md before launching or rebuilding.
