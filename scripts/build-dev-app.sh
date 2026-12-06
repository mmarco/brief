#!/usr/bin/env bash
#
# build-dev-app.sh — produce a stable `Brief-Dev.app` so macOS can grant
# Brief real Contacts/FDA permissions in dev.
#
# Default output location:
#   $HOME/Library/Application Support/Brief-Dev/Brief-Dev.app
#
# Why outside the worktree? Worktrees come and go (Conductor, AI agents,
# parallel branches), but macOS TCC keys grants on bundle identity AND
# path stability. A shared, persistent path means you grant FDA ONCE and
# every worktree's `npm run dev` reuses it. See docs/BUILD.md for the
# full TCC model.
#
# Override via `BRIEF_DEV_APP_DIR=/some/path npm run dev` if you need
# multiple co-existing dev bundles. Avoid sync folders (Dropbox, iCloud,
# OneDrive) — sync clients corrupt code signatures and break FDA.
#
# Why this exists (the original Inc 6 reasons still apply):
#   - `npm run dev` launches `node_modules/electron/dist/Electron.app`,
#     which has bundle ID `com.github.Electron` and no usage descriptions.
#   - Without `NSContactsUsageDescription`, macOS silently denies
#     `requestAccessForEntityType:` instead of showing a prompt.
#   - Without a stable bundle ID + signature, TCC grants invalidate on
#     every rebuild (and grant to "Electron" would mean grant to every
#     Electron app on the user's Mac).
#
# What it does:
#   1. Clones Electron.app → $DEV_APP_DIR
#   2. Patches Info.plist (CFBundleIdentifier, name, usage descriptions)
#   3. Renames the executable so macOS Activity Monitor shows "Brief-Dev"
#   4. Embeds the helper binaries (imsg Inc 9, gog for Gmail), strips their
#      upstream Developer IDs, re-signs them ad-hoc
#   5. Ad-hoc signs everything (--force --deep --sign -)
#
# Idempotency:
#   If $DEV_APP_DIR's Info.plist already has the expected
#   CFBundleIdentifier AND every helper is embedded, skip everything.
#   The helper-embedding step is re-runnable on its own when a helper is
#   missing but the bundle is otherwise configured.

set -euo pipefail

# ─── Resolve target path ──────────────────────────────────────────
# Default: ~/Library/Application Support/Brief-Dev (outside Dropbox,
# persistent across worktree switches, owned by the user). Override
# with BRIEF_DEV_APP_DIR if you need a different location.
DEV_APP_BASE="${BRIEF_DEV_APP_DIR:-$HOME/Library/Application Support/Brief-Dev}"
DEV_APP_DIR="$DEV_APP_BASE/Brief-Dev.app"
EXPECTED_BUNDLE_ID="dev.briefapp.local"
EXPECTED_DISPLAY_NAME="Brief (Dev)"
EXPECTED_NAME="Brief-Dev"
EXPECTED_EXEC="Brief-Dev"

CONTACTS_USAGE='Brief reads your macOS Contacts to build your relationship layer. Data stays on your Mac.'
APPLE_EVENTS_USAGE='Brief uses Apple events for connector permissions.'
CALENDARS_USAGE='Brief reads your calendar events to surface upcoming meetings. Data stays on your Mac.'

INFO_PLIST="$DEV_APP_DIR/Contents/Info.plist"

