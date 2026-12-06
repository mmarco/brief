#!/usr/bin/env bash
#
# slacrawl-stub.sh — the fixture helper Brief spawns instead of the real
# `slacrawl` when BRIEF_SLACK_FIXTURE=1 (dev only). It accepts slacrawl's own
# argv and hands off to slacrawl-stub.mjs, which answers from the shared
# fixture in src/connectors/slack/fixture-core.mjs against a real slacrawl.db
# built from the captured pinned schema.
#
# node is preferred. A bundle launched through LaunchServices has a minimal
# PATH, so the fallback runs the repository's Electron binary as node.

set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if command -v node >/dev/null 2>&1; then
  exec node "$DIR/slacrawl-stub.mjs" "$@"
fi
ELECTRON="$DIR/../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
exec env ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$DIR/slacrawl-stub.mjs" "$@"
