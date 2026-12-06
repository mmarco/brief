#!/usr/bin/env bash
#
# gog-stub.sh — fixture binary standing in for the real `gog` (gogcli).
#
# Brief's Gmail connector spawns this instead of the pinned gog binary when
# BRIEF_GMAIL_FIXTURE=1 is set (see resolveGogBinaryPath() in
# src/main/sources/google/group.ts). It mimics the commands GogGmailClient and
# GogGmailWriter actually invoke and nothing else — the same posture as
# seeds/imsg-fixture/imsg-stub.sh.
#
#   gmail messages search <q> --full --body-format html --max N [--page T]
#   gmail raw <messageId> --format full
#   api call gmail v1 users.getProfile   --params '{"userId":"me"}'
#   api call gmail v1 users.history.list --params '{…,"startHistoryId":"N"}'
#   gmail drafts create|update|reply|forward|get|list|send|delete
#                                         (add-gmail-compose; see "Drafts" below)
#   gmail messages modify <id> --add|--remove <labels>
#                                         (message stars; see "Labels" below)
#
# Contract this stub ENFORCES, not just imitates:
#   • the access token arrives in $GOG_ACCESS_TOKEN. If it is missing the stub
#     answers 401 exactly as Google would, so the client's refresh-once path
#     is exercised end to end.
#   • the token must NEVER be in argv. If it is, the stub fails loudly — this
#     is the out-of-process half of the argv-leak test, because on macOS any
#     same-user process can read argv (`ps -ww -o args`) but not another
#     process's environment (`ps -E` is root-only).
#
# Output discipline mirrors the real CLI: the JSON document goes to stdout on
# ONE line, human/diagnostic text goes to stderr, and a failure exits non-zero
# with a Google-shaped error envelope on stdout.
#
# Knobs live in $GOG_HOME/knobs.sh, sourced below — NOT in the parent's
# environment. GogGmailClient deliberately hands the child a minimal env
# (PATH/HOME/TMPDIR/LANG + GOG_HOME + the token) and nothing else, so a test
# that reached the stub through `process.env` would be quietly asserting
# against a firewall that is supposed to block it. GOG_HOME is the one
# channel that legitimately crosses.
#
#   GOG_STUB_RATE_LIMIT_ONCE   comma-separated ids (or 'search') that 429 once,
#                              then succeed. Marker files live in $GOG_HOME.
#   GOG_STUB_FAIL              exit with this code and a plain stderr line
#                              (the "gog exits non-zero with stderr" path)
#   GOG_STUB_GARBAGE=1         print non-JSON on stdout and exit 0
#                              (the "malformed JSON" path)
#   GOG_STUB_ALLOW_WRITES=1    allow the `gmail drafts …` commands. Brief writes
#                              it to knobs.sh only under BRIEF_GMAIL_FIXTURE
#                              (gogHomeDir); without it every drafts command
#                              fails loudly with exit 64.
#   GOG_STUB_QUOTA_CONTENTION=1  Gmail's per-user quota (add-gmail-compose D10):
#                              a draft write (create, update, reply, forward,
#                              send, delete) answers 429 while a read for the
#                              same mailbox ran in the last second. Each read
#                              notes its time in stub-state/last-read-<box>.
#   GOG_STUB_STARS             the outcome of `gmail messages modify` (message
#                              stars, complete-uat-ws03-chat-threads-stars D11):
#                              fail (exit 1), offline (exit 8, gog's retryable),
#                              gone (exit 5, not_found) or hang (waits until it
#                              is killed, so a quit lands mid-write). The
#                              in-process fake's knob is `starOutcome`
#                              (BRIEF_GMAIL_FIXTURE_STARS in the app).
#
# Labels (message stars): `gmail messages modify` needs GOG_STUB_ALLOW_WRITES=1
# too, and changes a static message's labels at the mailbox's next history id:
# stub-state/labels-<box>-<id> holds "historyId kind labels". `gmail raw`,
# search and `users.history.list` (as labelsAdded / labelsRemoved) read it, so
# the next check sees the change, as the in-process fake's model does.
#
# Drafts (add-gmail-compose) keep the in-process fixture's draft model — the
# rules are in the header of src/connectors/gmail/test-fixtures.ts, and
# gog-fixture-integration.test.ts runs one sequence through both fakes. State
# lives under GOG_HOME: drafts/<draftId>.json and sent/<messageId>.json (one
# line each, free text base64-encoded so bash can read it back without jq),
# and the id counters and each mailbox's last history id under stub-state/.
# `gmail raw` and `users.history.list` include the current draft revisions and
# the sent messages; search and messages.list do not. A revision that leaves
# the mailbox (replaced, sent or deleted) is logged in stub-state/deleted-<box>
# at a history id of its own, and `users.history.list` reports it as
# `messagesDeleted`, as Gmail does (R69).

set -uo pipefail

if [[ -n "${GOG_HOME:-}" && -f "$GOG_HOME/knobs.sh" ]]; then
  # shellcheck disable=SC1091
  source "$GOG_HOME/knobs.sh"
fi

emit() { printf '%s\n' "$1"; }
die_json() { # code, status, message, reason
  emit "{\"error\":{\"code\":$1,\"status\":\"$2\",\"message\":\"$3\",\"errors\":[{\"message\":\"$3\",\"domain\":\"global\",\"reason\":\"$4\"}]}}"
  echo "gog: request failed: $3" >&2
  exit 1
}

# ── Hard failure knobs ────────────────────────────────────────────────
if [[ -n "${GOG_STUB_FAIL:-}" ]]; then
  echo "gog: fatal: stub failure injected" >&2
  exit "$GOG_STUB_FAIL"
fi
if [[ "${GOG_STUB_GARBAGE:-}" == "1" ]]; then
  emit "not json at all"
  exit 0
fi

# ── Drafts gate: no write command runs unless the fixture allowed it ──
DRAFTS=0
if [[ "${1:-}" == gmail && "${2:-}" == drafts ]]; then
  if [[ "${GOG_STUB_ALLOW_WRITES:-}" != 1 ]]; then
    echo "gog-stub: FATAL: gmail drafts needs GOG_STUB_ALLOW_WRITES=1 in \$GOG_HOME/knobs.sh (written only under BRIEF_GMAIL_FIXTURE)" >&2
    exit 64
  fi
  DRAFTS=1
  DRAFT_ARGS=("$@")
fi
# ── Labels gate: a message star write is a write too ──────────────────
MODIFY=0
if [[ "${1:-}" == gmail && "${2:-}" == messages && "${3:-}" == modify ]]; then
  if [[ "${GOG_STUB_ALLOW_WRITES:-}" != 1 ]]; then
    echo "gog-stub: FATAL: gmail messages modify needs GOG_STUB_ALLOW_WRITES=1 in \$GOG_HOME/knobs.sh (written only under BRIEF_GMAIL_FIXTURE)" >&2
    exit 64
  fi
  MODIFY=1
  MODIFY_ARGS=("$@")
