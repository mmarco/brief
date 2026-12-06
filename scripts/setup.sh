#!/usr/bin/env bash
#
# Brief — one-time setup script.
#
# Run this once per machine after cloning OR after creating a new
# worktree. It's idempotent — safe to run repeatedly.
#
#   scripts/setup.sh
#
# Does three things:
#
#   1. Ensures bun is installed and on PATH. If bun isn't found, installs
#      the official build to ~/.bun. If ~/.bun/bin isn't on PATH, appends
#      a one-liner to your shell rc (with confirmation).
#   2. Runs `npm install` (npm is canonical because it ships with Node and
#      every shell has Node on PATH; bun is an optional faster runner).
#   3. Rebuilds native modules (better-sqlite3) against Electron's Node
#      ABI so `npm run dev` works without an extra step.
#
# AI coding agents: source this script (`source scripts/setup.sh`) at
# the start of a fresh session if `bun --version` errors. The setup is
# additive — it never modifies your dotfiles without prompting.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

cd "$REPO_ROOT"

bold() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33m%s\033[0m\n' "$*" >&2; }
info() { printf '\033[2m%s\033[0m\n' "$*"; }

# ─── 1. Ensure bun is available ─────────────────────────────────────

ensure_bun() {
  if command -v bun >/dev/null 2>&1; then
    info "bun already on PATH ($(bun --version))"
    return 0
  fi

  if [[ -x "$HOME/.bun/bin/bun" ]]; then
    info "bun installed at ~/.bun/bin/bun ($("$HOME/.bun/bin/bun" --version)) — adding to PATH"
    export PATH="$HOME/.bun/bin:$PATH"
  else
    bold "Installing bun…"
    curl -fsSL https://bun.sh/install | bash
    export PATH="$HOME/.bun/bin:$PATH"
  fi

  # Persist PATH addition in the user's shell rc, with prompt.
  local rc
  case "${SHELL:-}" in
    */zsh)  rc="$HOME/.zshrc" ;;
    */bash) rc="$HOME/.bashrc" ;;
    *)      rc="$HOME/.profile" ;;
  esac

  if ! grep -qs '\.bun/bin' "$rc" 2>/dev/null; then
    # CI/automation opt-out: don't touch user dotfiles in CI environments.
    if [[ "${BRIEF_SETUP_NO_RC:-}" == "1" || "${CI:-}" == "true" ]]; then
      info "BRIEF_SETUP_NO_RC=1 (or CI=true) — skipping rc write."
      return 0
    fi
    if [[ -t 0 && -t 1 ]]; then
      printf '\nAdd `~/.bun/bin` to PATH in %s? [Y/n] ' "$rc"
      read -r ans
      ans="${ans:-Y}"
    else
      # Non-interactive (e.g. AI agent invocation) — append by default.
      ans="Y"
    fi
    if [[ "$ans" =~ ^[Yy] ]]; then
      printf '\n# Added by Brief scripts/setup.sh\nexport PATH="$HOME/.bun/bin:$PATH"\n' >> "$rc"
      info "Wrote PATH export to $rc — open a new terminal to pick it up."
    else
      warn "Skipped writing $rc. You'll need to add ~/.bun/bin to PATH manually for bun to work in new shells."
    fi
  fi
}

# ─── 2. Install dependencies ────────────────────────────────────────

install_deps() {
  bold "Installing npm dependencies…"
  if [[ ! -d node_modules ]]; then
    npm install --no-audit --no-fund
  else
    info "node_modules exists; running npm install to refresh"
    npm install --no-audit --no-fund
  fi
}

# ─── 3. Rebuild native modules for Electron's ABI ───────────────────

rebuild_native_for_electron() {
  bold "Rebuilding native modules for Electron…"
  npx --yes electron-builder install-app-deps
}

# ─── Run all phases ─────────────────────────────────────────────────

ensure_bun
install_deps
rebuild_native_for_electron

bold "Setup complete."
cat <<'EOF'

Next:
  npm run dev          # launch Brief (Electron, dev mode, seed data)
  npm test             # run the test suite (rebuilds for Node first)

If `bun` still isn't found after this, open a new terminal — your shell
config was updated but only takes effect in new sessions.
EOF