# ─── Worktree-path guard (hard-fail) ──────────────────────────────
# A build inside a worktree breaks TCC inheritance: every worktree
# becomes a new (path, bundle-ID) pair and macOS re-prompts on each.
# Core architectural rule #6 in CLAUDE.md mandates the shared path.
# Claude Code keeps worktrees under <repo>/.claude/worktrees/, Codex under
# ~/.codex/worktrees/. APFS is case-insensitive, so `.Codex` names the same
# directory and must match too.
case "$DEV_APP_DIR" in
  */.claude/worktrees/*|*/.codex/worktrees/*|*/.Codex/worktrees/*|*/dist-dev/*)
    echo "[build-dev-app] ERROR: BRIEF_DEV_APP_DIR resolves to a worktree path:" >&2
    echo "[build-dev-app]   $DEV_APP_DIR" >&2
    echo "[build-dev-app] Building inside a worktree creates a fresh TCC identity per worktree" >&2
    echo "[build-dev-app] and forces re-granting every permission on every build. See" >&2
    echo "[build-dev-app] CLAUDE.md core architectural rule #6. Unset BRIEF_DEV_APP_DIR" >&2
    echo "[build-dev-app] to use the default (\$HOME/Library/Application Support/Brief-Dev)." >&2
    exit 1
    ;;
esac

# ─── Sync-folder warning ──────────────────────────────────────────
case "$DEV_APP_DIR" in
  *Dropbox*|*CloudStorage*|*iCloud*|*OneDrive*)
    echo "[build-dev-app] WARNING: $DEV_APP_DIR appears to be inside a sync folder." >&2
    echo "[build-dev-app]   Sync clients (Dropbox, iCloud, OneDrive) can corrupt code" >&2
    echo "[build-dev-app]   signatures and break FDA grants on every rebuild." >&2
    echo "[build-dev-app]   Recommended: unset BRIEF_DEV_APP_DIR to use the default" >&2
    echo "[build-dev-app]   ($HOME/Library/Application Support/Brief-Dev)." >&2
    echo "" >&2
    ;;
esac

# ─── Helper: embed + sign a downloaded helper into the bundle ─────
# Generalized from embed_imsg when the Gmail connector took a second
# helper (gogcli). Both helpers ship signed with an upstream Developer
# ID (imsg: com.steipete.imsg / Y5PE65HELJ, gog: com.steipete.gogcli.gog
# / FWJYW4S8P8) and BOTH must be stripped + re-signed ad-hoc so macOS
# TCC keys them on the parent bundle's identity (dev.briefapp.local)
# rather than on the upstream team. Without the strip, `codesign
# --force --deep` silently skips the already-trusted signature.
#
#   embed_helper <name> <primary-binary> [extra nested Mach-O …]
embed_helper() {
  local NAME="$1" PRIMARY="$2"
  shift 2
  local SRC_DIR="resources/$NAME"
  local DEST_DIR="$DEV_APP_DIR/Contents/Resources/$NAME"
  if [[ ! -f "$SRC_DIR/$PRIMARY" ]]; then
    echo "[build-dev-app] resources/$NAME/$PRIMARY missing — skipping $NAME embed."
    echo "[build-dev-app]   The dependent connector will be unavailable until you run:"
    echo "[build-dev-app]   npm run install:$NAME"
    return 1
  fi
  echo "[build-dev-app] Embedding $NAME helper …"
  mkdir -p "$DEST_DIR"
  # cp -R preserves sibling dylibs + .bundle resource directories.
  cp -R "$SRC_DIR"/. "$DEST_DIR"/
  chmod +x "$DEST_DIR/$PRIMARY"
  # Sign nested Mach-O files explicitly with the ad-hoc identity
  # (Apple's documented inside-out pattern: nested code first, outer
  # bundle last). `codesign --deep` is deprecated for this and in
  # practice skips files that already carry a valid signature.
  local f
  for f in "$@" "$PRIMARY"; do
    [[ -f "$DEST_DIR/$f" ]] || continue
    codesign --remove-signature "$DEST_DIR/$f" 2>/dev/null || true
    codesign --force --sign - --timestamp=none "$DEST_DIR/$f"
  done
  return 0
}

embed_imsg() {
  embed_helper imsg imsg imsg-bridge-helper.dylib
}

embed_gog() {
  embed_helper gog gog
}

# ─── Idempotent fast path ─────────────────────────────────────────
# Skip the full rebuild ONLY when the bundle is fully up-to-date: bundle
# ID matches, AND every required Info.plist usage description is present,
# AND every helper binary is embedded. Adding a new usage-description key
# (e.g. NSCalendarsUsageDescription in Inc 8) MUST trigger a full
# rebuild — otherwise the OS prompt silently denies. List every
# REQUIRED_PLIST_KEYS entry below; missing any forces a rebuild.
#
# A rebuild re-signs the bundle ad-hoc, and an ad-hoc signature's only
# identity is its cdhash. TCC binds each grant to that cdhash, so every
# rebuild orphans the Contacts, Calendar and Full Disk Access grants made
# against the previous build: EventKit reports notDetermined while TCC.db
# still shows the old row (docs/designs/calendar-data.md, Findings). After a
# rebuild, Connect each Apple connector again and re-add Full Disk Access.
#
# NSCalendarsFullAccessUsageDescription: macOS 14+ requires it for the
# full-access prompt Brief fires (node-mac-permissions askForCalendarAccess
# ('full')). NSCalendarsUsageDescription stays for macOS 13.
REQUIRED_PLIST_KEYS=(
  "NSContactsUsageDescription"
  "NSAppleEventsUsageDescription"
  "NSCalendarsUsageDescription"
  "NSCalendarsFullAccessUsageDescription"
)
if [[ -f "$INFO_PLIST" ]]; then
  CURRENT_ID=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$INFO_PLIST" 2>/dev/null || echo "")
  if [[ "$CURRENT_ID" == "$EXPECTED_BUNDLE_ID" ]]; then
    REBUILD_NEEDED=0
    # An Electron upgrade must force a rebuild too. Every other check here
    # passes on a bundle cloned from the PREVIOUS Electron.app, so the dev
    # app would keep launching the old runtime — and its old Node, which a
    # dependency declaring engines node >=22 (qmd) cannot load — with no
    # error anywhere. Electron.app records its version in CFBundleVersion,
    # and the patch step below never touches that key, so the clone keeps it.
    SOURCE_ELECTRON_VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "node_modules/electron/dist/Electron.app/Contents/Info.plist" 2>/dev/null || echo "")
    BUNDLE_ELECTRON_VERSION=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$INFO_PLIST" 2>/dev/null || echo "")
    if [[ -n "$SOURCE_ELECTRON_VERSION" && "$BUNDLE_ELECTRON_VERSION" != "$SOURCE_ELECTRON_VERSION" ]]; then
      echo "[build-dev-app] Bundle has Electron ${BUNDLE_ELECTRON_VERSION:-unknown}, node_modules has $SOURCE_ELECTRON_VERSION — forcing rebuild." >&2
      REBUILD_NEEDED=1
    fi
    for key in "${REQUIRED_PLIST_KEYS[@]}"; do
      [[ $REBUILD_NEEDED -eq 1 ]] && break
      if ! /usr/libexec/PlistBuddy -c "Print :$key" "$INFO_PLIST" >/dev/null 2>&1; then
        echo "[build-dev-app] Required Info.plist key missing: $key — forcing rebuild." >&2
        REBUILD_NEEDED=1
        break
      fi
    done
    if [[ $REBUILD_NEEDED -eq 1 ]]; then
      rm -rf "$DEV_APP_DIR"
    else
      HELPER_EMBED_NEEDED=0
      if [[ -f "resources/imsg/imsg" && ! -f "$DEV_APP_DIR/Contents/Resources/imsg/imsg" ]]; then
        HELPER_EMBED_NEEDED=1
      fi
      if [[ -f "resources/gog/gog" && ! -f "$DEV_APP_DIR/Contents/Resources/gog/gog" ]]; then
        HELPER_EMBED_NEEDED=1
      fi
      if [[ $HELPER_EMBED_NEEDED -eq 0 ]]; then
        echo "[build-dev-app] $DEV_APP_DIR already configured (CFBundleIdentifier=$CURRENT_ID); skipping."
        exit 0
      fi
      echo "[build-dev-app] bundle is configured but a helper is missing; embedding only …"
      embed_imsg || true
      embed_gog || true
      xattr -cr "$DEV_APP_DIR"
      codesign --force --deep --sign - "$DEV_APP_DIR" 2>&1 | grep -v "replacing existing signature" || true
      if ! codesign --verify --deep --strict "$DEV_APP_DIR" 2>&1; then
        echo "[build-dev-app] ERROR: signature verification failed after embed." >&2
        exit 1
      fi
      echo "[build-dev-app] helpers embedded into $DEV_APP_DIR."
      exit 0
    fi
  fi
fi

# ─── Build ─────────────────────────────────────────────────────────
SOURCE_APP="node_modules/electron/dist/Electron.app"
if [[ ! -d "$SOURCE_APP" ]]; then
  echo "[build-dev-app] ERROR: $SOURCE_APP not found. Run 'npm install' first." >&2
  exit 1
fi

echo "[build-dev-app] Cloning $SOURCE_APP → $DEV_APP_DIR …"
mkdir -p "$DEV_APP_BASE"
rm -rf "$DEV_APP_DIR"
cp -R "$SOURCE_APP" "$DEV_APP_DIR"

echo "[build-dev-app] Patching Info.plist …"
PLB() { /usr/libexec/PlistBuddy "$@" "$INFO_PLIST"; }
SET_OR_ADD() {
  local key="$1" type="$2" value="$3"
  if PLB -c "Print :$key" >/dev/null 2>&1; then
    PLB -c "Set :$key $value"
  else
    PLB -c "Add :$key $type $value"
  fi
}

SET_OR_ADD "CFBundleIdentifier"        "string" "$EXPECTED_BUNDLE_ID"
SET_OR_ADD "CFBundleName"              "string" "$EXPECTED_NAME"
SET_OR_ADD "CFBundleDisplayName"       "string" "$EXPECTED_DISPLAY_NAME"
SET_OR_ADD "CFBundleExecutable"        "string" "$EXPECTED_EXEC"
SET_OR_ADD "NSContactsUsageDescription"   "string" "$CONTACTS_USAGE"
SET_OR_ADD "NSAppleEventsUsageDescription" "string" "$APPLE_EVENTS_USAGE"
SET_OR_ADD "NSCalendarsUsageDescription"  "string" "$CALENDARS_USAGE"
SET_OR_ADD "NSCalendarsFullAccessUsageDescription" "string" "$CALENDARS_USAGE"

# ─── Rename the executable ─────────────────────────────────────────
# The original binary is Contents/MacOS/Electron. macOS will look for
# Contents/MacOS/$CFBundleExecutable, so move the file too.
EXEC_DIR="$DEV_APP_DIR/Contents/MacOS"
if [[ -f "$EXEC_DIR/Electron" && ! -f "$EXEC_DIR/$EXPECTED_EXEC" ]]; then
  mv "$EXEC_DIR/Electron" "$EXEC_DIR/$EXPECTED_EXEC"
fi

# ─── Embed the helper binaries (imsg Inc 9, gog Gmail) ─────────────
# scripts/install-helper.cjs already downloaded the pinned releases into
# resources/imsg/ and resources/gog/ on `npm install`. Copy them into
# the bundle and strip+re-sign so macOS TCC keys the embedded binaries
# on the parent bundle's identity (Brief-Dev.app), not on the upstream
# Developer IDs.
embed_imsg || true
embed_gog || true

# ─── Strip Dropbox/Finder xattrs before signing ───────────────────
# node_modules/electron/dist/Electron.app lives inside a CloudStorage
# path. Dropbox stamps every file with com.dropbox.attrs +
# com.dropbox.internal; Finder leaves com.apple.FinderInfo. `cp -R`
# carries them across. Those xattrs invalidate the sealed-resources
# rules, so `codesign --verify --deep --strict` rejects the bundle as
# "resource fork, Finder information, or similar detritus not allowed."
# macOS Sequoia's TCC validates code signatures strictly when
# CNContactStore.requestAccessForEntityType: fires — broken sig →
# request returns Denied silently with no prompt. FDA escapes this
# because System Settings entries are signature-agnostic, but Contacts
# (and any other request-via-API TCC service) fails.
xattr -cr "$DEV_APP_DIR"

# ─── Ad-hoc sign ──────────────────────────────────────────────────
# `--force` overwrites any prior signature. `--deep` re-signs nested
# helpers (Electron Helper, Electron Helper (GPU), etc) AND the
# embedded imsg binary, which must share the parent's signature for
# TCC inheritance to work (Inc 9 D0). `--sign -` is ad-hoc (no
# Developer ID), which is enough for local TCC grants.
echo "[build-dev-app] Ad-hoc signing …"
codesign --force --deep --sign - "$DEV_APP_DIR" 2>&1 | grep -v "replacing existing signature" || true

# ─── Verify signature is strict-clean ─────────────────────────────
# Future Dropbox sync events can re-stamp xattrs after this script
# runs, but at build time the signature must be clean — otherwise the
# Contacts (and Calendars, Reminders, Photos…) TCC prompt won't fire.
if ! codesign --verify --deep --strict "$DEV_APP_DIR" 2>&1; then
  echo "[build-dev-app] ERROR: signature verification failed; macOS TCC prompts will silently deny." >&2
  exit 1
fi

# ─── Verify ────────────────────────────────────────────────────────
RESOLVED=$(cd "$DEV_APP_DIR" && pwd)
echo "[build-dev-app] OK — Brief-Dev.app ready at $RESOLVED"
echo "[build-dev-app] Bundle ID: $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST")"
echo "[build-dev-app] First launch will trigger macOS Contacts prompt; FDA must be granted manually."
echo ""
echo "[build-dev-app] To grant FDA to this bundle:"
echo "[build-dev-app]   1. Open System Settings → Privacy & Security → Full Disk Access"
echo "[build-dev-app]   2. Click + and select: $RESOLVED"
echo "[build-dev-app]   3. Toggle it ON"
echo "[build-dev-app] FDA persists across rebuilds because this is a stable path with a stable bundle ID."
