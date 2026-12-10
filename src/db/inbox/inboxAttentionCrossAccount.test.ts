import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { stepContactProjection, contactProjectionStatus, CONTACT_TARGET } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { attentionParams, inboxAttentionCounts, recordAttention } from './inboxAttention';
import { listInboxSource } from '../source/sourceInspection';
import { setDefaultLevels } from '../contacts/contactGroups';
import { createContact } from '../contacts/contactShares';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
  setDefaultLevels(db, { unknown: 'usual' }, 1);
});
afterEach(() => db.close());

const sender = 'person@example.test';
async function projectContacts(): Promise<void> {
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw new Error('contact projection did not settle');
}

it('invalidates a selected account when another account changes its sender kind or eligibility', async () => {
  const gmail = (key: string, timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      accountKey: 'me@example.test',
      edit: (p) => {
        if (p.source === 'gmail') {
          p.timestamp = timestamp;
          p.participants = [{ role: 'sender', kind: 'email', value: sender }];
        }
      },
    });
  const mail = (key: string) =>
    seedRecord(db, 'apple-mail', key, {
      accountKey: 'local-mail',
      edit: (p) => {
        if (p.source === 'apple-mail') p.participants = [{ role: 'sender', kind: 'email', value: sender }];
      },
    });
  const first = gmail('selected-older', 1);
  gmail('selected-newer', 2);
  for (let i = 0; i < 17; i++) mail(`other-${i}`);
  await projectContacts();
  createContact(db, { name: 'Known sender', identities: [{ kind: 'email', value: sender, placement: 'move' }] }, 3);

  // By priority with no Always fact: the featured messages are Caught up.
  const request = {
    source: 'gmail' as const,
    accountId: first.account_id,
    mode: 'prioritized' as const,
    bucket: 'caught-up' as const,
    limit: 1,
  };
  const initial = listInboxSource(db, request);
  expect(initial.rows).toHaveLength(1);
  expect(initial.nextCursor).not.toBeNull();
  const initialCounts = inboxAttentionCounts(db, { source: 'gmail', accountId: first.account_id });
  expect(initialCounts).toMatchObject([{ count: 0, caughtUp: 2, muted: 0 }]);
  expect(recordAttention(db, 'gmail', first.id)?.reasons[0]).toMatchObject({ type: 'sender', level: 'priorities' });
  const policyBefore = db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get();
  const selectedRevision = db
    .prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?')
    .pluck()
    .get(first.account_id);

  // The source projector publishes this party before its later clustering pass.
  // This is the twentieth eligible sender-only record across both accounts.
  const twentieth = mail('other-17');
  db.prepare(
    `INSERT INTO source_participant_identifiers
  (record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation,identity_kind,identity_value)
  VALUES(?,0,'sender','email',?,?,'personal',1,0,'email',?)`,
  ).run(twentieth.id, sender, sender, sender);
  expect(db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get()).toBe(policyBefore);
  expect(
    db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(first.account_id),
  ).toBe(selectedRevision);
  expect(recordAttention(db, 'gmail', first.id)?.reasons[0]).toMatchObject({ type: 'sender', level: 'never' });
  const changedCounts = inboxAttentionCounts(db, { source: 'gmail', accountId: first.account_id });
  expect(changedCounts).toMatchObject([{ count: 0, caughtUp: 0, muted: 2 }]);
  expect(changedCounts[0]?.generation).not.toBe(initialCounts[0]?.generation);
  expect(() => listInboxSource(db, { ...request, cursor: initial.nextCursor! })).toThrow();

  const mutedRequest = { ...request, bucket: 'muted' as const };
  const muted = listInboxSource(db, mutedRequest);
  expect(muted.rows).toHaveLength(1);
  expect(muted.nextCursor).not.toBeNull();
  const ownBefore = attentionParams(db).attentionOwn;
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(twentieth.account_id);
  expect(attentionParams(db).attentionOwn).toBe(ownBefore);
  expect(recordAttention(db, 'gmail', first.id)?.reasons[0]).toMatchObject({ type: 'sender', level: 'priorities' });
  const restoredCounts = inboxAttentionCounts(db, { source: 'gmail', accountId: first.account_id });
  expect(restoredCounts).toMatchObject([{ count: 0, caughtUp: 2, muted: 0 }]);
  expect(restoredCounts[0]?.generation).not.toBe(changedCounts[0]?.generation);
  expect(() => listInboxSource(db, { ...mutedRequest, cursor: muted.nextCursor! })).toThrow();
});

// prioritized-attention-by-turn Review focus 2: a reply clears its own account's conversation only.
it('a reply in one account does not clear the same thread id in another account', async () => {
  setDefaultLevels(db, { unknown: 'forward' }, 1);
  const mail = (key: string, accountKey: string, from: string, to: string, labels: string[], timestamp: number) =>
    seedRecord(db, 'gmail', key, {
      accountKey,
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.timestamp = timestamp;
        p.threadId = 'shared-thread';
        p.labels = labels;
        p.participants = [
          { role: 'sender', kind: 'email', value: from },
          { role: 'to', kind: 'email', value: to },
        ];
      },
    });
  const first = mail('first-in', 'first@example.test', sender, 'first@example.test', ['INBOX'], 10);
  mail('first-sent', 'first@example.test', 'first@example.test', sender, ['SENT'], 20);
  const second = mail('second-in', 'second@example.test', sender, 'second@example.test', ['INBOX'], 10);
  await projectContacts();
  const bucket = (accountId: string, b: 'attention' | 'caught-up' | 'muted') =>
    listInboxSource(db, { source: 'gmail', accountId, mode: 'prioritized', bucket: b, limit: 50 }).rows.map(
      (row) => row.id,
    );
  expect(bucket(first.account_id, 'attention')).toEqual([]);
  expect(bucket(first.account_id, 'caught-up')).toEqual([first.id]);
  expect(bucket(second.account_id, 'attention')).toEqual([second.id]);
  expect(bucket(second.account_id, 'caught-up')).toEqual([]);
  expect(inboxAttentionCounts(db, { source: 'gmail', accountId: second.account_id })).toMatchObject([
    { count: 1, caughtUp: 0, muted: 0 },
  ]);
});

it('tracks a non-Inbox account even when the own-address set stays the same', () => {
  const first = seedRecord(db, 'gmail', 'page-one');
  seedRecord(db, 'gmail', 'page-two');
  seedRecord(db, 'google-calendar', 'existing', { accountKey: 'calendar@example.test' });
  const request = {
    source: 'gmail' as const,
    accountId: first.account_id,
    mode: 'prioritized' as const,
    bucket: 'caught-up' as const,
    limit: 1,
  };
  const page = listInboxSource(db, request);
  expect(page.nextCursor).not.toBeNull();
  const ownBefore = attentionParams(db).attentionOwn;
  const selectedRevision = db
    .prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?')
    .pluck()
    .get(first.account_id);
  const generation = inboxAttentionCounts(db, { source: 'gmail', accountId: first.account_id })[0]?.generation;
  seedRecord(db, 'google-calendar', 'additional', { accountKey: 'calendar@example.test' });
  expect(attentionParams(db).attentionOwn).toBe(ownBefore);
  expect(
    db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(first.account_id),
  ).toBe(selectedRevision);
  expect(inboxAttentionCounts(db, { source: 'gmail', accountId: first.account_id })[0]?.generation).not.toBe(
    generation,
  );
  expect(() => listInboxSource(db, { ...request, cursor: page.nextCursor! })).toThrow();
});
