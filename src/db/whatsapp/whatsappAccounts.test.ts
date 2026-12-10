import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';
import {
  activateWhatsapp,
  captureWhatsappOwnLid,
  boundWhatsappAccountIds,
  chatCoverage,
  enabledWhatsappAccounts,
  finishWhatsappWalk,
  forgetWhatsappStore,
  setChatCoverage,
  whatsappAccountCoverage,
  whatsappAccountKey,
  whatsappAccounts,
  whatsappHistorySummary,
  whatsappStoreFor,
  HISTORY_BACKOFF_MS,
} from './whatsappAccounts';

/** A binding of an earlier version that WhatsApp logged out (the producer went with its helper; task 17.12 drops the state). */
const markLoggedOut = (db: Database.Database, accountId: string, storeEpoch: string): void => {
  db.prepare("UPDATE whatsapp_stores SET link_state='logged-out' WHERE account_id=? AND epoch=?").run(
    accountId,
    storeEpoch,
  );
};

const NOW = 1_790_000_000_000;
/** A sign-in that makes a new binding, as a first sign-in on the browser path does. */
const pair = (db: ReturnType<typeof open>, e164: string, now = NOW) => {
  const account = activateWhatsapp(db, {
    e164,
    rebind: true,
    ownJid: `${e164.slice(1)}@s.whatsapp.net`,
    lowerBound: NOW - 365 * 86_400_000,
    now,
  });
  return { account, store: whatsappStoreFor(db, account.id)! };
};

