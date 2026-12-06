import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { setSourceEnabled } from '../source/sourceAccounts';
import { activateWhatsapp, createPairingStore } from './whatsappAccounts';
import {
  publishWhatsappStarred,
  whatsappStarredFact,
  whatsappStarredKnown,
  whatsappStarredSignature,
} from './whatsappStarred';

let db: Db;
let account: { id: string; generation: number };
let epoch: string;

beforeEach(() => {
  db = open(':memory:');
  const store = createPairingStore(db, 1);
  account = activateWhatsapp(db, {
    e164: '+14155552699',
    storeId: store.store_id,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  epoch = store.store_epoch;
});
afterEach(() => db.close());

const rows = () =>
  db.prepare('SELECT chat_jid,msg_id,starred_at FROM whatsapp_starred_messages ORDER BY chat_jid,msg_id').all();
const revision = () =>
  db
    .prepare('SELECT coalesce(max(revision),0) FROM inbox_attention_accounts WHERE account_id=?')
    .pluck()
    .get(account.id);
const acquiredAt = () =>
  db.prepare('SELECT acquired_at FROM whatsapp_starred_state WHERE account_id=?').pluck().get(account.id);
const totalChanges = () => db.prepare('SELECT total_changes()').pluck().get();
const publish = (
  facts: Array<[string, string, number]>,
  over: Partial<Parameters<typeof publishWhatsappStarred>[1]> = {},
) =>
  publishWhatsappStarred(db, {
    accountId: account.id,
    generation: account.generation,
    storeEpoch: epoch,
    rows: facts.map(([chatJid, msgId, starredAt]) => ({ chatJid, msgId, starredAt })),
    now: 10,
    ...over,
  });

it('replaces the set completely and marks stars known', () => {
  expect(whatsappStarredKnown(db, account.id)).toBe(false);
  expect(
    publish([
      ['c1', 'm1', 1000],
      ['c1', 'm2', 2000],
    ]),
  ).toBe('published');
  expect(whatsappStarredKnown(db, account.id)).toBe(true);
  expect(
    publish([
      ['c1', 'm2', 2500],
      ['c2', 'm3', 3000],
    ]),
  ).toBe('published');
  expect(rows()).toEqual([
    { chat_jid: 'c1', msg_id: 'm2', starred_at: 2500 },
    { chat_jid: 'c2', msg_id: 'm3', starred_at: 3000 },
  ]);
  expect(publish([])).toBe('published'); // a complete walk with no stars: known, none
  expect(rows()).toEqual([]);
  expect(whatsappStarredKnown(db, account.id)).toBe(true);
});

// Value: protects=an unchanged WhatsApp check leaves every Inbox generation alone; fails_when=publish deletes and re-inserts the set or rewrites acquired_at each time; why_new=Review Focus 2; seam=none
it('an identical second publish writes nothing and leaves the account revision unchanged', () => {
  publish([
    ['c1', 'm1', 1000],
    ['c2', 'm2', 2000],
  ]);
  const [before, signature, changes] = [revision(), whatsappStarredSignature(db, account.id), totalChanges()];
  expect(
    publish(
      [
        ['c2', 'm2', 2000],
        ['c1', 'm1', 1000],
      ],
      { now: 99 },
    ),
  ).toBe('published');
  expect(totalChanges()).toBe(changes); // no row written, no trigger fired
  expect(revision()).toBe(before);
  expect(acquiredAt()).toBe(10);
  expect(whatsappStarredSignature(db, account.id)).toBe(signature);
  publish([
    ['c1', 'm1', 1001],
    ['c2', 'm2', 2000],
  ]);
  expect(revision()).toBeGreaterThan(before as number);
  expect(whatsappStarredSignature(db, account.id)).not.toBe(signature);
});

it('the signature changes when stars become known, even with none', () => {
  const unknown = whatsappStarredSignature(db, account.id);
  publish([]);
  expect(whatsappStarredSignature(db, account.id)).not.toBe(unknown);
});

it('refuses a stale generation, another store epoch, an aborted walk and a disabled account, writing nothing', () => {
  publish([['c1', 'm1', 1000]]);
  const signature = whatsappStarredSignature(db, account.id);
  const changes = totalChanges();
  expect(publish([], { generation: account.generation + 1 })).toBe('stale-whatsapp-request');
  expect(publish([], { storeEpoch: 'other' })).toBe('stale-whatsapp-request');
  expect(publish([], { aborted: true })).toBe('stale-whatsapp-request');
  expect(totalChanges()).toBe(changes);
  setSourceEnabled(db, account.id, false); // a retained Disconnect keeps the facts
  expect(publish([])).toBe('stale-whatsapp-request');
  expect(whatsappStarredSignature(db, account.id)).toBe(signature);
  expect(rows()).toHaveLength(1);
  expect(whatsappStarredKnown(db, account.id)).toBe(true);
});

// wacli stores starred_at in Unix seconds, like messages.ts; Brief keeps milliseconds.
it('converts a wacli starred row to a fact in milliseconds', () => {
  const fact = whatsappStarredFact({ chat_jid: 'c1', msg_id: 'm1', starred_at: 1_791_000_000 });
  expect(fact).toEqual({ chatJid: 'c1', msgId: 'm1', starredAt: 1_791_000_000_000 });
  expect(new Date(fact!.starredAt).toISOString()).toBe('2026-10-03T04:00:00.000Z');
});

it('refuses a malformed wacli starred row instead of guessing', () => {
  for (const starred_at of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
    expect(whatsappStarredFact({ chat_jid: 'c1', msg_id: 'm1', starred_at })).toBeNull();
  expect(whatsappStarredFact({ chat_jid: '', msg_id: 'm1', starred_at: 1 })).toBeNull();
  expect(whatsappStarredFact({ chat_jid: 'c1', msg_id: '', starred_at: 1 })).toBeNull();
});

it('cascades with the account', () => {
  publish([['c1', 'm1', 1000]]);
  db.prepare('DELETE FROM source_accounts WHERE id=?').run(account.id);
  expect(rows()).toEqual([]);
  expect(db.prepare('SELECT count(*) FROM whatsapp_starred_state').pluck().get()).toBe(0);
});
