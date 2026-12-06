/**
 * Apple Calendar account identity: one account per EventKit source, keyed on
 * its native identifier, never enabled by discovery.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import {
  activateAppleCalendarAccount,
  appleCalendarAccountByKey,
  appleCalendarAccountKey,
  appleCalendarAccountState,
  appleCalendarAccounts,
  disableAppleCalendarAccount,
  enabledAppleCalendarAccounts,
  recordDiscoveredAppleCalendarAccounts,
  updateAppleCalendarAccountState,
} from './appleCalendarAccounts';
import { getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';

const db = (): Db => open(':memory:');

describe('Apple Calendar accounts', () => {
  it('keys an account on the EventKit source identifier, not its title', () => {
    expect(appleCalendarAccountKey('ABC-123')).toBe('calendar-account:ABC-123');
    expect(appleCalendarAccountKey('  ABC-123  ')).toBe('calendar-account:ABC-123');
    expect(() => appleCalendarAccountKey('   ')).toThrow('apple-calendar-account-identity');
  });

  it('discovers accounts without enabling any of them', () => {
    const d = db();
    try {
      recordDiscoveredAppleCalendarAccounts(d, [
        { sourceIdentifier: 'ICLOUD-1', title: 'iCloud', calendars: 4 },
        { sourceIdentifier: 'EXCHANGE-1', title: 'Work', calendars: 2 },
      ]);
      expect(appleCalendarAccounts(d).map((a) => [a.account_key, a.label])).toEqual([
        ['calendar-account:EXCHANGE-1', 'Work'],
        ['calendar-account:ICLOUD-1', 'iCloud'],
      ]);
      expect(enabledAppleCalendarAccounts(d)).toEqual([]);
      for (const account of appleCalendarAccounts(d)) expect(getSourceConnection(d, account.id).enabled).toBe(0);
    } finally {
      d.close();
    }
  });

  it('enables one account without touching the others, and re-enabling keeps the generation', () => {
    const d = db();
    try {
      const icloud = activateAppleCalendarAccount(d, 'ICLOUD-1', 'iCloud');
      const exchange = activateAppleCalendarAccount(d, 'EXCHANGE-1', 'Work');
      expect(enabledAppleCalendarAccounts(d)).toHaveLength(2);
      // Unlike the one Google credential, accounts here are independent.
      expect(activateAppleCalendarAccount(d, 'ICLOUD-1').generation).toBe(icloud.generation);
      disableAppleCalendarAccount(d, icloud.id);
      expect(enabledAppleCalendarAccounts(d).map((a) => a.id)).toEqual([exchange.id]);
      // Reconnecting advances the generation, fencing the previous run.
      expect(activateAppleCalendarAccount(d, 'ICLOUD-1').generation).toBeGreaterThan(icloud.generation);
    } finally {
      d.close();
    }
  });

  it('treats a re-added macOS account as a new account and keeps the old one', () => {
    const d = db();
    try {
      const first = activateAppleCalendarAccount(d, 'ICLOUD-1', 'iCloud');
      const readded = activateAppleCalendarAccount(d, 'ICLOUD-2', 'iCloud');
      expect(readded.id).not.toBe(first.id);
      expect(appleCalendarAccounts(d)).toHaveLength(2);
      expect(appleCalendarAccountByKey(d, 'calendar-account:ICLOUD-1')?.id).toBe(first.id);
    } finally {
      d.close();
    }
  });

  it('refuses activation while that account is being deleted', () => {
    const d = db();
    try {
      const account = activateAppleCalendarAccount(d, 'ICLOUD-1');
      setSourceEnabled(d, account.id, false);
      d.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(() => activateAppleCalendarAccount(d, 'ICLOUD-1')).toThrow('apple-calendar-cleanup-pending');
    } finally {
      d.close();
    }
  });

  it("reports an untouched account state and merges a run's progress under its generation", () => {
    const d = db();
    try {
      const account = activateAppleCalendarAccount(d, 'ICLOUD-1');
      expect(appleCalendarAccountState(d, account.id)).toMatchObject({
        walk_id: null,
        slices_done: 0,
        first_walk_complete: 0,
        cutover_phase: 'pending',
      });
      updateAppleCalendarAccountState(d, account.id, account.generation, {
        walk_id: 'walk-1',
        slices_done: 3,
        window_start: 10,
        window_end: 20,
      });
      updateAppleCalendarAccountState(d, account.id, account.generation, { slices_done: 4, first_walk_complete: 1 });
      expect(appleCalendarAccountState(d, account.id)).toMatchObject({
        walk_id: 'walk-1',
        slices_done: 4,
        first_walk_complete: 1,
        window_start: 10,
        window_end: 20,
      });
      expect(() => updateAppleCalendarAccountState(d, account.id, account.generation + 1, { slices_done: 9 })).toThrow(
        'stale-generation',
      );
      disableAppleCalendarAccount(d, account.id);
      expect(() => updateAppleCalendarAccountState(d, account.id, account.generation, { slices_done: 9 })).toThrow(
        'stale-generation',
      );
      expect(appleCalendarAccountState(d, account.id).slices_done).toBe(4);
    } finally {
      d.close();
    }
  });
});
