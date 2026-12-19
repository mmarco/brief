import { expect, it, vi } from 'vitest';
import { RunSlots } from '../runSlots.js';
import type { SourceContext } from '../context.js';
import type { GoogleShared } from './shared.js';
import { GoogleAccountRuns } from './accountRuns.js';
import { ImportProgressStore } from '../../importProgressStore.js';
import { open } from '../../../db/index.js';
import { activateGmail } from '../../../db/gmail/gmailAccounts.js';
import { setBrowserAccountState } from '../../../db/browser/browserAccounts.js';
import type { GoogleSourceBehavior } from './model.js';

it('joins an account run instead of creating a second slot', async () => {
  const runs = new RunSlots();
  const mark = vi.fn();
  const shared = { ctx: { db: undefined, runs } as unknown as SourceContext, mark } as unknown as GoogleShared;
  const owner = new GoogleAccountRuns({
    ctx: shared.ctx,
    mark,
    behavior: () => {
      throw new Error('unexpected behavior lookup');
    },
    rowError: () => {
      throw new Error('unexpected row error');
    },
    settleRow: () => {
      throw new Error('unexpected row settlement');
    },
    self: shared,
  });
  const account = { id: 'one', key: 'one@example.com', generation: 1 };
  const first = owner.start('gmail', account);
  expect(owner.start('gmail', account)).toBe(first);
  await first;
  expect(mark).toHaveBeenCalledTimes(1);
  expect(runs.keys('gmail:')).toEqual([]);
});

it('a Reimport marks the import so Settings opens its entry for a caught-up account', async () => {
  const runs = new RunSlots();
  const importProgress = new ImportProgressStore();
  const ctx = { db: undefined, runs, importProgress } as unknown as SourceContext;
  const owner = new GoogleAccountRuns({
    ctx,
    mark: vi.fn(),
    behavior: () => {
      throw new Error('unexpected behavior lookup');
    },
    rowError: vi.fn(),
    settleRow: vi.fn(),
    self: { ctx } as unknown as GoogleShared,
  });
  const account = { id: 'cal', key: 'one@example.com', generation: 1 };
  await owner.start('google-calendar', account, true);
  importProgress.begin({
    source: 'google-calendar',
    accountId: 'cal',
    generation: 1,
    windowStartMs: 0,
    importing: false,
  });
  importProgress.report('google-calendar', 'cal', [
    { accountId: null, progress: { step: 'reading', read: { noun: 'events', count: 2 } } },
  ]);
  expect(importProgress.view('google-calendar', 'cal')?.read.count).toBe(2);
});

it('starts Gmail file work before a connected metadata run', async () => {
  const db = open(':memory:');
  try {
    const account = activateGmail(db, 'one@example.com', 0);
    setBrowserAccountState(db, { provider: 'google', accountKey: account.key }, 'connected', Date.now());
    const order: string[] = [];
    const ctx = { db, runs: new RunSlots() } as unknown as SourceContext;
    const behavior = {
      starting: () => {
        order.push('files');
      },
      run: async () => {
        order.push('metadata');
        return { batchesProcessed: 0, contactsSeen: 0, contentSeen: 0, durationMs: 0 };
      },
      completed: undefined,
      failure: vi.fn(),
    } as unknown as GoogleSourceBehavior;
    const owner = new GoogleAccountRuns({
      ctx,
      browser: { spec: async () => ({}) } as never,
      behavior: () => behavior,
      mark: vi.fn(),
      rowError: vi.fn(),
      settleRow: vi.fn(),
      self: { ctx } as unknown as GoogleShared,
    });
    await owner.start('gmail', account);
    expect(order).toEqual(['files', 'metadata']);
  } finally {
    db.close();
  }
});