fi

# ── Token rules ───────────────────────────────────────────────────────
TOKEN="${GOG_ACCESS_TOKEN:-}"
if [[ -n "$TOKEN" ]]; then
  for arg in "$@"; do
    if [[ "$arg" == *"$TOKEN"* || "$arg" == --access-token* ]]; then
      echo "gog-stub: FATAL: access token found in argv — it must travel in GOG_ACCESS_TOKEN only" >&2
      exit 64
    fi
  done
fi
if [[ -z "$TOKEN" ]]; then
  die_json 401 "UNAUTHENTICATED" "Request had invalid authentication credentials." "authError"
fi
# The second fixture mailbox (add-multiple-google-accounts): a token starting
# `fixture-work-` answers from fixture-work@example.com's one message, the same
# one the in-process fixture (`defaultFixtureWorkMessages`) holds.
WORK=0
[[ "$TOKEN" == fixture-work-* ]] && WORK=1

# ── Parse argv: positionals vs --flag value ───────────────────────────
# (A drafts command keeps its `--flag=value` argv for drafts_command below.)
POS=()
declare -a FLAG_NAMES=() FLAG_VALUES=()
[[ "$DRAFTS" == 1 || "$MODIFY" == 1 ]] && set --
while [[ $# -gt 0 ]]; do
  case "$1" in
    --enable-commands-exact=*) shift ;;
    --*=*) echo "unsupported flag" >&2; exit 2 ;; #                       # --enable-commands-exact=… : ignored
    --json|--no-input|--readonly|--gmail-no-send|--full) shift ;;
    --cursor) echo "unknown flag --cursor" >&2; exit 2 ;;
    --params|--format|--out|--body-format|--max|--page)
      FLAG_NAMES+=("${1#--}")
      FLAG_VALUES+=("${2:-}")
      shift 2 || shift
      ;;
    --*) echo "unsupported flag" >&2; exit 2 ;;
    *) POS+=("$1"); shift ;;
  esac
done

flag() { # name -> value on stdout ('' when absent)
  local i
  for i in "${!FLAG_NAMES[@]}"; do
    if [[ "${FLAG_NAMES[$i]}" == "$1" ]]; then printf '%s' "${FLAG_VALUES[$i]}"; return; fi
  done
  printf ''
}

# ── Rate-limit-once bookkeeping (persisted under GOG_HOME) ────────────
STATE_DIR="${GOG_HOME:-${TMPDIR:-/tmp}}/stub-state"
mkdir -p "$STATE_DIR" 2>/dev/null || true
printf . >> "$STATE_DIR/invocations"
rate_limit_once() { # key -> 0 when this call should 429
  local key="$1" marker="$STATE_DIR/rl-$1"
  [[ -z "${GOG_STUB_RATE_LIMIT_ONCE:-}" ]] && return 1
  case ",${GOG_STUB_RATE_LIMIT_ONCE}," in *",$key,"*) ;; *) return 1 ;; esac
  [[ -f "$marker" ]] && return 1
  : > "$marker"
  return 0
}

HISTORY_BASE=7442000

# Two messages with REAL bodies, mirroring the first two counterparts of the
# in-process fixture (`defaultFixtureMessages`) so an assertion written against
# one fixture holds against the other. Single-line JSON: the client parses the
# whole stdout as one document.
#
#   fx000001  Anna Lopez <anna@example.com>   "Q3 launch sync"   multipart, html wins
#   fx000002  Bob Chen <bob@icloud.com>       "Lunch?"           text/plain, 2 lines
#
# Timestamps are anchored to the wall clock at invocation, NOT baked in. A
# hard-coded internalDate ages out of every recency window (Brief's 30-day
# window, the backfill window) and the suite starts failing on a date nobody
# changed anything on — the exact failure CLAUDE.md records under "Test clocks
# must be injected".
NOW_S=$(date -u +%s)
D1_S=$((NOW_S - 60))
D2_S=$((NOW_S - 120))
rfc2822() { # epoch-seconds -> "Wed, 10 Sep 2026 12:00:00 GMT" (BSD date, then GNU)
  date -u -r "$1" "+%a, %d %b %Y %H:%M:%S GMT" 2>/dev/null \
    || date -u -d "@$1" "+%a, %d %b %Y %H:%M:%S GMT"
}

# base64url, no padding — exactly what the Gmail API returns in body.data.
#   B64_HTML1 '<div dir="ltr"><p>Can we move the Q3 launch sync to Thursday?</p>…'
#   B64_TEXT1 the plain-text alternative of the same message
#   B64_TEXT2 "Ramen on Friday?\nThere is a new place near the office.\n"
B64_HTML1='PGRpdiBkaXI9Imx0ciI-PHA-Q2FuIHdlIG1vdmUgdGhlIFEzIGxhdW5jaCBzeW5jIHRvIFRodXJzZGF5PzwvcD48cD5Ud28gcmVhc29uczo8L3A-PHVsPjxsaT5EZXNpZ24gcmV2aWV3IHJ1bnMgbG9uZyBvbiBXZWRuZXNkYXkuPC9saT48bGk-UHJpeWEgaXMgb3V0IHVudGlsIFRodXJzZGF5IG1vcm5pbmcuPC9saT48L3VsPjxwPklmIHRoYXQgZG9lcyBub3Qgd29yayBJIGNhbiBkbyBGcmlkYXkgOWFtIGluc3RlYWQuPC9wPjxwPuKAlCBBbm5hPC9wPjwvZGl2Pg'
B64_TEXT1='Q2FuIHdlIG1vdmUgdGhlIFEzIGxhdW5jaCBzeW5jIHRvIFRodXJzZGF5PwoKVHdvIHJlYXNvbnM6IGRlc2lnbiByZXZpZXcgcnVucyBsb25nIG9uIFdlZG5lc2RheSwgYW5kIFByaXlhIGlzIG91dCB1bnRpbCBUaHVyc2RheSBtb3JuaW5nLgo'
B64_TEXT2='UmFtZW4gb24gRnJpZGF5PwpUaGVyZSBpcyBhIG5ldyBwbGFjZSBuZWFyIHRoZSBvZmZpY2UuCg'
#   B64_WORK1 "Roadmap review moved to Monday.\nBring the Q4 numbers.\n"
B64_WORK1='Um9hZG1hcCByZXZpZXcgbW92ZWQgdG8gTW9uZGF5LgpCcmluZyB0aGUgUTQgbnVtYmVycy4K'
DW_S=$((NOW_S - 90))