describe('WhatsApp accounts', () => {
  it('keys an account by its E.164 number and refuses anything else', () => {
    expect(whatsappAccountKey('+14155552671')).toBe('whatsapp:+14155552671');
    expect(() => whatsappAccountKey('14155552671')).toThrow('invalid-whatsapp-number');
  });

  it('captures only an exact linked own LID for the current account, generation and binding epoch', () => {
    const db = open(':memory:');
    try {
      const { account, store } = pair(db, '+14155552671');
      const ownJid = '14155552671@s.whatsapp.net';
      const input = {
        accountId: account.id,
        accountGeneration: account.generation,
        storeBinding: store.epoch,
        accountJid: ownJid,
      };
      expect(captureWhatsappOwnLid(db, { ...input, linkedLid: 'owned@lid' })).toBe(false);
      expect(whatsappStoreFor(db, account.id)?.own_lid).toBeNull();
      expect(captureWhatsappOwnLid(db, { ...input, linkedLid: '9988776655@lid' })).toBe(true);
      expect(whatsappStoreFor(db, account.id)?.own_lid).toBe('9988776655@lid');
      expect(captureWhatsappOwnLid(db, { ...input, linkedLid: '9988776655@lid' })).toBe(true);
      expect(captureWhatsappOwnLid(db, { ...input, linkedLid: '1122334455@lid' })).toBe(false);
      expect(captureWhatsappOwnLid(db, { ...input, storeBinding: 'other', linkedLid: '9988776655@lid' })).toBe(false);
      expect(
        captureWhatsappOwnLid(db, { ...input, accountGeneration: account.generation + 1, linkedLid: '9988776655@lid' }),
      ).toBe(false);
      expect(
        captureWhatsappOwnLid(db, { ...input, accountJid: '14155552672@s.whatsapp.net', linkedLid: '9988776655@lid' }),
      ).toBe(false);
      expect(captureWhatsappOwnLid(db, { ...input, linkedLid: '9988776655:1@lid' })).toBe(false);
    } finally {
      db.close();
    }
  });

  it('rejects nonnumeric own LID metadata during initial activation', () => {
    const db = open(':memory:');
    try {
      const input = {
        e164: '+14155552671',
        rebind: true,
        ownJid: '14155552671@s.whatsapp.net',
        lowerBound: NOW - 365 * 86_400_000,
        now: NOW,
      };
      expect(() => activateWhatsapp(db, { ...input, ownLid: 'owned@lid' })).toThrow('whatsapp-own-lid-conflict');
      const account = activateWhatsapp(db, { ...input, ownLid: '9988776655@lid' });
      expect(whatsappStoreFor(db, account.id)?.own_lid).toBe('9988776655@lid');
    } finally {
      db.close();
    }
  });

  it('runs two numbers side by side: activating one never disables the other', () => {
    const db = open(':memory:');
    try {
      const a = pair(db, '+14155552671').account;
      const b = pair(db, '+14155552672').account;
      expect(enabledWhatsappAccounts(db).map((x) => x.account_key)).toEqual([
        'whatsapp:+14155552671',
        'whatsapp:+14155552672',
      ]);
      expect(getSourceConnection(db, a.id).enabled).toBeTruthy();
      expect(a.id).not.toBe(b.id);
    } finally {
      db.close();
    }
  });

  it('the same number reconnects its account; a new binding gets a new epoch and replaces the old one', () => {
    const db = open(':memory:');
    try {
      const first = pair(db, '+14155552671');
      setSourceEnabled(db, first.account.id, false);
      const second = pair(db, '+14155552671', NOW + 5);
      expect(second.account.id).toBe(first.account.id);
      expect(whatsappAccounts(db)).toHaveLength(1);
      const bound = whatsappStoreFor(db, first.account.id)!;
      expect(bound).toEqual(second.store);
      expect(bound.epoch).not.toBe(first.store.epoch);
      expect(bound).toMatchObject({ link_state: 'linked', created_at: NOW + 5, linked_at: NOW + 5 });
      // One binding per account: the replaced one leaves no row behind.
      expect([...boundWhatsappAccountIds(db)]).toEqual([first.account.id]);
    } finally {
      db.close();
    }
  });

  it('linking again with a wider window reopens chats that reached the old start; a narrower one leaves them', () => {
    const db = open(':memory:');
    try {
      const { account } = pair(db, '+14155552671');
      setChatCoverage(db, account.id, 'chat@s.whatsapp.net', 'reached', { oldestAt: 1, now: NOW });
      const relink = (lowerBound: number) =>
        activateWhatsapp(db, {
          e164: '+14155552671',
          rebind: true,
          ownJid: '14155552671@s.whatsapp.net',
          lowerBound,
          now: NOW + 1,
        });
      relink(NOW);
      expect(chatCoverage(db, account.id, 'chat@s.whatsapp.net')?.state).toBe('reached');
      relink(NOW - 400 * 86_400_000);
      expect(chatCoverage(db, account.id, 'chat@s.whatsapp.net')?.state).toBe('pending');
      // A new binding walks again: the account is not complete until that walk finishes.
      finishWhatsappWalk(db, account.id, getSourceConnection(db, account.id).generation, NOW + 2);
      expect(whatsappAccountCoverage(db, account.id)?.walk_completed_at).toBe(NOW + 2);
      relink(NOW - 400 * 86_400_000);
      expect(whatsappAccountCoverage(db, account.id)?.walk_completed_at).toBeNull();
    } finally {
      db.close();
    }
  });

  it('a new binding for a connected number fences runs still reading the old one', () => {
    const db = open(':memory:');
    try {
      const first = pair(db, '+14155552671');
      const second = pair(db, '+14155552671');
      expect(second.account.generation).toBeGreaterThan(first.account.generation);
      expect(getSourceConnection(db, first.account.id)).toMatchObject({
        enabled: 1,
        generation: second.account.generation,
      });
    } finally {
      db.close();
    }
  });

  it('signing in again on the same binding keeps its epoch and generation', () => {
    const db = open(':memory:');
    try {
      const { store, account } = pair(db, '+14155552671');
      markLoggedOut(db, account.id, store.epoch);
      expect(whatsappStoreFor(db, account.id)?.link_state).toBe('logged-out');
      const again = activateWhatsapp(db, {
        e164: '+14155552671',
        rebind: false,
        ownJid: '14155552671@s.whatsapp.net',
        lowerBound: 0,
        now: NOW + 1,
      });
      expect(again.generation).toBe(account.generation);
      expect(whatsappStoreFor(db, account.id)).toMatchObject({
        epoch: store.epoch,
        created_at: store.created_at,
        link_state: 'linked',
        linked_at: NOW + 1,
      });
    } finally {
      db.close();
    }
  });

  it('a sign-in after the binding is forgotten makes a new epoch, and a binding needs its account', () => {
    const db = open(':memory:');
    try {
      const { store, account } = pair(db, '+14155552671');
      forgetWhatsappStore(db, account.id);
      expect(boundWhatsappAccountIds(db).size).toBe(0);
      const again = pair(db, '+14155552671');
      expect(again.store.epoch).not.toBe(store.epoch);
      expect(() =>
        db
          .prepare(
            "INSERT INTO whatsapp_stores(account_id,epoch,link_state,created_at) VALUES('missing','e','linked',1)",
          )
          .run(),
      ).toThrow(/FOREIGN KEY/);
    } finally {
      db.close();
    }
  });

  it('walk completion is fenced by generation', () => {
    const db = open(':memory:');
    try {
      const { account } = pair(db, '+14155552671');
      finishWhatsappWalk(db, account.id, account.generation, NOW + 5);
      expect(whatsappAccountCoverage(db, account.id)).toMatchObject({
        walk_completed_at: NOW + 5,
        last_success_at: NOW + 5,
      });
      setSourceEnabled(db, account.id, false);
      expect(() => finishWhatsappWalk(db, account.id, account.generation, NOW + 6)).toThrow('stale-generation');
    } finally {
      db.close();
    }
  });

  it('tracks older-history coverage per chat with backoff', () => {
    const db = open(':memory:');
    try {
      const { account } = pair(db, '+14155552671');
      setChatCoverage(db, account.id, 'a@s.whatsapp.net', 'reached', { oldestAt: 1, now: NOW });
      setChatCoverage(db, account.id, 'b@s.whatsapp.net', 'unanswered', { oldestAt: 2, now: NOW });
      expect(chatCoverage(db, account.id, 'b@s.whatsapp.net')).toMatchObject({
        attempts: 1,
        next_attempt_at: NOW + HISTORY_BACKOFF_MS[0],
      });
      setChatCoverage(db, account.id, 'b@s.whatsapp.net', 'unanswered', { oldestAt: 2, now: NOW });
      expect(chatCoverage(db, account.id, 'b@s.whatsapp.net')).toMatchObject({
        attempts: 2,
        next_attempt_at: NOW + HISTORY_BACKOFF_MS[1],
      });
      setChatCoverage(db, account.id, 'c@s.whatsapp.net', 'pending', { oldestAt: 3, now: NOW });
      // A failed read and a chat that waits until it is read are not waits for the phone (10.5).
      setChatCoverage(db, account.id, 'd@s.whatsapp.net', 'unanswered', {
        oldestAt: 4,
        now: NOW,
        errorCode: 'whatsapp-history-unavailable',
      });
      setChatCoverage(db, account.id, 'e@s.whatsapp.net', 'unanswered', {
        oldestAt: 5,
        now: NOW,
        errorCode: 'whatsapp-chat-unread',
      });
      setChatCoverage(db, account.id, 'f@s.whatsapp.net', 'unanswered', {
        oldestAt: 6,
        now: NOW,
        errorCode: 'whatsapp-history-empty',
      });
      expect(whatsappHistorySummary(db, account.id)).toEqual({
        chats: 6,
        reached: 1,
        exhausted: 0,
        pending: 1,
        unanswered: 2,
        failed: 1,
        unread: 1,
      });
    } finally {
      db.close();
    }
  });
});
