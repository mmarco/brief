#!/usr/bin/env bash
# Probe the Apple Mail Envelope Index SQLite schema.
# Inc 11 / Step 0. Copies the live index to /tmp (readonly probe — never
# writes to ~/Library/Mail) and dumps schema + key table info so we can
# confirm the columns this connector relies on actually exist on the
# current macOS major version.
set -euo pipefail

INDEX=$(ls -t "$HOME/Library/Mail/V"*/MailData/"Envelope Index" 2>/dev/null | head -1 || true)
if [ -z "$INDEX" ]; then
  echo "No Envelope Index found under ~/Library/Mail/V*/MailData/."
  echo "Open Mail.app at least once on this machine, then re-run."
  exit 1
fi

TMP=/tmp/envelope-index-readonly.sqlite
cp "$INDEX" "$TMP"
echo "Probed: $INDEX"
echo "Copied to: $TMP"
echo
echo "=== Tables ==="
sqlite3 "$TMP" 'SELECT name FROM sqlite_master WHERE type="table" ORDER BY name;'
echo
echo "=== messages columns ==="
sqlite3 "$TMP" 'PRAGMA table_info(messages);'
echo
echo "=== subjects columns (if separate table) ==="
sqlite3 "$TMP" 'PRAGMA table_info(subjects);' || true
echo
echo "=== addresses columns ==="
sqlite3 "$TMP" 'PRAGMA table_info(addresses);' || true
echo
echo "=== Sample row ==="
sqlite3 -header "$TMP" 'SELECT * FROM messages ORDER BY date_received DESC LIMIT 1;' 2>/dev/null || \
  sqlite3 -header "$TMP" 'SELECT * FROM messages LIMIT 1;' 2>/dev/null || true