# A static message's labels and history id: its stored change (`gmail messages modify`), else INBOX at its own history id.
labels_for() { # id default-history-id -> LBL_LIST (comma list), LBL_JSON (JSON array items), HID
  local f="$STATE_DIR/labels-$BOX-$1" h k l x sep=''
  LBL_LIST=INBOX HID=$2
  if [[ -f "$f" ]]; then read -r h k l < "$f"; HID=$h LBL_LIST=${l:-}; fi
  LBL_JSON=''
  local IFS=,
  for x in $LBL_LIST; do LBL_JSON="$LBL_JSON$sep\"$x\""; sep=','; done
}

msg_json() { # id
  if [[ "$WORK" == 1 ]]; then
    [[ "$1" == fw000001 ]] || return 1
    labels_for fw000001 $((HISTORY_BASE+30))
    emit "{\"id\":\"fw000001\",\"threadId\":\"fw000001\",\"labelIds\":[$LBL_JSON],\"snippet\":\"Roadmap review moved to Monday.\",\"historyId\":\"$HID\",\"internalDate\":\"${DW_S}000\",\"sizeEstimate\":1024,\"payload\":{\"partId\":\"\",\"mimeType\":\"text/plain\",\"headers\":[{\"name\":\"Date\",\"value\":\"$(rfc2822 "$DW_S")\"},{\"name\":\"Message-ID\",\"value\":\"<fw000001@fixture.example>\"},{\"name\":\"Subject\",\"value\":\"Roadmap review\"},{\"name\":\"From\",\"value\":\"\\\"Priya Shah\\\" <priya@example.com>\"},{\"name\":\"To\",\"value\":\"fixture-work@example.com\"},{\"name\":\"Cc\",\"value\":\"fixture-user@gmail.com\"}],\"body\":{\"data\":\"$B64_WORK1\",\"size\":54}}}"
    return 0
  fi
  case "$1" in
    fx000001)
      labels_for fx000001 $((HISTORY_BASE+10))
      emit "{\"id\":\"fx000001\",\"threadId\":\"fx000001\",\"labelIds\":[$LBL_JSON],\"snippet\":\"Can we move the Q3 launch sync to Thursday?\",\"historyId\":\"$HID\",\"internalDate\":\"${D1_S}000\",\"sizeEstimate\":2048,\"payload\":{\"partId\":\"\",\"mimeType\":\"multipart/alternative\",\"headers\":[{\"name\":\"Date\",\"value\":\"$(rfc2822 "$D1_S")\"},{\"name\":\"Message-ID\",\"value\":\"<fx000001@fixture.example>\"},{\"name\":\"Subject\",\"value\":\"Q3 launch sync\"},{\"name\":\"From\",\"value\":\"\\\"Anna Lopez\\\" <anna@example.com>\"},{\"name\":\"To\",\"value\":\"fixture-user@gmail.com\"}],\"parts\":[{\"partId\":\"0\",\"mimeType\":\"text/plain\",\"filename\":\"\",\"body\":{\"data\":\"$B64_TEXT1\",\"size\":137}},{\"partId\":\"1\",\"mimeType\":\"text/html\",\"filename\":\"\",\"body\":{\"data\":\"$B64_HTML1\",\"size\":262}}]}}"
      ;;
    fx000002)
      labels_for fx000002 $((HISTORY_BASE+20))
      emit "{\"id\":\"fx000002\",\"threadId\":\"fx000002\",\"labelIds\":[$LBL_JSON],\"snippet\":\"Ramen on Friday?\",\"historyId\":\"$HID\",\"internalDate\":\"${D2_S}000\",\"sizeEstimate\":1024,\"payload\":{\"partId\":\"\",\"mimeType\":\"text/plain\",\"headers\":[{\"name\":\"Date\",\"value\":\"$(rfc2822 "$D2_S")\"},{\"name\":\"Message-ID\",\"value\":\"<fx000002@fixture.example>\"},{\"name\":\"Subject\",\"value\":\"Lunch?\"},{\"name\":\"From\",\"value\":\"\\\"Bob Chen\\\" <bob@icloud.com>\"},{\"name\":\"To\",\"value\":\"fixture-user@gmail.com\"}],\"body\":{\"data\":\"$B64_TEXT2\",\"size\":55}}}"
      ;;
    *) return 1 ;;
  esac
}

# ── Drafts (add-gmail-compose) ────────────────────────────────────────
# The in-process fixture's draft model, rule for rule (its header comment in
# src/connectors/gmail/test-fixtures.ts). bash 3.2 (macOS /bin/bash): no
# associative arrays, no ${x,,}, and an empty array is never expanded under -u.

BOX=user SELF=fixture-user@gmail.com STATIC_HISTORY=$((HISTORY_BASE+20))
if [[ "$WORK" == 1 ]]; then BOX=work SELF=fixture-work@example.com STATIC_HISTORY=$((HISTORY_BASE+30)); fi
STORE="${GOG_HOME:-$STATE_DIR}"
DRAFTS_DIR="$STORE/drafts"
SENT_DIR="$STORE/sent"

