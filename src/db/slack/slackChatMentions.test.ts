import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db, MIGRATIONS, applyMigrations } from '../index';
import Database from 'better-sqlite3';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { slackAccount } from './slackAccounts';
import { getSourceConnection } from '../source/sourceAccounts';
import {
  publishSlackChatMentions,
  reconcileSlackChatMentions,
  slackChatMentionCoverage,
  slackChatMentionSequence,
} from './slackChatMentions';
import { countChatThreads, listChatThreads } from '../chat/chatThreads';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
function harness() {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000001',
      from: party('U1'),
      threadTs: '1700000000.000001',
      replyCount: 1,
    }),
  ]);
  const record = h.record('message:C1:1700000000.000001'),
    a = slackAccount(db, h.account)!;
  return {
    ...h,
    record,
    accountRef: { id: h.account, key: 'unused', generation: getSourceConnection(db, h.account).generation },
    epoch: a.epoch,
    scope: { sources: ['slack'] as const, accountIds: [h.account] },
  };
}
it('stamps upgrade/fresh migration without revising source inputs and enforces cascades and masks', () => {
  const old = new Database(':memory:');
  old.pragma('foreign_keys=ON');
  applyMigrations(
    old,
    MIGRATIONS.filter((m) => m.version <= 64),
  );
  expect(applyMigrations(old, MIGRATIONS)).toEqual([
    65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93,
    94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117,
    118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131,
  ]);
  expect(old.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  old.close();
  const h = harness(),
    before = db.prepare('SELECT * FROM source_records').all();
  publishSlackChatMentions(
    db,
    h.accountRef,
    h.epoch,
    [{ nativeKey: h.record.native_key, inputHash: h.record.input_hash, mask: 7 }],
    1,
  );
  expect(db.prepare('SELECT * FROM source_records').all()).toEqual(before);
  expect(() =>
    publishSlackChatMentions(
      db,
      h.accountRef,
      h.epoch,
      [{ nativeKey: h.record.native_key, inputHash: h.record.input_hash, mask: 8 }],
      1,
    ),
  ).toThrow('invalid-chat-mention-mask');
  db.prepare('DELETE FROM source_records WHERE id=?').run(h.record.id);
  expect(db.prepare('SELECT count(*) FROM slack_chat_mentions').pluck().get()).toBe(0);
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(h.account);
  expect(db.prepare('SELECT count(*) FROM slack_chat_mention_progress').pluck().get()).toBe(0);
});
it('distinguishes unknown, known zero, positive, stale input and retained known evidence', () => {
  const h = harness(),
    scope = { sources: ['slack'] as ['slack'], accountIds: [h.account] };
  expect(slackChatMentionCoverage(db, h.account).unknown).toBe(1);
  expect(countChatThreads(db, { scope })).toBe(0);
  const fact = { nativeKey: h.record.native_key, inputHash: h.record.input_hash, mask: 1 };
  publishSlackChatMentions(db, h.accountRef, h.epoch, [{ ...fact, inputHash: 'helper-ahead' }], 1);
  expect(slackChatMentionCoverage(db, h.account).unknown).toBe(1);
  publishSlackChatMentions(db, h.accountRef, h.epoch, [{ ...fact, mask: 0 }], 1);
  expect(slackChatMentionCoverage(db, h.account).unknown).toBe(0);
  expect(countChatThreads(db, { scope })).toBe(0);
  publishSlackChatMentions(db, h.accountRef, h.epoch, [fact], 1);
  expect(countChatThreads(db, { scope })).toBe(1);
  const seq = slackChatMentionSequence(db, h.account);
  publishSlackChatMentions(db, h.accountRef, h.epoch, [fact], 2);
  expect(slackChatMentionSequence(db, h.account)).toBe(seq);
  db.prepare("UPDATE source_connections SET enabled=0,phase='idle' WHERE account_id=?").run(h.account);
  expect(countChatThreads(db, { scope })).toBe(1);
  expect(() => publishSlackChatMentions(db, h.accountRef, h.epoch, [fact], 2)).toThrow('stale-slack-request');
  db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(h.record.id);
  expect(countChatThreads(db, { scope })).toBe(0);
  expect(listChatThreads(db, { scope }).mentionCoverage[0]?.unknown).toBe(1);
});
it('uses live held replies when a previously imported parent still has zero provider replies', () => {
  const h = slackHarness([catalogEntry('C1', 'channel'), catalogEntry('C2', 'channel')], db);
  const root = '1700000000.000001',
    reply = '1700000000.000002';
  h.send([slackMessage({ conversation: 'C1', ts: root, from: party('U1'), mentionsSelf: true })]);
  const scope = { sources: ['slack'] as ['slack'], accountIds: [h.account] };
  expect(countChatThreads(db, { scope })).toBe(0);
  h.send([slackMessage({ conversation: 'C2', ts: reply, from: party('U2'), threadTs: root })]);
  expect(countChatThreads(db, { scope })).toBe(0); // The same timestamp in another channel is not ancestry.
  h.send([slackMessage({ conversation: 'C1', ts: reply, from: party('U2'), threadTs: root, system: true })]);
  expect(countChatThreads(db, { scope })).toBe(0);
  h.send([slackMessage({ conversation: 'C1', ts: reply, from: party('U2'), threadTs: root })]);
  expect(countChatThreads(db, { scope })).toBe(1);
  expect(listChatThreads(db, { scope }).items[0]).toMatchObject({ parentId: root, replies: 1 });
  const record = h.record(`message:C1:${root}`),
    replyRecord = h.record(`message:C1:${reply}`);
  const accountRef = { id: h.account, key: 'unused', generation: getSourceConnection(db, h.account).generation },
    epoch = slackAccount(db, h.account)!.epoch;
  publishSlackChatMentions(
    db,
    accountRef,
    epoch,
    [{ nativeKey: replyRecord.native_key, inputHash: replyRecord.input_hash, mask: 0 }],
    1,
  );
  expect(slackChatMentionCoverage(db, h.account).unknown).toBe(2); // C1 parent plus C2 reply.
  db.prepare('UPDATE slack_messages SET mentions_self=0 WHERE record_id=?').run(record.id);
  for (const mask of [1, 2, 4]) {
    publishSlackChatMentions(
      db,
      accountRef,
      epoch,
      [{ nativeKey: record.native_key, inputHash: record.input_hash, mask }],
      1,
    );
    expect(countChatThreads(db, { scope })).toBe(1);
  }
  expect(listChatThreads(db, { scope }).total).toBe(1);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(replyRecord.id);
  expect(countChatThreads(db, { scope })).toBe(0);
  expect(slackChatMentionCoverage(db, h.account).unknown).toBe(1);
});
it('repairs a bounded legacy page, resumes keyset progress and records terminal unresolved coverage atomically', () => {
  const h = harness();
  h.send(
    Array.from({ length: 105 }, (_, i) =>
      slackMessage({
        conversation: 'C1',
        ts: `1700000001.${String(i).padStart(6, '0')}`,
        from: party('U1'),
        threadTs: '1700000000.000001',
      }),
    ),
  );
  const seen: string[] = [];
  const acquire = (target: import('./slackChatMentions').SlackChatMentionTarget) => {
    seen.push(target.id);
    return target.id === h.record.id ? { nativeKey: target.native_key, inputHash: target.input_hash, mask: 2 } : null;
  };
  expect(reconcileSlackChatMentions(db, h.accountRef, h.epoch, 'fixed', acquire, 1)).toBe(50);
  expect(reconcileSlackChatMentions(db, h.accountRef, h.epoch, 'busy-new-signature', acquire, 1)).toBe(50);
  expect(reconcileSlackChatMentions(db, h.accountRef, h.epoch, 'fixed', acquire, 1)).toBe(6);
  expect(new Set(seen).size).toBe(106);
  expect(reconcileSlackChatMentions(db, h.accountRef, h.epoch, 'fixed', acquire, 1)).toBe(0);
  expect(slackChatMentionCoverage(db, h.account)).toMatchObject({ unknown: 105, pending: false });
  const before = db.prepare('SELECT * FROM slack_chat_mention_progress').all();
  expect(() =>
    reconcileSlackChatMentions(
      db,
      h.accountRef,
      h.epoch,
      'changed',
      () => {
        throw Error('interrupted');
      },
      1,
    ),
  ).toThrow('interrupted');
  expect(db.prepare('SELECT * FROM slack_chat_mention_progress').all()).toEqual(before);
  expect(() => reconcileSlackChatMentions(db, h.accountRef, 'other', 'changed', acquire, 1)).toThrow(
    'stale-slack-request',
  );
});
