#!/usr/bin/env bash
#
# wacli-stub.sh — the fixture helper Brief spawns instead of the real `wacli`
# when BRIEF_WHATSAPP_FIXTURE=1 (dev only). It accepts wacli's own argv and
# hands off to wacli-stub.mjs, which answers from the shared fixture in
# src/connectors/whatsapp/fixture-core.mjs against a real wacli.db built from
# the captured pinned schema.
#
# node is preferred. A bundle launched through LaunchServices has a minimal
# PATH, so the fallback runs the repository's Electron binary as node.

set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if command -v node >/dev/null 2>&1; then
  exec node "$DIR/wacli-stub.mjs" "$@"
fi
ELECTRON="$DIR/../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
exec env ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$DIR/wacli-stub.mjs" "$@"
