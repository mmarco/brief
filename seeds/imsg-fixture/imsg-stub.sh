#!/usr/bin/env bash
#
# imsg-stub.sh — the JSON-RPC fixture helper Brief spawns instead of the real
# `imsg` when BRIEF_IMESSAGE_FIXTURE=1. It accepts imsg's own argv (`rpc`,
# optionally `--db <path>`) and hands off to imsg-stub.mjs, which answers from
# the shared corpus in src/connectors/imessage/fixture-core.mjs.
#
# node is preferred. A bundle launched through LaunchServices has a minimal
# PATH, so the fallback runs the repository's Electron binary as node.

set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${1:-rpc}" != "rpc" ]]; then
  echo "imsg-stub: only rpc mode is supported"
  exit 0
fi

if command -v node >/dev/null 2>&1; then
  exec node "$DIR/imsg-stub.mjs" "$@"
fi
ELECTRON="$DIR/../../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
exec env ELECTRON_RUN_AS_NODE=1 "$ELECTRON" "$DIR/imsg-stub.mjs" "$@"
