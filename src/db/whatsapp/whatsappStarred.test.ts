import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setSourceEnabled } from '../source/sourceAccounts';
import { activateWhatsapp, whatsappStoreFor } from './whatsappAccounts';
import {
  observeWhatsappStars,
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
  account = activateWhatsapp(db, {
    e164: '+14155552699',
    rebind: true,
    ownJid: '14155552699@s.whatsapp.net',
    lowerBound: 0,
    now: 1,
  });
  const store = whatsappStoreFor(db, account.id)!;
  epoch = store.epoch;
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

// The source gives starred_at in Unix seconds, like messages.ts; Brief keeps milliseconds.
it('converts a starred row to a fact in milliseconds', () => {
  const fact = whatsappStarredFact({ chat_jid: 'c1', msg_id: 'm1', starred_at: 1_791_000_000 });
  expect(fact).toEqual({ chatJid: 'c1', msgId: 'm1', starredAt: 1_791_000_000_000 });
  expect(new Date(fact!.starredAt).toISOString()).toBe('2026-10-03T04:00:00.000Z');
});

it('refuses a malformed starred row instead of guessing', () => {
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

const observe = (
  observed: Array<[string, string, boolean]>,
  over: Partial<Parameters<typeof observeWhatsappStars>[1]> = {},
) =>
  observeWhatsappStars(db, {
    accountId: account.id,
    generation: account.generation,
    storeEpoch: epoch,
    observed: observed.map(([chatJid, msgId, starred]) => ({ chatJid, msgId, starred })),
    now: 20,
    ...over,
  });

// Value: protects=the browser path's stars (WhatsApp Web shows a star only on a message that a read brought);
// fails_when=an observation of some messages deletes the stars of messages it did not read, or rewrites an unchanged
// star; why_new=owner decision 2026-12-07 (stars on the browser path); seam=none
it('an observation changes only the messages it read, keeps the first star time and marks stars known', () => {
  publish([['c2', 'm9', 1000]]);
  db.prepare('DELETE FROM whatsapp_starred_state').run();
  expect(whatsappStarredKnown(db, account.id)).toBe(false);
  expect(
    observe([
      ['c1', 'm1', true],
      ['c1', 'm2', false],
    ]),
  ).toBe('published');
  expect(whatsappStarredKnown(db, account.id)).toBe(true);
  expect(rows()).toEqual([
    { chat_jid: 'c1', msg_id: 'm1', starred_at: 20 },
    { chat_jid: 'c2', msg_id: 'm9', starred_at: 1000 },
  ]);
  const before = totalChanges();
  const rev = revision();
  expect(observe([['c1', 'm1', true]], { now: 30 })).toBe('published');
  expect(totalChanges()).toBe(before);
  expect(revision()).toBe(rev);
  expect(
    observe([
      ['c1', 'm1', false],
      ['c2', 'm9', false],
      ['c1', 'm2', true],
    ]),
  ).toBe('published');
  expect(rows()).toEqual([{ chat_jid: 'c1', msg_id: 'm2', starred_at: 20 }]);
});

it('an observation of no message writes nothing, and a stale one is refused', () => {
  expect(observe([])).toBe('published');
  expect(whatsappStarredKnown(db, account.id)).toBe(false);
  expect(observe([['c1', 'm1', true]], { generation: account.generation + 1 })).toBe('stale-whatsapp-request');
  expect(observe([['c1', 'm1', true]], { aborted: true })).toBe('stale-whatsapp-request');
  setSourceEnabled(db, account.id, false);
  expect(observe([['c1', 'm1', true]])).toBe('stale-whatsapp-request');
  expect(rows()).toEqual([]);
});

// Value: protects=stars read from the chat list's loaded messages touch only messages that Brief holds;
// fails_when=a list star inserts a star for a message that Brief never imported; why_new=coordinator 2026-12-07
// (quiet-chat stars); seam=none
it('a held-only observation changes the stars of held messages only', () => {
  seedRecord(db, 'whatsapp', 'held-1', { accountId: account.id });
  const chatJid = '14155552671@s.whatsapp.net';
  const listed = (msgId: string, starred: boolean) => ({ chatJid, msgId, starred, heldOnly: true });
  const apply = (observed: Array<ReturnType<typeof listed>>) =>
    observeWhatsappStars(db, {
      accountId: account.id,
      generation: account.generation,
      storeEpoch: epoch,
      observed,
      now: 20,
    });
  expect(apply([listed('held-1', true), listed('never-held', true)])).toBe('published');
  expect(rows()).toEqual([{ chat_jid: chatJid, msg_id: 'held-1', starred_at: 20 }]);
  expect(apply([listed('held-1', false)])).toBe('published');
  expect(rows()).toEqual([]);
  // An observation of no held message marks nothing known.
  db.prepare('DELETE FROM whatsapp_starred_state').run();
  expect(apply([listed('never-held', true)])).toBe('published');
  expect(whatsappStarredKnown(db, account.id)).toBe(false);
});
