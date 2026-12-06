#!/usr/bin/env bash
#
# verify-imsg-signing.sh — automated post-build check that the embedded
# imsg binary has the right signing properties for TCC inheritance.
#
# Catches regressions in scripts/build-dev-app.sh's strip+re-sign step.
# Runs in dev mode against dist-dev/Brief-Dev.app. Production verification
# happens through electron-builder's notarization, which is its own check.
#
# What this verifies (all automatable; none require FDA):
#   1. imsg binary exists at the expected embedded path
#   2. imsg binary's signature is ad-hoc (Team ID NOT Y5PE65HELJ)
#   3. Parent bundle's signature is also ad-hoc
#   4. Both have the same signing identity properties
#
# What this does NOT verify:
#   - That macOS actually treats the embedded binary as part of the
#     parent for TCC purposes. That requires a granted FDA to test
#     and CANNOT be automated without manual System Settings interaction.
#     See docs/BUILD.md (FDA recovery) for the manual probe.
#
# Exit codes:
#   0 — all checks pass
#   1 — bundle structure broken (imsg missing, parent missing)
#   2 — signing identity wrong (upstream signature still present)
#   3 — sibling signature mismatch (parent and child differ)

set -uo pipefail

# Default path matches scripts/build-dev-app.sh's default. Override
# either via the first arg or BRIEF_DEV_APP_DIR env var.
DEFAULT_DEV_APP_BASE="${BRIEF_DEV_APP_DIR:-$HOME/Library/Application Support/Brief-Dev}"
DEV_APP="${1:-$DEFAULT_DEV_APP_BASE/Brief-Dev.app}"
EXPECTED_IMSG_TEAM_ID="not set"  # ad-hoc has no team ID

fail() {
  echo "[verify-imsg-signing] FAIL: $1" >&2
  exit "${2:-1}"
}

ok() {
  echo "[verify-imsg-signing] OK: $1"
}

# ── Step 1: structural ─────────────────────────────────────────────
if [[ ! -d "$DEV_APP" ]]; then
  echo "[verify-imsg-signing] SKIP: $DEV_APP not found (run npm run build:dev-app first)"
  exit 0
fi

IMSG_BIN="$DEV_APP/Contents/Resources/imsg/imsg"
if [[ ! -x "$IMSG_BIN" ]]; then
  # Not necessarily a failure — imsg may not be installed yet
  # (BRIEF_SKIP_IMSG_INSTALL=1 in CI). Skip with a clear message.
  echo "[verify-imsg-signing] SKIP: $IMSG_BIN missing (imsg not installed in dev bundle)"
  exit 0
fi
ok "imsg embedded at $IMSG_BIN"

# ── Step 2: imsg binary signature ──────────────────────────────────
IMSG_TEAM=$(codesign -dvvv "$IMSG_BIN" 2>&1 | grep '^TeamIdentifier=' | sed 's/^TeamIdentifier=//' || true)
IMSG_SIG=$(codesign -dvvv "$IMSG_BIN" 2>&1 | grep '^Signature=' | sed 's/^Signature=//' || true)

if [[ "$IMSG_TEAM" == "Y5PE65HELJ" ]]; then
  fail "imsg binary still has upstream Developer ID signature (TeamIdentifier=$IMSG_TEAM). The strip step in scripts/build-dev-app.sh regressed; TCC will key imsg on com.steipete.imsg instead of dev.briefapp.local." 2
fi

if [[ "$IMSG_SIG" != "adhoc" ]]; then
  fail "imsg binary signature is '$IMSG_SIG', expected 'adhoc' in dev. The re-sign step in scripts/build-dev-app.sh did not run." 2
fi
ok "imsg signature is ad-hoc (TeamIdentifier=$IMSG_TEAM)"

# ── Step 3: parent bundle signature ────────────────────────────────
PARENT_TEAM=$(codesign -dvvv "$DEV_APP" 2>&1 | grep '^TeamIdentifier=' | sed 's/^TeamIdentifier=//' || true)
PARENT_SIG=$(codesign -dvvv "$DEV_APP" 2>&1 | grep '^Signature=' | sed 's/^Signature=//' || true)

if [[ "$PARENT_SIG" != "adhoc" ]]; then
  fail "parent bundle signature is '$PARENT_SIG', expected 'adhoc' in dev." 2
fi
ok "parent signature is ad-hoc (TeamIdentifier=$PARENT_TEAM)"

# ── Step 4: matching signing identity ──────────────────────────────
if [[ "$IMSG_TEAM" != "$PARENT_TEAM" ]]; then
  fail "imsg TeamIdentifier ($IMSG_TEAM) does not match parent ($PARENT_TEAM). TCC inheritance requires same signing identity." 3
fi
ok "imsg and parent share the same signing identity"

# ── Step 5: bridge dylib ──────────────────────────────────────────
BRIDGE_DYLIB="$DEV_APP/Contents/Resources/imsg/imsg-bridge-helper.dylib"
if [[ -f "$BRIDGE_DYLIB" ]]; then
  BRIDGE_TEAM=$(codesign -dvvv "$BRIDGE_DYLIB" 2>&1 | grep '^TeamIdentifier=' | sed 's/^TeamIdentifier=//' || true)
  if [[ "$BRIDGE_TEAM" == "Y5PE65HELJ" ]]; then
    fail "imsg-bridge-helper.dylib still has upstream Developer ID signature. The bridge dylib also needs to be stripped + re-signed." 2
  fi
  ok "imsg-bridge-helper.dylib signature is consistent (TeamIdentifier=$BRIDGE_TEAM)"
fi

echo "[verify-imsg-signing] PASS — embedded imsg has matching ad-hoc signature ($PARENT_TEAM)"
echo "[verify-imsg-signing] Note: TCC inheritance itself requires manual FDA grant to verify. See docs/BUILD.md."
exit 0