b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
from_b64() { # var b64 -> var holds the decoded text, trailing newlines kept
  local _fb
  _fb=$(printf '%s' "$2" | base64 -d; printf x)
  printf -v "$1" '%s' "${_fb%x}"
}
b64url() { printf '%s' "$1" | base64 | tr -d '\n=' | tr '/+' '_-'; }
from_b64url() { # var data
  local s
  s=$(printf '%s' "$2" | tr '_-' '/+')
  while (( ${#s} % 4 )); do s="$s="; done
  from_b64 "$1" "$s"
}
lc() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }
trim() { local s=$1; s="${s#"${s%%[![:space:]]*}"}"; printf '%s' "${s%"${s##*[![:space:]]}"}"; }
trim_end_to() { local s=$2; printf -v "$1" '%s' "${s%"${s##*[![:space:]]}"}"; }
is_blank() { [[ "$1" != *[![:space:]]* ]]; }

CTRL_OCTALS='001 002 003 004 005 006 007 010 013 014 016 017 020 021 022 023 024 025 026 027 030 031 032 033 034 035 036 037'
json_str() { # var text -> var holds the text as a JSON string literal
  local s=$2 o c x
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  if [[ "$s" == *[[:cntrl:]]* ]]; then
    for o in $CTRL_OCTALS; do
      printf -v c "\\$o"
      printf -v x '\\u%04x' $((8#$o))
      s=${s//"$c"/$x}
    done
  fi
  printf -v "$1" '"%s"' "$s"
}

list_add() { # var item: appends a line to the newline-separated list in var
  local _la_cur=${!1}
  if [[ -z "$_la_cur" ]]; then printf -v "$1" '%s' "$2"; else printf -v "$1" '%s\n%s' "$_la_cur" "$2"; fi
}
list_has_ci() { # var key: 0 when the list holds key, ignoring case (key is lower-case)
  local _l
  while IFS= read -r _l; do
    [[ -n "$_l" && "$(lc "$_l")" == "$2" ]] && return 0
  done <<< "${!1}"
  return 1
}
list_remove_ci() { # var key
  local _l _out=''
  while IFS= read -r _l; do
    [[ -z "$_l" || "$(lc "$_l")" == "$2" ]] || list_add _out "$_l"
  done <<< "${!1}"
  printf -v "$1" '%s' "$_out"
}
email_of() { # an address header value -> its address
  local re='<([^>]*)>' f=$1
  [[ "$f" =~ $re ]] && f=${BASH_REMATCH[1]}
  printf '%s' "$f"
}

next_seq() { # var counter -> var holds the counter's next value, six digits
  local _ns_file="$STATE_DIR/seq-$2" _ns=0
  [[ -f "$_ns_file" ]] && _ns=$(<"$_ns_file")
  _ns=$((10#$_ns + 1))
  printf '%s' "$_ns" > "$_ns_file" || { echo 'gog: write failed' >&2; exit 1; }
  printf -v "$1" '%06d' "$_ns"
}
# (Helpers that set a caller's variable by name keep their own locals prefixed,
# so a caller's name never resolves to the helper's local instead.)
history_now() { # var -> the mailbox's current history id: never lower than one it handed out
  local _hn_file="$STATE_DIR/history-$BOX" _hn=0
  [[ -f "$_hn_file" ]] && _hn=$(<"$_hn_file")
  (( _hn < STATIC_HISTORY )) && _hn=$STATIC_HISTORY
  printf -v "$1" '%s' "$_hn"
}
history_next() { # var
  local _hx
  history_now _hx
  _hx=$((_hx + 1))
  printf '%s' "$_hx" > "$STATE_DIR/history-$BOX" || { echo 'gog: write failed' >&2; exit 1; }
  printf -v "$1" '%s' "$_hx"
}

log_deletion() { # messageId threadId: the revision leaves the mailbox at the next history id (messagesDeleted)
  local _ld
  history_next _ld
  printf '%s %s %s\n' "$_ld" "$1" "$2" >> "$STATE_DIR/deleted-$BOX" || { echo 'gog: write failed' >&2; exit 1; }
}
# Every removal from this mailbox with a history id above $1, as "historyId id threadId" lines.
deletions_since() {
  local _ds_file="$STATE_DIR/deleted-$BOX" h m t
  [[ -f "$_ds_file" ]] || return 0
  while read -r h m t; do
    [[ -n "$h" && "$h" -gt "$1" ]] && printf '%s %s %s\n' "$h" "$m" "$t"
  done < "$_ds_file"
  return 0
}

# One record per file: a draft (its current revision) or a sent message. The
# R_* globals hold the loaded one. Lists (to/cc/bcc) are one address per line;
# files are one "name<TAB>size<TAB>mime" per line.
REC_PLAIN='box draftId messageId threadId label historyId internalDate hasQuote'
REC_TEXT='to cc bcc subject body html appended quote files inReplyTo'
new_record() {
  local k
  for k in $REC_PLAIN $REC_TEXT; do printf -v "R_$k" '%s' ''; done
  R_box=$BOX R_hasQuote=0
}
new_record
write_record() { # path: a failed write is fatal, never a success with a lost draft
  local out='{' sep='' k v
  for k in $REC_PLAIN; do v="R_$k"; out="$out$sep\"$k\":\"${!v}\""; sep=','; done
  for k in $REC_TEXT; do v="R_$k"; out="$out,\"$k\":\"$(b64 "${!v}")\""; done
  mkdir -p "${1%/*}" && printf '%s}\n' "$out" > "$1.$$.tmp" && mv "$1.$$.tmp" "$1" \
    || { echo 'gog: write failed' >&2; exit 1; }
}
read_record() { # path [plain]: loads R_*; with 'plain', the ids only
  local json k v re
  json=$(<"$1") || return 1
  for k in $REC_PLAIN $REC_TEXT; do
    re="\"$k\":\"([^\"]*)\""
    if [[ "$json" =~ $re ]]; then printf -v "R_$k" '%s' "${BASH_REMATCH[1]}"; else printf -v "R_$k" '%s' ''; fi
  done
  [[ "${2:-}" == plain ]] && return 0
  for k in $REC_TEXT; do v="R_$k"; from_b64 "R_$k" "${!v}"; done
}
record_text() { # var -> the loaded record's text: the body, then what follows it
  if [[ -n "$R_appended" ]]; then printf -v "$1" '%s\n\n%s' "$R_body" "$R_appended"; else printf -v "$1" '%s' "$R_body"; fi
}
load_draft() { # draftId -> 0 when this mailbox holds the draft (R_* loaded)
  [[ "$1" =~ ^r[0-9]+$ && -f "$DRAFTS_DIR/$1.json" ]] || return 1
  read_record "$DRAFTS_DIR/$1.json" && [[ "$R_box" == "$BOX" ]]
}
load_message_record() { # messageId -> 0 when it is this mailbox's draft revision or sent message
  local f
  if [[ "$1" =~ ^fxs[0-9]+$ ]]; then
    [[ -f "$SENT_DIR/$1.json" ]] && read_record "$SENT_DIR/$1.json" && [[ "$R_box" == "$BOX" ]]
    return
  fi
  [[ "$1" =~ ^fxd[0-9]+$ && -d "$DRAFTS_DIR" ]] || return 1
  for f in "$DRAFTS_DIR"/r*.json; do
    [[ -f "$f" ]] || continue
    read_record "$f" plain && [[ "$R_box" == "$BOX" && "$R_messageId" == "$1" ]] && { read_record "$f"; return; }
  done
  return 1
}
# Every record of this mailbox with a history id above $1, as "historyId id threadId" lines.
records_since() {
  local f
  for f in "$DRAFTS_DIR"/r*.json "$SENT_DIR"/fxs*.json; do
    [[ -f "$f" ]] || continue
    read_record "$f" plain || continue
    [[ "$R_box" == "$BOX" && "$R_historyId" -gt "$1" ]] && printf '%s %s %s\n' "$R_historyId" "$R_messageId" "$R_threadId"
  done
  return 0
}

message_json() { # the loaded record's message as a Users.Messages.Get resource (format=full), one line
  local id=$R_messageId text snippet headers parts h v j name size mime n=0
  local -a words=()
  record_text text
  read -r -d '' -a words <<< "$text" || true
  snippet="${words[*]-}"
  json_str snippet "${snippet:0:200}"
  json_str j "$R_subject"
  headers="{\"name\":\"Date\",\"value\":\"$(rfc2822 $((R_internalDate / 1000)))\"},{\"name\":\"Message-ID\",\"value\":\"<$id@fixture.example>\"},{\"name\":\"Subject\",\"value\":$j},{\"name\":\"From\",\"value\":\"$SELF\"}"
  for h in To:to Cc:cc Bcc:bcc; do
    v="R_${h#*:}"
    [[ -n "${!v}" ]] || continue
    json_str j "${!v//$'\n'/, }"
    headers="$headers,{\"name\":\"${h%%:*}\",\"value\":$j}"
  done
  parts="{\"partId\":\"0\",\"mimeType\":\"text/plain\",\"filename\":\"\",\"body\":{\"data\":\"$(b64url "$text")\",\"size\":${#text}}}"
  if [[ -n "$R_html" ]]; then
    n=$((n + 1))
    parts="$parts,{\"partId\":\"$n\",\"mimeType\":\"text/html\",\"filename\":\"\",\"body\":{\"data\":\"$(b64url "$R_html")\",\"size\":${#R_html}}}"
  fi
  while IFS=$'\t' read -r name size mime; do
    [[ -n "$name" ]] || continue
    n=$((n + 1))
    json_str j "$name"
    parts="$parts,{\"partId\":\"$n\",\"mimeType\":\"$mime\",\"filename\":$j,\"body\":{\"attachmentId\":\"$id-a$n\",\"size\":$size}}"
  done <<< "$R_files"
  printf '%s' "{\"id\":\"$id\",\"threadId\":\"$R_threadId\",\"labelIds\":[\"$R_label\"],\"snippet\":$snippet,\"historyId\":\"$R_historyId\",\"internalDate\":\"$R_internalDate\",\"sizeEstimate\":1234,\"payload\":{\"partId\":\"\",\"mimeType\":\"multipart/alternative\",\"headers\":[$headers],\"parts\":[$parts]}}"
}

# The message a reply or forward starts from, as O_* globals; 1 when this mailbox lacks it.
load_original() {
  O_files=''
  case "$BOX:$1" in
    user:fx000001) O_from='"Anna Lopez" <anna@example.com>' O_subject='Q3 launch sync' O_thread=fx000001; from_b64url O_text "$B64_TEXT1" ;;
    user:fx000002) O_from='"Bob Chen" <bob@icloud.com>' O_subject='Lunch?' O_thread=fx000002; from_b64url O_text "$B64_TEXT2" ;;
    work:fw000001) O_from='"Priya Shah" <priya@example.com>' O_subject='Roadmap review' O_thread=fw000001; from_b64url O_text "$B64_WORK1" ;;
    *)
      load_message_record "$1" || return 1
      O_from=$SELF O_subject=$R_subject O_thread=$R_threadId O_files=$R_files
      record_text O_text
      ;;
  esac
  O_msgid="<$1@fixture.example>"
}
quote_of() { # var: "<From> wrote:" and the original's text, each line behind "> "
  local body line out="$O_from wrote:"
  trim_end_to body "$O_text"
  while IFS= read -r line; do out="$out"$'\n'"> $line"; done <<< "$body"
  printf -v "$1" '%s' "$out"
}
forwarded_of() { # var
  local body
  trim_end_to body "$O_text"
  printf -v "$1" '%s\nFrom: %s\nSubject: %s\n\n%s' '---------- Forwarded message ---------' "$O_from" "$O_subject" "$body"
}

drafts_usage() { echo "gog: $1" >&2; exit 2; }
drafts_not_found() { # what real gog prints for a draft or message Gmail no longer has
  emit '{"error":{"code":404,"status":"NOT_FOUND","message":"Requested entity was not found.","errors":[{"message":"Requested entity was not found.","domain":"global","reason":"notFound"}]}}'
  echo "gog: request failed: Requested entity was not found." >&2
  exit 5
}

recipients_of() { # var field -> the flag's addresses, one per line; 1 when the flag was not given
  local g="G_$2" vals="V_$2" v a out=''
  [[ "${!g}" == 1 ]] || return 1
  while IFS= read -r v; do
    if [[ "$sub" == reply ]]; then # reply takes one address per flag
      a=$(trim "$v"); [[ -n "$a" ]] && list_add out "$a"
      continue
    fi
    while :; do
      a=$(trim "${v%%,*}"); [[ -n "$a" ]] && list_add out "$a"
      [[ "$v" == *,* ]] || break
      v=${v#*,}
    done
  done <<< "${!vals}"
  printf -v "$1" '%s' "$out"
}
move_recipient() { # field address: adds it to the field, taking it out of the other two
  local key f
  key=$(lc "$2")
  list_has_ci "R_$1" "$key" && return 0
  for f in to cc bcc; do list_remove_ci "R_$f" "$key"; done
  list_add "R_$1" "$2"
}
files_from_argv() { # N_files from --attach read from disk; exits 1 when a path is unreadable
  local v p paths='' esc=$'\037' size
  N_files=''
  [[ "$G_attach" == 1 ]] || return 0
  while IFS= read -r v; do
    if [[ "$sub" == reply ]]; then list_add paths "$v"; continue; fi # one path per flag
    v=${v//\\,/$esc} # create/update split on commas; `\,` keeps one
    while :; do
      p=${v%%,*}
      list_add paths "${p//$esc/,}"
      [[ "$v" == *,* ]] || break
      v=${v#*,}
    done
  done <<< "$V_attach"
  while IFS= read -r p; do
    if [[ ! -f "$p" || ! -r "$p" ]]; then echo 'gog: attachment not readable' >&2; exit 1; fi
    size=$(wc -c < "$p" | tr -d ' ')
    list_add N_files "$(printf '%s\t%s\t%s' "${p##*/}" "$size" application/octet-stream)"
  done <<< "$paths"
}

revise() { # new_thread(0|1): writes the loaded draft's next revision, a new DRAFT message, and prints its ids
  local seq irt=null ctx=null
  # The revision it replaces leaves the mailbox first (an update; a new draft has none).
  [[ -n "$R_messageId" ]] && log_deletion "$R_messageId" "$R_threadId"
  next_seq seq revision
  R_messageId="fxd$seq"
  [[ "$1" == 1 ]] && R_threadId=$R_messageId
  R_label=DRAFT R_internalDate="${NOW_S}000"
  history_next R_historyId
  write_record "$DRAFTS_DIR/$R_draftId.json"
  if [[ -n "$R_inReplyTo" ]]; then json_str irt "$R_inReplyTo"; ctx='"message"'; fi
  emit "{\"draftId\":\"$R_draftId\",\"message\":{\"id\":\"$R_messageId\",\"threadId\":\"$R_threadId\",\"labelIds\":[\"DRAFT\"]},\"threadId\":\"$R_threadId\",\"inReplyTo\":$irt,\"references\":$irt,\"replyContextSource\":$ctx}"
}

drafts_command() { # gmail drafts <sub> [target] --flag=value …
  local sub=${3:-} allowed arg name value has_value target='' enabled='' enabled_given=0 flags=' ' text='' html='' seq
  local field addr list quote f out='' sep=''
  for arg in "$@"; do
    case "$arg" in
      --body|--body=*|--note|--note=*)
        echo "gog-stub: FATAL: message text found in argv — it must travel on stdin (--body-file -)" >&2
        exit 64 ;;
    esac
  done
  case "$sub" in
    create) allowed=' to cc bcc subject attach body-file body-html-file clear-attachments ' ;;
    update) allowed=' to cc bcc subject attach body-file body-html-file clear-attachments quote ' ;;
    reply) allowed=' to cc bcc subject attach body-file body-html-file no-quote ' ;;
    forward) allowed=' to cc bcc note-file skip-attachments ' ;;
    get|send) allowed=' ' ;;
    list) allowed=' all ' ;;
    delete) allowed=' force ' ;;
    *) drafts_usage "unknown command gmail drafts $sub" ;;
  esac
  V_to='' V_cc='' V_bcc='' V_subject='' V_attach='' V_text_path='' G_to=0 G_cc=0 G_bcc=0 G_subject=0 G_attach=0
  shift 3
  while [[ $# -gt 0 ]]; do
    arg=$1
    shift
    if [[ "$arg" != --* ]]; then
      [[ -z "$target" ]] || drafts_usage 'unexpected argument'
      target=$arg
      continue
    fi
    name=${arg#--} value='' has_value=0
    if [[ "$name" == *=* ]]; then value=${name#*=} name=${name%%=*} has_value=1; fi
    if [[ "$name" == enable-commands-exact && "$has_value" == 1 ]]; then
      enabled=$value enabled_given=1
    elif [[ "$name" == body-file || "$name" == body-html-file || "$name" == note-file ]]; then
      # HTML takes stdin; its optional plain companion is a private owned file.
      if [[ "$has_value" == 0 ]]; then value=${1-}; [[ $# -gt 0 ]] && shift; fi
      [[ "$allowed" == *" $name "* ]] || drafts_usage "unsupported --$name"
      [[ "$value" == - || ( "$name" == body-file && "$value" == /* && -f "$value" ) ]] || drafts_usage "unsupported --$name"
      [[ "$name" == body-file ]] && V_text_path=$value
      flags="$flags$name "
    elif [[ "$allowed" != *" $name "* && " json no-input readonly gmail-no-send " != *" $name "* ]]; then
      drafts_usage "unknown flag --$name"
    elif [[ " to cc bcc subject attach " == *" $name "* ]]; then
      [[ "$has_value" == 1 ]] || drafts_usage "--$name needs a value"
      if [[ "$name" != subject ]]; then list_add "V_$name" "$value"; else V_subject=$value; fi
      printf -v "G_$name" '%s' 1
    else
      [[ "$has_value" == 0 ]] || drafts_usage "--$name takes no value"
      flags="$flags$name "
    fi
  done
  if [[ "$enabled_given" == 1 && ",$enabled," != *",gmail.drafts.$sub,"* ]]; then
    drafts_usage "command gmail drafts $sub is not enabled"
  fi
  [[ "$sub" != get && "$sub" != list && "$flags" == *" readonly "* ]] && drafts_usage 'refused under --readonly'
  [[ "$sub" == send && "$flags" == *" gmail-no-send "* ]] && drafts_usage 'refused under --gmail-no-send'
  if [[ "$flags" == *" body-html-file "* ]]; then
    html=$(cat; printf x); html=${html%x}
    if [[ "$V_text_path" != - && -n "$V_text_path" ]]; then
      text=$(cat "$V_text_path"; printf x); text=${text%x}
    fi
  elif [[ "$flags" == *" body-file "* || "$flags" == *" note-file "* ]]; then
    text=$(cat; printf x); text=${text%x}
  fi
  files_from_argv

  case "$sub" in
    create)
      [[ "$G_subject" == 1 ]] && ! is_blank "$V_subject" || drafts_usage '--subject is required'
      ! is_blank "$text" || drafts_usage 'a body is required'
      new_record
      for field in to cc bcc; do recipients_of "R_$field" "$field"; done
      R_subject=$V_subject R_body=$text R_html=$html R_files=$N_files
      [[ "$flags" == *" clear-attachments "* ]] && R_files=''
      next_seq seq draft
      R_draftId="r$seq"
      revise 1
      ;;
    reply)
      load_original "$target" || drafts_not_found
      [[ "$G_subject" == 1 ]] && is_blank "$V_subject" && drafts_usage '--subject must not be blank'
      ! is_blank "$text" || drafts_usage 'a body is required'
      new_record
      R_threadId=$O_thread R_to=$(email_of "$O_from") R_subject="Re: $O_subject" R_body=$text R_html=$html R_files=$N_files
      [[ "$G_subject" == 1 ]] && R_subject=$V_subject
      if [[ "$flags" != *" no-quote "* ]]; then
        quote_of quote
        R_appended=$quote R_quote=$quote R_hasQuote=1
      fi
      R_inReplyTo=$O_msgid
      for field in to cc bcc; do
        recipients_of list "$field" || continue
        while IFS= read -r addr; do [[ -n "$addr" ]] && move_recipient "$field" "$addr"; done <<< "$list"
      done
      next_seq seq draft
      R_draftId="r$seq"
      revise 0
      ;;
    forward)
      load_original "$target" || drafts_not_found
      new_record
      for field in to cc bcc; do recipients_of "R_$field" "$field"; done
      R_subject="Fwd: $O_subject" R_body=$text R_files=$O_files
      forwarded_of R_appended
      [[ "$flags" == *" skip-attachments "* ]] && R_files=''
      next_seq seq draft
      R_draftId="r$seq"
      revise 1
      ;;
    update)
      load_draft "$target" || drafts_not_found
      [[ "$G_subject" == 1 ]] && ! is_blank "$V_subject" || drafts_usage '--subject is required'
      ! is_blank "$text" || drafts_usage 'a body is required'
      for field in to cc bcc; do recipients_of list "$field" && printf -v "R_$field" '%s' "$list"; done
      R_subject=$V_subject R_body=$text R_html=$html R_appended=''
      [[ "$flags" == *" quote "* && "$R_hasQuote" == 1 ]] && R_appended=$R_quote
      [[ "$G_attach" == 1 ]] && R_files=$N_files
      [[ "$flags" == *" clear-attachments "* ]] && R_files=''
      revise 0
      ;;
    get)
      load_draft "$target" || drafts_not_found
      emit "{\"draft\":{\"id\":\"$R_draftId\",\"message\":$(message_json)}}"
      ;;
    list)
      for f in "$DRAFTS_DIR"/r*.json; do
        [[ -f "$f" ]] && read_record "$f" plain && [[ "$R_box" == "$BOX" ]] || continue
        out="$out$sep{\"id\":\"$R_draftId\",\"message\":{\"id\":\"$R_messageId\",\"threadId\":\"$R_threadId\"}}"
        sep=','
      done
      emit "{\"drafts\":[$out]}"
      ;;
    send)
      load_draft "$target" || drafts_not_found
      log_deletion "$R_messageId" "$R_threadId"
      rm -f "$DRAFTS_DIR/$R_draftId.json"
      next_seq seq sent
      R_messageId="fxs$seq" R_draftId='' R_label=SENT R_internalDate="${NOW_S}000"
      history_next R_historyId
      write_record "$SENT_DIR/$R_messageId.json"
      emit "{\"messageId\":\"$R_messageId\",\"threadId\":\"$R_threadId\"}"
      ;;
    delete)
      [[ "$flags" == *" force "* ]] || drafts_usage 'drafts delete needs --force under --no-input'
      load_draft "$target" || drafts_not_found
      log_deletion "$R_messageId" "$R_threadId"
      rm -f "$DRAFTS_DIR/$R_draftId.json"
      emit "{\"deleted\":true,\"draftId\":\"$R_draftId\"}"
      ;;
  esac
}

now_ms() { perl -MTime::HiRes=time -e 'printf("%d\n", time * 1000)'; }

# ── Labels (message stars) ────────────────────────────────────────────
# Every label change of this mailbox with a history id above $1, as "historyId kind id threadId" lines.
labels_since() {
  local f h k l m
  for f in "$STATE_DIR"/labels-"$BOX"-*; do
    [[ -f "$f" ]] || continue
    read -r h k l < "$f"
    m=${f##*/labels-"$BOX"-}
    [[ -n "$h" && "$h" -gt "$1" ]] && printf '%s %s %s %s\n' "$h" "$k" "$m" "$m"
  done
  return 0
}
modify_args() { # gmail messages modify <id> --add|--remove <labels> …: M_TARGET, M_ADD, M_REMOVE; exit 2 on usage
  local arg enabled='' enabled_given=0 readonly=0
  M_TARGET='' M_ADD='' M_REMOVE=''
  shift 3
  while [[ $# -gt 0 ]]; do
    arg=$1
    shift
    case "$arg" in
      --add | --remove)
        [[ $# -gt 0 ]] || drafts_usage "$arg needs a value"
        if [[ "$arg" == --add ]]; then M_ADD=$1; else M_REMOVE=$1; fi
        shift
        ;;
      --add=*) M_ADD=${arg#--add=} ;;
      --remove=*) M_REMOVE=${arg#--remove=} ;;
      --enable-commands-exact=*) enabled=${arg#*=} enabled_given=1 ;;
      --readonly) readonly=1 ;;
      --json | --no-input | --gmail-no-send) ;;
      --*) drafts_usage "unknown flag $arg" ;;
      *)
        [[ -z "$M_TARGET" ]] || drafts_usage 'unexpected argument'
        M_TARGET=$arg
        ;;
    esac
  done
  [[ -n "$M_TARGET" ]] || drafts_usage 'a message id is required'
  [[ -n "$M_ADD$M_REMOVE" ]] || drafts_usage '--add or --remove is required'
  if [[ "$enabled_given" == 1 && ",$enabled," != *",gmail.messages.modify,"* ]]; then
    drafts_usage 'command gmail messages modify is not enabled'
  fi
  [[ "$readonly" == 0 ]] || drafts_usage 'refused under --readonly'
}
modify_command() { # applies M_ADD / M_REMOVE to M_TARGET at the next history id and prints the message's labels
  local list out='' x h kind=labelsRemoved
  msg_json "$M_TARGET" > /dev/null || drafts_not_found
  labels_for "$M_TARGET" 0
  list=$LBL_LIST
  local IFS=,
  for x in $M_ADD; do [[ ",$list," == *",$x,"* ]] || list="${list:+$list,}$x"; done
  for x in $list; do [[ ",$M_REMOVE," == *",$x,"* ]] || out="${out:+$out,}$x"; done
  unset IFS
  [[ -n "$M_ADD" ]] && kind=labelsAdded
  history_next h
  printf '%s %s %s\n' "$h" "$kind" "$out" > "$STATE_DIR/labels-$BOX-$M_TARGET" || { echo 'gog: write failed' >&2; exit 1; }
  labels_for "$M_TARGET" "$h"
  emit "{\"id\":\"$M_TARGET\",\"threadId\":\"$M_TARGET\",\"labelIds\":[$LBL_JSON]}"
}

if [[ "$MODIFY" == 1 ]]; then
  modify_args "${MODIFY_ARGS[@]}"
  case "${GOG_STUB_STARS:-}" in
    fail)
      echo "gog: fatal: stub star write failure injected" >&2
      exit 1
      ;;
    offline)
      echo "gog: request failed: dial tcp: lookup gmail.googleapis.com: no such host" >&2
      exit 8
      ;;
    gone) drafts_not_found ;;
    hang) while :; do sleep 0.2; done ;;
  esac
fi

if [[ "$DRAFTS" == 1 && "${GOG_STUB_QUOTA_CONTENTION:-}" == 1 ]]; then
  case "${DRAFT_ARGS[2]:-}" in
    create|update|reply|forward|send|delete)
      LAST_READ=$(cat "$STATE_DIR/last-read-$BOX" 2>/dev/null || echo 0)
      if (( $(now_ms) - LAST_READ < 1000 )); then
        die_json 429 "RESOURCE_EXHAUSTED" "Too many concurrent requests for user." "rateLimitExceeded"
      fi
      ;;
  esac
fi

if [[ "$DRAFTS" == 1 || "$MODIFY" == 1 ]]; then
  # One write at a time per GOG_HOME, as the in-process fixture runs
  # them: the counters, history ids and files are read-modify-write. A lock left
  # by a killed process fails loudly after ~10 s instead of hanging a test.
  LOCK="$STATE_DIR/drafts.lock"
  LOCK_START=$SECONDS
  until mkdir "$LOCK" 2>/dev/null; do
    if (( SECONDS - LOCK_START >= 10 )); then
      echo "gog-stub: FATAL: $LOCK held for ~10 s; remove it if no stub is running" >&2
      exit 1
    fi
    sleep 0.01
  done
  trap 'rmdir "$LOCK" 2>/dev/null' EXIT
  if [[ "$MODIFY" == 1 ]]; then modify_command; else drafts_command "${DRAFT_ARGS[@]}"; fi
  exit 0
fi

# Every command past this point is a read (GOG_STUB_QUOTA_CONTENTION).
if [[ "${GOG_STUB_QUOTA_CONTENTION:-}" == 1 ]]; then now_ms > "$STATE_DIR/last-read-$BOX"; fi

CMD="${POS[0]:-} ${POS[1]:-} ${POS[2]:-}"

case "$CMD" in
  "gmail messages search")
    if rate_limit_once "search"; then
      die_json 429 "RESOURCE_EXHAUSTED" "Too many concurrent requests for user." "rateLimitExceeded"
    fi
    if [[ "$WORK" == 1 ]]; then
      emit "{\"messages\":[$(msg_json fw000001)],\"resultSizeEstimate\":1}"
      echo "gog: 1 message" >&2
      exit 0
    fi
    ONE=$(msg_json fx000001)
    TWO=$(msg_json fx000002)
    emit "{\"messages\":[$ONE,$TWO],\"resultSizeEstimate\":2}"
    echo "gog: 2 messages" >&2
    ;;

  "gmail attachment "*)
    OUT="$(flag out)"
    [[ "$OUT" == /* ]] || { echo 'absolute output required' >&2; exit 2; }
    (umask 077; printf '%s' '<p>Fixture attachment body</p>' > "$OUT") || exit 1
    emit '{"size":30}'
    ;;
  "gmail raw "*|"gmail raw")
    ID="${POS[2]:-}"
    if rate_limit_once "$ID"; then
      die_json 429 "RESOURCE_EXHAUSTED" "Too many concurrent requests for user." "rateLimitExceeded"
    fi
    if [[ -n "${GOG_STUB_MESSAGE_COUNT:-}" && "$ID" =~ ^m[0-9]+$ ]]; then
      msg_json fx000001 | sed "s/fx000001/$ID/g"
      exit 0
    fi
    if ! msg_json "$ID"; then
      # A draft's current revision or a sent message (add-gmail-compose).
      if load_message_record "$ID"; then emit "$(message_json)"; exit 0; fi
      die_json 404 "NOT_FOUND" "Requested entity was not found." "notFound"
    fi
    ;;

  "api call gmail")
    METHOD="${POS[4]:-}"
    PARAMS="$(flag params)"
    case "$METHOD" in
      users.getProfile)
        history_now HNOW # past the static messages once a draft or send moved it
        if [[ "$WORK" == 1 ]]; then
          emit "{\"emailAddress\":\"fixture-work@example.com\",\"messagesTotal\":1,\"threadsTotal\":1,\"historyId\":\"$HNOW\"}"
          exit 0
        fi
        emit "{\"emailAddress\":\"fixture-user@gmail.com\",\"messagesTotal\":2,\"threadsTotal\":2,\"historyId\":\"$HNOW\"}"
        ;;
      users.messages.list)
        if [[ "$WORK" == 1 ]]; then emit '{"messages":[{"id":"fw000001"}],"resultSizeEstimate":1}'; exit 0; fi
        if [[ -n "${GOG_STUB_MESSAGE_COUNT:-}" ]]; then
          OFFSET=$(printf '%s' "$PARAMS" | grep -oE '"pageToken":"[0-9]+' | grep -oE '[0-9]+$' || true)
          OFFSET=${OFFSET:-0}; END=$((OFFSET+25)); [[ "$END" -gt "$GOG_STUB_MESSAGE_COUNT" ]] && END=$GOG_STUB_MESSAGE_COUNT
          printf '{"messages":['
          SEP=''; for ((I=OFFSET;I<END;I++)); do printf '%s{"id":"m%s"}' "$SEP" "$I"; SEP=','; done
          printf '],"resultSizeEstimate":%s' "$GOG_STUB_MESSAGE_COUNT"
          [[ "$END" -lt "$GOG_STUB_MESSAGE_COUNT" ]] && printf ',"nextPageToken":"%s"' "$END"
          printf '}\n'; exit 0
        fi
        if [[ "$PARAMS" == *'"pageToken":"next"'* ]]; then
          emit '{"messages":[{"id":"fx000002"}],"resultSizeEstimate":2}'
        else
          emit '{"messages":[{"id":"fx000001"}],"nextPageToken":"next","resultSizeEstimate":2}'
        fi
        ;;
      users.history.list)
        if [[ -n "${GOG_STUB_MESSAGE_COUNT:-}" ]]; then emit '{"historyId":"7442020"}'; exit 0; fi
        START=$(printf '%s' "$PARAMS" | grep -oE '"startHistoryId":[[:space:]]*"?[0-9]+' | grep -oE '[0-9]+$' || true)
        if [[ -z "$START" || "$START" -lt "$HISTORY_BASE" ]]; then
          die_json 404 "NOT_FOUND" "Requested entity was not found." "notFound"
        fi
        if [[ "$WORK" != 1 && "${GOG_STUB_HISTORY_PAGES:-}" == 1 && "$PARAMS" != *'"pageToken":"history-next"'* ]]; then
          emit '{"historyId":"7442020","nextPageToken":"history-next","history":[{"id":"7442010","messagesAdded":[{"message":{"id":"fx000001"}}]}]}'
          exit 0
        fi
        # The mailbox's newest static message, then its draft revisions and
        # sent messages, each when it is newer than startHistoryId, the
        # revisions that left the mailbox since (R69) and the label changes
        # (message stars), in history order.
        STATIC_ID=fx000002
        [[ "$WORK" == 1 ]] && STATIC_ID=fw000001
        CHANGES=$( { [[ "$STATIC_HISTORY" -gt "$START" ]] && printf '%s messagesAdded %s %s\n' "$STATIC_HISTORY" "$STATIC_ID" "$STATIC_ID"
          records_since "$START" | while read -r H M T; do printf '%s messagesAdded %s %s\n' "$H" "$M" "$T"; done
          deletions_since "$START" | while read -r H M T; do printf '%s messagesDeleted %s %s\n' "$H" "$M" "$T"; done
          labels_since "$START"
        } | sort -n)
        history_now HNOW
        ENTRIES='' SEP=''
        while read -r H_ID KIND M_ID T_ID; do
          [[ -n "$H_ID" ]] || continue
          ENTRIES="$ENTRIES$SEP{\"id\":\"$H_ID\",\"$KIND\":[{\"message\":{\"id\":\"$M_ID\",\"threadId\":\"$T_ID\"}}]}"
          SEP=','
        done <<< "$CHANGES"
        if [[ -n "$ENTRIES" ]]; then emit "{\"historyId\":\"$HNOW\",\"history\":[$ENTRIES]}"; else emit "{\"historyId\":\"$HNOW\"}"; fi
        ;;
      *)
        die_json 404 "NOT_FOUND" "no stub route for $METHOD" "notFound"
        ;;
    esac
    ;;

  *)
    die_json 404 "NOT_FOUND" "no stub route for ${POS[*]:-}" "notFound"
    ;;
esac

exit 0
