/** Test-only send/status and reaction behavior shared by the in-process and spawned Slack fixtures. */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

const INPUT_BYTES = 256 * 1024;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/;
const TS = /^\d{1,12}\.\d{1,6}$/;
const validTime = (ts, dispatchMs) =>
  TS.test(ts) &&
  Number(ts.split('.')[0]) * 1000 >= dispatchMs - 60_000 &&
  Number(ts.split('.')[0]) * 1000 <= dispatchMs + 300_000;

async function requestFromStdin(stream) {
  if (!stream) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > INPUT_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function statePath(dbPath) {
  return join(dirname(dbPath), '.fixture-state.json');
}
function stateOf(dbPath) {
  try {
    return JSON.parse(readFileSync(statePath(dbPath), 'utf8'));
  } catch {
    return { syncs: 0 };
  }
}
function saveState(dbPath, state) {
  writeFileSync(statePath(dbPath), JSON.stringify(state), { mode: 0o600 });
}

export async function runSlackSendFixture({ command, db, dbPath, account, env, io, nowMs, emit, fail }) {
  const input = await requestFromStdin(io.stdin);
  if (
    !input ||
    input.team_id !== account.team ||
    input.self_id !== account.self ||
    typeof input.conversation_id !== 'string' ||
    !UUID.test(input.client_message_id ?? '') ||
    !Number.isSafeInteger(input.dispatched_at) ||
    input.dispatched_at <= 0
  )
    return fail('usage', 2);
  if (
    command === 'send' &&
    (!UUID.test(input.attempt_id ?? '') ||
      !UUID.test(input.authorization_id ?? '') ||
      typeof input.text !== 'string' ||
      !input.text.trim() ||
      [...input.text].length > 40_000 ||
      !/^[0-9a-f]{64}$/.test(input.payload_digest ?? '') ||
      input.payload_digest !== createHash('sha256').update(input.text).digest('hex'))
  )
    return fail('usage', 2);
  const receipt = (stamp) => ({
    team_id: account.team,
    self_id: account.self,
    conversation_id: input.conversation_id,
    thread_ts: input.thread_ts ?? null,
    ts: stamp,
    client_message_id: input.client_message_id,
  });
  const row = db.prepare('SELECT * FROM brief_send_ledger WHERE client_message_id=?').get(input.client_message_id);
  if (
    row &&
    (row.team_id !== account.team ||
      row.self_id !== account.self ||
      row.conversation_id !== input.conversation_id ||
      (row.thread_ts ?? null) !== (input.thread_ts ?? null))
  )
    return fail('usage', 2);
  if (command === 'send-status') {
    if (row?.state === 'acknowledged' && TS.test(row.ts ?? '')) {
      emit('done', { send_status: { state: 'confirmed', receipt: receipt(row.ts) } });
      return 0;
    }
    // The accepted-but-lost fixture stores exact native evidence alongside its uncertain ledger row.
    if (row?.raw_message) {
      const message = JSON.parse(row.raw_message);
      if (
        message.client_msg_id === input.client_message_id &&
        message.user === account.self &&
        validTime(message.ts, input.dispatched_at) &&
        (message.thread_ts ?? null) === (input.thread_ts ?? null)
      ) {
        db.prepare("UPDATE brief_send_ledger SET state='acknowledged',ts=? WHERE client_message_id=?").run(
          message.ts,
          input.client_message_id,
        );
        emit('done', { send_status: { state: 'confirmed', receipt: receipt(message.ts) } });
        return 0;
      }
    }
    emit('done', { send_status: { state: 'not-found' } });
    return 0;
  }
  if (row && row.payload_digest !== input.payload_digest) {
    emit('done', { send: { state: 'rejected', code: 'identity-mismatch' } });
    return 0;
  }
  if (row?.state === 'acknowledged') {
    emit('done', { send: { state: 'acknowledged', receipt: receipt(row.ts) } });
    return 0;
  }
  if (row && row.state !== 'rejected') {
    emit('done', { send: { state: 'uncertain', code: 'previous-dispatch' } });
    return 0;
  }
  if (row && row.authorization_id === input.authorization_id) {
    emit('done', { send: { state: 'rejected', code: row.code || 'not-sent' } });
    return 0;
  }
  const target = db
    .prepare('SELECT conversation_id FROM brief_catalog WHERE conversation_id=?')
    .get(input.conversation_id);
  if (!target) {
    emit('done', { send: { state: 'rejected', code: 'not-found' } });
    return 0;
  }
  const stamp = new Date(nowMs).toISOString();
  const claim = row
    ? db
        .prepare(
          `UPDATE brief_send_ledger SET authorization_id=?,dispatched_at=?,state='dispatching',code='',retry_after=NULL,updated_at=?
      WHERE client_message_id=? AND state='rejected' AND authorization_id=?`,
        )
        .run(input.authorization_id, input.dispatched_at, stamp, input.client_message_id, row.authorization_id)
    : db
        .prepare(
          `INSERT OR IGNORE INTO brief_send_ledger(client_message_id,attempt_id,payload_digest,team_id,self_id,conversation_id,thread_ts,authorization_id,dispatched_at,state,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,'dispatching',?)`,
        )
        .run(
          input.client_message_id,
          input.attempt_id,
          input.payload_digest,
          account.team,
          account.self,
          input.conversation_id,
          input.thread_ts ?? null,
          input.authorization_id,
          input.dispatched_at,
          stamp,
        );
  if (claim.changes !== 1) {
    const current = db
      .prepare('SELECT state,ts FROM brief_send_ledger WHERE client_message_id=?')
      .get(input.client_message_id);
    if (current?.state === 'acknowledged' && TS.test(current.ts ?? ''))
      emit('done', { send: { state: 'acknowledged', receipt: receipt(current.ts) } });
    else emit('done', { send: { state: 'uncertain', code: 'previous-dispatch' } });
    return 0;
  }
  if (env.SLACRAWL_STUB_SEND_STOP === 'before-dispatch') return 143;
  const state = stateOf(dbPath);
  state.posts = (state.posts ?? 0) + 1;
  saveState(dbPath, state);
  const mode = env.SLACRAWL_STUB_SEND_RESULT ?? 'accepted';
  if (mode === 'rejected') {
    db.prepare(
      "UPDATE brief_send_ledger SET state='rejected',code='rate-paused',retry_after=? WHERE client_message_id=?",
    ).run(nowMs + 2000, input.client_message_id);
    emit('done', { send: { state: 'rejected', code: 'rate-paused', retry_after: nowMs + 2000 } });
    return 0;
  }
  if (mode === 'uncertain') {
    db.prepare("UPDATE brief_send_ledger SET state='uncertain',code='server-unknown' WHERE client_message_id=?").run(
      input.client_message_id,
    );
    emit('done', { send: { state: 'uncertain', code: 'server-unknown' } });
    return 0;
  }
  const nativeTS = `${Math.floor(nowMs / 1000)}.${String(state.posts).padStart(6, '0')}`;
  const message = {
    type: 'message',
    user: account.self,
    text: input.text,
    ts: nativeTS,
    client_msg_id: input.client_message_id,
    ...(input.thread_ts ? { thread_ts: input.thread_ts } : {}),
  };
  if (env.SLACRAWL_STUB_SEND_STOP === 'after-acceptance') {
    db.prepare(
      "UPDATE brief_send_ledger SET state='uncertain',code='reply-lost',raw_message=? WHERE client_message_id=?",
    ).run(JSON.stringify(message), input.client_message_id);
    return 143;
  }
  db.prepare("UPDATE brief_send_ledger SET state='acknowledged',ts=?,raw_message=? WHERE client_message_id=?").run(
    nativeTS,
    JSON.stringify(message),
    input.client_message_id,
  );
  if (env.SLACRAWL_STUB_SEND_STOP === 'after-receipt') return 143;
  emit('done', { send: { state: 'acknowledged', receipt: receipt(nativeTS) } });
  return 0;
}

// ─── reactions (fork brief-v0.2.9, add-emoji-reactions-and-picker D3) ─────────

/**
 * Slack's own reactions of each message the fixture changed, apart from the store's mirror row (`messages.raw_json`):
 * a lost answer or a stale mirror leaves the two different until `reaction-status` reads Slack again. A later walk
 * writes these, as Slack's history would. Fixture-only table; Brief's reader never names it.
 */
export const REACTIONS_SQL = `CREATE TABLE IF NOT EXISTS fixture_reactions (
  channel_id text not null, ts text not null, reactions_json text not null, primary key (channel_id, ts))`;

/** Slack's reactions of one message as the fixture changed them, or undefined when it never changed them. */
export function heldReactions(db, channel, ts) {
  const row = db.prepare('SELECT reactions_json FROM fixture_reactions WHERE channel_id=? AND ts=?').get(channel, ts);
  return row ? JSON.parse(row.reactions_json) : undefined;
}

const REACTION_ID = /^[A-Z0-9]{2,40}$/;
const REACTION_NAME = /^[\p{L}\p{M}\p{N}_+\-'.]{1,100}(?:::skin-tone-[2-6])?$/u;
const REACTION_FIELDS = new Set([
  'team_id',
  'self_id',
  'conversation_id',
  'message_ts',
  'name',
  'action',
  'request_id',
  'authorization_id',
]);

/** The fork's strict request rule: known string fields only, each in its form; `react` needs all of them. */
function validReaction(command, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  for (const [key, value] of Object.entries(input))
    if (!REACTION_FIELDS.has(key) || typeof value !== 'string') return false;
  const required = command === 'react';
  const optional = (key, ok) => (input[key] === undefined ? !required : ok(input[key]));
  return (
    REACTION_ID.test(input.team_id ?? '') &&
    REACTION_ID.test(input.self_id ?? '') &&
    REACTION_ID.test(input.conversation_id ?? '') &&
    /^\d+\.\d+$/.test(input.message_ts ?? '') &&
    optional('name', (v) => REACTION_NAME.test(v)) &&
    optional('action', (v) => v === 'add' || v === 'remove') &&
    optional('request_id', (v) => UUID.test(v)) &&
    optional('authorization_id', (v) => UUID.test(v))
  );
}

/**
 * `react` and `reaction-status` against the fixture store. Knobs:
 *   SLACRAWL_STUB_REACT=<slack code>  Slack refuses the write with that code (`ratelimited` with retry_after 30 s)
 *   SLACRAWL_STUB_REACT=lost          the write reaches Slack, then the helper dies before its answer (exit 143)
 *   SLACRAWL_STUB_REACT=stale         the write is confirmed, but the read-back fails: the mirror stays as it was
 *   SLACRAWL_STUB_REACTION_STATUS=unavailable  `reaction-status` cannot read Slack
 * `.fixture-state.json` counts the writes that reached Slack (`reacts`) and the status reads (`reactionReads`).
 */
export async function runSlackReactionFixture({ command, db, dbPath, account, env, io, emit, fail }) {
  const input = await requestFromStdin(io.stdin);
  if (!validReaction(command, input)) return fail('usage', 2);
  const key = command === 'react' ? 'react' : 'reaction_status';
  if (input.team_id !== account.team || input.self_id !== account.self) {
    emit('done', {
      [key]: command === 'react' ? { state: 'rejected', code: 'identity-mismatch' } : { state: 'unavailable' },
    });
    return 0;
  }
  const channel = input.conversation_id,
    ts = input.message_ts;
  const mirror = db
    .prepare('SELECT raw_json FROM messages WHERE channel_id=? AND ts=? AND workspace_id=?')
    .get(channel, ts, account.team);
  const mirrorRaw = mirror ? JSON.parse(mirror.raw_json) : null;
  // What Slack holds: the fixture's own record of the message, else what the store last read from Slack.
  let slack = heldReactions(db, channel, ts) ?? (mirrorRaw ? (mirrorRaw.reactions ?? []) : null);
  const writeMirror = () => {
    if (slack.length) mirrorRaw.reactions = slack;
    else delete mirrorRaw.reactions;
    // Like the fork: only raw_json.reactions changes, never updated_at.
    db.prepare('UPDATE messages SET raw_json=? WHERE channel_id=? AND ts=? AND workspace_id=?').run(
      JSON.stringify(mirrorRaw),
      channel,
      ts,
      account.team,
    );
  };
  const state = stateOf(dbPath);
  if (command === 'reaction-status') {
    state.reactionReads = (state.reactionReads ?? 0) + 1;
    saveState(dbPath, state);
    if (env.SLACRAWL_STUB_REACTION_STATUS === 'unavailable') {
      emit('done', { reaction_status: { state: 'unavailable' } });
      return 0;
    }
    if (!mirrorRaw) {
      emit('done', { reaction_status: { state: 'read', mirror: 'absent' } });
      return 0;
    }
    writeMirror();
    emit('done', { reaction_status: { state: 'read', mirror: 'fresh' } });
    return 0;
  }
  const knob = env.SLACRAWL_STUB_REACT;
  if (knob && knob !== 'lost' && knob !== 'stale') {
    emit('done', {
      react: { state: 'rejected', code: knob, ...(knob === 'ratelimited' ? { retry_after: 30 } : {}) },
    });
    return 0;
  }
  if (slack === null) {
    emit('done', { react: { state: 'rejected', code: 'message_not_found' } });
    return 0;
  }
  const self = account.self;
  const entry = slack.find((r) => r.name === input.name);
  if (input.action === 'add' && !entry?.users?.includes(self)) {
    slack = entry
      ? slack.map((r) =>
          r === entry ? { ...r, users: [...r.users, self], count: (r.count ?? r.users.length) + 1 } : r,
        )
      : [...slack, { name: input.name, users: [self], count: 1 }];
  } else if (input.action === 'remove' && entry?.users?.includes(self)) {
    slack = slack
      .map((r) =>
        r === entry ? { ...r, users: r.users.filter((u) => u !== self), count: (r.count ?? r.users.length) - 1 } : r,
      )
      .filter((r) => r.count > 0);
  }
  // already_reacted on add and no_reaction on remove change nothing and are confirmed, as the fork reports them.
  db.prepare('INSERT OR REPLACE INTO fixture_reactions(channel_id,ts,reactions_json) VALUES(?,?,?)').run(
    channel,
    ts,
    JSON.stringify(slack),
  );
  state.reacts = (state.reacts ?? 0) + 1;
  saveState(dbPath, state);
  if (knob === 'lost') return 143;
  if (knob === 'stale') {
    emit('done', { react: { state: 'confirmed', mirror: 'stale' } });
    return 0;
  }
  if (!mirrorRaw) {
    emit('done', { react: { state: 'confirmed', mirror: 'absent' } });
    return 0;
  }
  writeMirror();
  emit('done', { react: { state: 'confirmed', mirror: 'fresh' } });
  return 0;
}
