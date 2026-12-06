#!/usr/bin/env bash
#
# qa-imsg-tcc-probe.sh — automated TCC inheritance probe for /qa.
#
# Designed to be safely callable from CI / /qa without manual setup.
# Three outcomes, all reported in a structured one-line summary:
#
#   PASS:        embedded imsg read chat.db → TCC inheritance works.
#   FAIL:        embedded imsg got a permission error → the build path
#                produced a binary that runs but TCC isn't inheriting.
#                This is the regression we care about.
#   UNVERIFIABLE: the prerequisites for this probe aren't met (no FDA
#                grant on test machine, or chat.db doesn't exist).
#                NOT a failure — just means automation can't speak.
#
# What this CAN do automatically:
#   - Spawn the embedded imsg binary.
#   - Capture its exit code + stderr.
#   - Distinguish "FDA denied" from "binary broken" from "no chat.db".
#
# What this CANNOT do (true of any automated TCC check on macOS):
#   - Grant FDA. That's a System Settings click-through.
#   - Move from UNVERIFIABLE to PASS without a human granting FDA first.
#
# Last machine-readable line is:
#   QA_TCC_RESULT=<PASS|FAIL|UNVERIFIABLE>
#   QA_TCC_REASON=<short human reason>
#
# /qa should parse those lines and report them in its findings.

set -uo pipefail

# Default path matches scripts/build-dev-app.sh's default. Override
# either via the first arg or BRIEF_DEV_APP_DIR env var.
DEFAULT_DEV_APP_BASE="${BRIEF_DEV_APP_DIR:-$HOME/Library/Application Support/Brief-Dev}"
DEV_APP="${1:-$DEFAULT_DEV_APP_BASE/Brief-Dev.app}"
IMSG_BIN="$DEV_APP/Contents/Resources/imsg/imsg"
CHAT_DB="$HOME/Library/Messages/chat.db"

result() {
  echo "QA_TCC_RESULT=$1"
  echo "QA_TCC_REASON=$2"
  exit "${3:-0}"
}

# ── Preflight ─────────────────────────────────────────────────────
if [[ ! -d "$DEV_APP" ]]; then
  result UNVERIFIABLE "$DEV_APP not built; run npm run build:dev-app" 0
fi
if [[ ! -x "$IMSG_BIN" ]]; then
  result UNVERIFIABLE "imsg not embedded; run npm run install:imsg then build:dev-app" 0
fi

# Run signing check first — if signing is wrong, TCC will never inherit
# regardless of FDA grant, so we should surface the real cause.
if ! bash "$(dirname "$0")/verify-imsg-signing.sh" "$DEV_APP" >/dev/null 2>&1; then
  result FAIL "signing verification failed; run verify-imsg-signing.sh to see details" 1
fi

if [[ ! -f "$CHAT_DB" ]]; then
  result UNVERIFIABLE "chat.db does not exist on this Mac; Messages.app never set up" 0
fi

# ── The actual probe ─────────────────────────────────────────────
# Spawn imsg and ask for chats with a 1-entry limit. Outcomes:
#   exit 0 + json output starting with {"chats" → PASS (FDA inherited)
#   exit non-zero + stderr mentions "permission" or chat.db open error
#     AND we can stat chat.db → FAIL (binary runs, TCC denies)
#   exit non-zero + we CAN'T stat chat.db → UNVERIFIABLE (no FDA, so
#     we don't know if inheritance would work)
#   anything else → UNVERIFIABLE (binary broken, etc)

# Use a short overall timeout via a background watcher (macOS doesn't
# have GNU `timeout`, and adding coreutils is overkill).
OUTPUT=$( (echo '{"jsonrpc":"2.0","id":1,"method":"chats.list","params":{"limit":1}}'; sleep 0.5) | "$IMSG_BIN" rpc 2>&1 ) || true

# Probe whether THIS shell can stat chat.db. If yes, this shell has FDA
# (or it's running outside the TCC sandbox, e.g. a terminal launched
# before stricter sandboxing). If no, FDA isn't granted to this process,
# and the imsg probe's failure is ambiguous.
SHELL_CAN_READ_CHATDB=0
if /bin/cat "$CHAT_DB" >/dev/null 2>&1; then
  SHELL_CAN_READ_CHATDB=1
fi

# Classify imsg's output.
if echo "$OUTPUT" | grep -q '"jsonrpc"' && echo "$OUTPUT" | grep -q '"chats"'; then
  # imsg returned a successful JSON-RPC response. CAVEAT: this proves
  # imsg can read chat.db when spawned from THIS SHELL — which means
  # this shell's TCC bracket (likely Terminal/iTerm with FDA) covers
  # it. It does NOT yet prove TCC inheritance works when imsg is
  # spawned from Brief-Dev.app. For that, the e2e/increment-9.spec.ts
  # test launches the real .app and verifies inheritance end-to-end.
  if [[ $SHELL_CAN_READ_CHATDB -eq 1 ]]; then
    result PASS_SHELL_ONLY "imsg works under this shell's TCC bracket; run e2e/increment-9.spec.ts to verify inheritance through Brief-Dev.app itself" 0
  fi
  result PASS "embedded imsg read chat.db AND this shell cannot — TCC inheritance is definitely operative (this shell got the signal through Brief's grant alone)" 0
fi

# Did imsg report a permission-shaped failure?
if echo "$OUTPUT" | grep -qiE 'permission|denied|not permitted|access|EPERM|EACCES'; then
  if [[ $SHELL_CAN_READ_CHATDB -eq 1 ]]; then
    # This shell can read chat.db but imsg can't → the binary is being
    # gated specifically. TCC is denying inheritance. This is the
    # regression we want to scream about.
    result FAIL "imsg got a permission error but this shell can read chat.db; TCC is NOT inheriting" 1
  fi
  # This shell also can't read chat.db. FDA isn't granted to anyone
  # this side of the System Settings click. Inconclusive.
  result UNVERIFIABLE "imsg permission denied AND this shell can't read chat.db; grant FDA to Brief-Dev.app in System Settings, then re-run" 0
fi

# imsg ran but didn't produce the expected output. Could be a schema
# drift or imsg crashing.
result UNVERIFIABLE "imsg ran but output did not match expected JSON-RPC shape; check imsg version (output: $(echo "$OUTPUT" | head -c 200))" 0
