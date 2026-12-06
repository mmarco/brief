import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';
import {
  activateWhatsapp,
  captureWhatsappOwnLid,
  chatCoverage,
  createPairingStore,
  enabledWhatsappAccounts,
  finishWhatsappWalk,
  markWhatsappLinkLost,
  setChatCoverage,
  unboundWhatsappStores,
  whatsappAccountCoverage,
  whatsappAccountKey,
  whatsappAccounts,
  whatsappHistorySummary,
  whatsappStoreFor,
  HISTORY_BACKOFF_MS,
} from './whatsappAccounts';

const NOW = 1_790_000_000_000;
const pair = (db: ReturnType<typeof open>, e164: string) => {
  const store = createPairingStore(db, NOW);
  return {
    store,
    account: activateWhatsapp(db, {
      e164,
      storeId: store.store_id,
      ownJid: `${e164.slice(1)}@s.whatsapp.net`,
      lowerBound: NOW - 365 * 86_400_000,
      now: NOW,
    }),
  };
};

describe('WhatsApp accounts', () => {
  it('keys an account by its E.164 number and refuses anything else', () => {
    expect(whatsappAccountKey('+14155552671')).toBe('whatsapp:+14155552671');
    expect(() => whatsappAccountKey('14155552671')).toThrow('invalid-whatsapp-number');
  });

  it('captures only an exact linked own LID for the current account, generation and store epoch', () => {
    const db = open(':memory:');
    try {
      const { account, store } = pair(db, '+14155552671');
      const ownJid = '14155552671@s.whatsapp.net';
      const input = {
        accountId: account.id,
        accountGeneration: account.generation,
        storeBinding: store.store_epoch,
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
      const store = createPairingStore(db, NOW);
      const input = {
        e164: '+14155552671',
        storeId: store.store_id,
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

  it('the same number reconnects its account; a new store gets a new epoch and replaces the old binding', () => {
    const db = open(':memory:');
    try {
      const first = pair(db, '+14155552671');
      setSourceEnabled(db, first.account.id, false);
      const second = pair(db, '+14155552671');
      expect(second.account.id).toBe(first.account.id);
      expect(whatsappAccounts(db)).toHaveLength(1);
      const bound = whatsappStoreFor(db, first.account.id)!;
      expect(bound.store_id).toBe(second.store.store_id);
      expect(bound.store_epoch).not.toBe(first.store.store_epoch);
      expect(bound.link_state).toBe('linked');
      // The replaced store stays journaled until its directory is removed, so a crash cannot orphan its session keys.
      expect(unboundWhatsappStores(db).map((r) => r.store_id)).toEqual([first.store.store_id]);
      // A worker still reading the replaced store reports logout: the new link is untouched.
      markWhatsappLinkLost(db, first.account.id, first.store.store_epoch);
      expect(whatsappStoreFor(db, first.account.id)?.link_state).toBe('linked');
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
          storeId: createPairingStore(db, NOW).store_id,
          ownJid: '14155552671@s.whatsapp.net',
          lowerBound,
          now: NOW + 1,
        });
      relink(NOW);
      expect(chatCoverage(db, account.id, 'chat@s.whatsapp.net')?.state).toBe('reached');
      relink(NOW - 400 * 86_400_000);
      expect(chatCoverage(db, account.id, 'chat@s.whatsapp.net')?.state).toBe('pending');
      // A new store walks again: the account is not complete until that walk finishes.
      finishWhatsappWalk(db, account.id, getSourceConnection(db, account.id).generation, NOW + 2);
      expect(whatsappAccountCoverage(db, account.id)?.walk_completed_at).toBe(NOW + 2);
      relink(NOW - 400 * 86_400_000);
      expect(whatsappAccountCoverage(db, account.id)?.walk_completed_at).toBeNull();
    } finally {
      db.close();
    }
  });

  it('a new store for a connected number fences runs still reading the old one', () => {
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

  it('re-pairing the same store keeps its epoch', () => {
    const db = open(':memory:');
    try {
      const { store, account } = pair(db, '+14155552671');
      markWhatsappLinkLost(db, account.id, store.store_epoch);
      expect(whatsappStoreFor(db, account.id)?.link_state).toBe('logged-out');
      activateWhatsapp(db, {
        e164: '+14155552671',
        storeId: store.store_id,
        ownJid: '14155552671@s.whatsapp.net',
        lowerBound: 0,
        now: NOW + 1,
      });
      expect(whatsappStoreFor(db, account.id)).toMatchObject({
        store_id: store.store_id,
        store_epoch: store.store_epoch,
        link_state: 'linked',
      });
    } finally {
      db.close();
    }
  });

  it('a store bound to one number cannot be bound to another', () => {
    const db = open(':memory:');
    try {
      const { store } = pair(db, '+14155552671');
      expect(() =>
        activateWhatsapp(db, { e164: '+14155552672', storeId: store.store_id, ownJid: 'x', lowerBound: 0, now: NOW }),
      ).toThrow('whatsapp-store-bound-elsewhere');
    } finally {
      db.close();
    }
  });

  it('nothing is enabled by a pairing store alone, and unbound stores are listed for cleanup', () => {
    const db = open(':memory:');
    try {
      createPairingStore(db, NOW);
      expect(whatsappAccounts(db)).toEqual([]);
      expect(unboundWhatsappStores(db)).toHaveLength(1);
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
      expect(whatsappHistorySummary(db, account.id)).toEqual({
        chats: 3,
        reached: 1,
        exhausted: 0,
        pending: 1,
        unanswered: 1,
      });
    } finally {
      db.close();
    }
  });
});
