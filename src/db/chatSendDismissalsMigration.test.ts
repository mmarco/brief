import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, open, ProfileTooNewError, readProfileVersion, type Db } from './index';
import { openAt } from './testing/openAt';
import { activateAccount } from './source/sourceRepositoryHelpers';

/** Migration 131 (messaging-polish D9): sends from before the update never show in a conversation. */
let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-send-dismissals-'));
  path = join(root, 'isolated.sqlite');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fillSendStores(db: Db): void {
  const account = activateAccount(db, 'whatsapp', 'me@s.whatsapp.net', null, 'unavailable').account.id;
  db.prepare(
    `INSERT INTO whatsapp_send_batches
       (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,created_at)
     VALUES('wa-batch',?,'wa-draft',1,'send','me@s.whatsapp.net',1,'binding','peer@s.whatsapp.net','{}',1)`,
  ).run(account);
  const waPart = db.prepare(
    `INSERT INTO whatsapp_send_operations
       (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
     VALUES(?,'wa-batch',?,'text','digest','{}',?,1,1)`,
  );
  waPart.run('wa-sent', 0, 'sent');
  waPart.run('wa-uncertain', 1, 'uncertain');
  db.prepare(
    `INSERT INTO imessage_send_batches
       (id,account_id,draft_id,draft_revision,account_generation,store_identity,snapshot_json,snapshot_digest,body_digest,created_at)
     VALUES('im-batch',?,'im-draft',1,1,'store','{}','digest','digest',1)`,
  ).run(account);
  db.prepare(
    `INSERT INTO imessage_send_parts (id,batch_id,part_index,kind,part_json,state,created_at,updated_at)
     VALUES('im-failed','im-batch',0,'text','{}','failed-before-dispatch',1,1)`,
  ).run();
  db.prepare(
    `INSERT INTO slack_send_attempts
       (id,account_id,team_id,self_id,generation,draft_id,draft_revision,conversation_id,body,payload,payload_digest,
        client_message_id,state,created_at,updated_at)
     VALUES('sl-attempt',?,'T1','U1',1,'sl-draft',1,'C1','Hello','{}','digest','client-1','acknowledged',1,1)`,
  ).run(account);
  db.prepare(
    `INSERT INTO teams_attempts (account_id,id,operation,digest,state,updated_at)
     VALUES(?,'teams-attempt','send','digest','pending',1)`,
  ).run(account);
}

it('existing WhatsApp, iMessage and Slack send parts get upgrade rows; Teams sends get none', () => {
  const old = openAt(path, 130);
  fillSendStores(old);
  old.close();
  const applied: number[] = [];
  const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
  try {
    expect(applied).toEqual([131, 132]);
    expect(
      db.prepare('SELECT source, operation_id, reason FROM chat_send_dismissals ORDER BY source, operation_id').all(),
    ).toEqual([
      { source: 'imessage', operation_id: 'im-failed', reason: 'upgrade' },
      { source: 'slack', operation_id: 'sl-attempt', reason: 'upgrade' },
      { source: 'whatsapp', operation_id: 'wa-sent', reason: 'upgrade' },
      { source: 'whatsapp', operation_id: 'wa-uncertain', reason: 'upgrade' },
    ]);
    // Dismissal is local to Brief: every send record stays as it was.
    expect(db.prepare('SELECT COUNT(*) FROM whatsapp_send_operations').pluck().get()).toBe(2);
    expect(db.prepare('SELECT COUNT(*) FROM imessage_send_parts').pluck().get()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) FROM slack_send_attempts').pluck().get()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) FROM teams_attempts').pluck().get()).toBe(1);
  } finally {
    db.close();
  }
});

