import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../../db/index';
import { activateImessage, IMESSAGE_FIXTURE_STORE } from '../../../db/imessage/imessageAccounts';
import { ensureSourceAccount } from '../../../db/source/sourceAccounts';
import { SourceContractError } from '../../../source/contract';
import type { ConnectorState } from '../../../shared/web/types';
import type { SourceContext } from '../context';
import { RunSlots } from '../runSlots';
import { createImessageSource } from './module';

const paths = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => paths.userData, getAppPath: () => paths.userData } }));
let db: Db;
afterEach(() => {
  db?.close();
  vi.unstubAllEnvs();
  if (paths.userData) rmSync(paths.userData, { recursive: true, force: true });
  paths.userData = '';
});

function context(backfill: SourceContext['backfill']) {
  const statuses = new Map<string, ConnectorState>();
  const setStatus = vi.fn((id: string, status: ConnectorState['status'], error?: string) => {
    const state = { id, status, ...(error ? { error } : {}) } as ConnectorState;
    statuses.set(id, state);
    return state;
  });
  const ctx: SourceContext = {
    db,
    runs: new RunSlots(),
    connectorStatus: statuses as SourceContext['connectorStatus'],
    setStatus: setStatus as unknown as SourceContext['setStatus'],
    backfill,
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: vi.fn(),
  };
  return { ctx, setStatus };
}

it('quit quiesces an account already disabled by an overlapping Disconnect', async () => {
  db = open(':memory:');
  const accountId = ensureSourceAccount(db, 'imessage', 'fixture:imsg-stub').id;
  const { ctx } = context(vi.fn());
  const quiesce = vi.fn(async () => undefined);
  const source = createImessageSource(ctx, { context: vi.fn(), recover: vi.fn(), quiesce });
  await source.module.stop?.();
  expect(quiesce).toHaveBeenCalledWith(accountId);
});

// Value: protects=a failed import keeps no failure text in memory, so a failure at the start of Brief does not stay for
// ever and no code reaches a page (make-source-imports-resilient 15.4, D10); fails_when=runImport sets the row to
// `error` with the error's text; why_new=task 15.4; seam=SourceContext.backfill
it('sets no failure text when the import at the start of Brief fails: the row reads the sync status', async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'brief-imessage-module-'));
  vi.stubEnv('BRIEF_IMESSAGE_FIXTURE', '1');
  db = open(':memory:');
  activateImessage(db, IMESSAGE_FIXTURE_STORE, Date.now() - 365 * 86_400_000);
  const { ctx, setStatus } = context(
    vi.fn(async () => Promise.reject(new SourceContractError('imessage-invalid-row'))),
  );
  const source = createImessageSource(ctx);
  await source.module.resume?.(['imessage']);
  expect(setStatus).toHaveBeenCalledTimes(1);
  expect(setStatus).toHaveBeenCalledWith('imessage', 'connected');
  expect(ctx.connectorStatus.get('imessage')).toEqual({ id: 'imessage', status: 'connected' });
});

it('keeps a permission failure as its own state, in plain words', async () => {
  paths.userData = mkdtempSync(join(tmpdir(), 'brief-imessage-module-'));
  vi.stubEnv('BRIEF_IMESSAGE_FIXTURE', '1');
  db = open(':memory:');
  activateImessage(db, IMESSAGE_FIXTURE_STORE, Date.now() - 365 * 86_400_000);
  const { ctx } = context(vi.fn(async () => Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }))));
  const source = createImessageSource(ctx);
  await source.module.resume?.(['imessage']);
  const state = ctx.connectorStatus.get('imessage')!;
  expect(state.status).toBe('permission-denied');
  expect(state.error ?? '').not.toMatch(/EACCES|permission-denied/);
});
