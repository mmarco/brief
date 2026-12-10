/** Apple Calendar account identity: one account per Apple Account, keyed on its address. */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import {
  activateIcloudCalendarAccount,
  appleCalendarAccountState,
  appleCalendarAccounts,
  disableAppleCalendarAccount,
  updateAppleCalendarAccountState,
} from './appleCalendarAccounts';
import { getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';

const db = (): Db => open(':memory:');
const enabled = (d: Db) => appleCalendarAccounts(d).filter((a) => getSourceConnection(d, a.id).enabled);

describe('Apple Calendar accounts', () => {
  it('enables one account without touching the others, and re-enabling keeps the generation', () => {
    const d = db();
    try {
      const icloud = activateIcloudCalendarAccount(d, 'ada@icloud.example');
      const exchange = activateIcloudCalendarAccount(d, 'bo@icloud.example');
      expect(enabled(d)).toHaveLength(2);
      expect(activateIcloudCalendarAccount(d, 'ada@icloud.example').generation).toBe(icloud.generation);
      disableAppleCalendarAccount(d, icloud.id);
      expect(enabled(d).map((a) => a.id)).toEqual([exchange.id]);
      // Reconnecting advances the generation, fencing the previous run.
      expect(activateIcloudCalendarAccount(d, 'ada@icloud.example').generation).toBeGreaterThan(icloud.generation);
    } finally {
      d.close();
    }
  });

  it('refuses activation while that account is being deleted', () => {
    const d = db();
    try {
      const account = activateIcloudCalendarAccount(d, 'ada@icloud.example');
      setSourceEnabled(d, account.id, false);
      d.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      expect(() => activateIcloudCalendarAccount(d, 'ada@icloud.example')).toThrow('apple-calendar-cleanup-pending');
    } finally {
      d.close();
    }
  });

  it("reports an untouched account state and merges a run's progress under its generation", () => {
    const d = db();
    try {
      const account = activateIcloudCalendarAccount(d, 'ada@icloud.example');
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
