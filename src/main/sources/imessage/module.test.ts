import { afterEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../../db/index';
import { ensureSourceAccount } from '../../../db/source/sourceAccounts';
import type { SourceContext } from '../context';
import { RunSlots } from '../runSlots';
import { createImessageSource } from './module';
vi.mock('electron', () => ({ app: {} }));
let db: Db;
afterEach(() => db?.close());
it('quit quiesces an account already disabled by an overlapping Disconnect', async () => {
  db = open(':memory:');
  const accountId = ensureSourceAccount(db, 'imessage', 'fixture:imsg-stub').id;
  const context: SourceContext = {
    db,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus: vi.fn(),
    backfill: vi.fn(),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: vi.fn(),
  };
  const quiesce = vi.fn(async () => undefined);
  const source = createImessageSource(context, { context: vi.fn(), recover: vi.fn(), quiesce });
  await source.module.stop?.();
  expect(quiesce).toHaveBeenCalledWith(accountId);
});