/** One settled and some held sends in each store a conversation reads; held work never left Brief. */
function fillSettledAndHeld(db: Db): void {
  const account = activateAccount(db, 'whatsapp', 'me@s.whatsapp.net', null, 'unavailable').account.id;
  const waBatch = db.prepare(
    `INSERT INTO whatsapp_send_batches
       (id,account_id,draft_id,draft_revision,action,account_jid,account_generation,store_binding,target_jid,snapshot_json,created_at)
     VALUES(?,?,?,1,'send','me@s.whatsapp.net',1,'binding','peer@s.whatsapp.net','{}',1)`,
  );
  const waPart = db.prepare(
    `INSERT INTO whatsapp_send_operations
       (id,batch_id,part_index,kind,request_digest,part_json,state,created_at,updated_at)
     VALUES(?,?,?,'text','digest','{}',?,1,1)`,
  );
  waBatch.run('wa-settled', account, 'wa-d1');
  waPart.run('wa-settled-sent', 'wa-settled', 0, 'sent');
  waPart.run('wa-settled-cancelled', 'wa-settled', 1, 'cancelled');
  waBatch.run('wa-waiting', account, 'wa-d2');
  waPart.run('wa-waiting-uncertain', 'wa-waiting', 0, 'uncertain');
  waPart.run('wa-waiting-file', 'wa-waiting', 1, 'waiting');
  waBatch.run('wa-prepared', account, 'wa-d3');
  waPart.run('wa-prepared-text', 'wa-prepared', 0, 'prepared');

  const imBatch = db.prepare(
    `INSERT INTO imessage_send_batches
       (id,account_id,draft_id,draft_revision,account_generation,store_identity,snapshot_json,snapshot_digest,body_digest,created_at)
     VALUES(?,?,?,1,1,'store','{}','digest','digest',1)`,
  );
  const imPart = db.prepare(
    `INSERT INTO imessage_send_parts (id,batch_id,part_index,predecessor_id,kind,part_json,state,error_code,created_at,updated_at)
     VALUES(?,?,?,?,'text','{}',?,?,1,1)`,
  );
  imBatch.run('im-settled', account, 'im-d1');
  imPart.run('im-settled-failed', 'im-settled', 0, null, 'failed-before-dispatch', 'imessage-send-preflight-failed');
  imPart.run('im-settled-uncertain', 'im-settled', 1, null, 'uncertain', 'interrupted');
  imBatch.run('im-prepared', account, 'im-d2');
  imPart.run('im-prepared-sent', 'im-prepared', 0, null, 'accepted', null);
  imPart.run('im-prepared-file', 'im-prepared', 1, null, 'prepared', null);
  // A part Messages refused before it ran: its recovery is Send remaining.
  imBatch.run('im-denied', account, 'im-d3');
  imPart.run('im-denied-part', 'im-denied', 0, null, 'failed-before-dispatch', 'imessage-automation-denied');
  // A refused part that a later part replaced is settled.
  imBatch.run('im-denied-retried', account, 'im-d4');
  imPart.run('im-retried-old', 'im-denied-retried', 0, null, 'failed-before-dispatch', 'imessage-automation-denied');
  imPart.run('im-retried-new', 'im-denied-retried', 0, 'im-retried-old', 'accepted', null);

  const slack = db.prepare(
    `INSERT INTO slack_send_attempts
       (id,account_id,team_id,self_id,generation,draft_id,draft_revision,conversation_id,body,payload,payload_digest,
        client_message_id,state,created_at,updated_at)
     VALUES(?,?,'T1','U1',1,?,1,'C1','Hello','{}','digest',?,?,1,1)`,
  );
  slack.run('sl-settled', account, 'sl-d1', 'client-1', 'rejected');
  slack.run('sl-waiting', account, 'sl-d2', 'client-2', 'waiting');
  slack.run('sl-prepared', account, 'sl-d3', 'client-3', 'prepared');
}

it('a batch with work that never left Brief gets no upgrade rows, so it shows with its controls', () => {
  const old = openAt(path, 130);
  fillSettledAndHeld(old);
  old.close();
  const db = open(path);
  try {
    expect(db.prepare('SELECT operation_id FROM chat_send_dismissals ORDER BY operation_id').pluck().all()).toEqual([
      'im-retried-new',
      'im-retried-old',
      'im-settled-failed',
      'im-settled-uncertain',
      'sl-settled',
      'wa-settled-cancelled',
      'wa-settled-sent',
    ]);
  } finally {
    db.close();
  }
});

it('the migration stamps its own version', () => {
  const migration = MIGRATIONS.find((m) => m.version === 131);
  expect(migration?.name).toBe('131_chat_send_dismissals');
  expect(migration?.foreignKeysOff).toBeUndefined();
  expect(migration?.sql).toMatch(/INSERT INTO schema_migrations\(version,applied_at\) VALUES\(131,/);
  openAt(path, 130).close();
  const db = open(path);
  try {
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=131').pluck().get()).toBe(131);
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,1)').run(LATEST_SCHEMA_VERSION + 1);
  } finally {
    db.close();
  }
  // A newer profile is refused as usual.
  expect(() => open(path)).toThrow(ProfileTooNewError);
});
