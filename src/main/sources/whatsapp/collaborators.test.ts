/** Focused contracts for the composed WhatsApp collaborators; module.test.ts pins their full flow. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }));

import { open, type Db } from '../../../db/index';
import type { WhatsappSourceAccount } from '../../../db/whatsapp/whatsappAccounts';
import type { ConnectorState } from '../../../shared/web/types';
import type { WhatsappSourceSpec } from '../../whatsappSourceDriver';
import type { SourceContext } from '../context';
import { RunSlots } from '../runSlots';
import { createWhatsappChecks } from './checks';
import { createWhatsappConnection } from './connection';
import { createWhatsappDisconnect } from './disconnect';
import { createWhatsappFiles } from './files';
import { createWhatsappRuntime, filesSlot, PAIR_SLOT, slot, type WhatsappRuntime } from './runtime';

const account: WhatsappSourceAccount = { id: 'whatsapp:test', key: 'whatsapp:+14155552699', generation: 1 };
const dirs: string[] = [];
let db: Db | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function context(database?: Db): SourceContext {
  const connectorStatus = new Map<string, ConnectorState>();
  return {
    db: database,
    runs: new RunSlots(),
    connectorStatus,
    setStatus: (id, status, error) => ({ id, status, ...(error ? { error } : {}) }),
    backfill: vi.fn(async () => ({ batchesProcessed: 0, contactsSeen: 0, contentSeen: 0, durationMs: 0 })),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  };
}

function runtime(ctx: SourceContext): WhatsappRuntime {
  return {
    ctx,
    runs: ctx.runs,
    account: () => account,
    spec: (sourceAccount, step, extra) => ({ kind: 'whatsapp', sourceAccount, step, ...extra }) as WhatsappSourceSpec,
    settle: () => ({ id: 'whatsapp', status: 'not-connected' }),
    helper: () => ({ binaryPath: 'unused', storesRoot: 'unused' }),
    unlinkUnconfirmed: new Set<string>(),
    bootstrapping: new Set<string>(),
    connectorStatus: ctx.connectorStatus,
    setStatus: ctx.setStatus,
    deps: { sendPairing: vi.fn() },
    accountRows: () => [],
    sendingContext: () => null as never,
  };
}

function heldRun(ctx: SourceContext, key: string): AbortController {
  const abort = new AbortController();
  const done = new Promise<void>((resolve) => abort.signal.addEventListener('abort', () => resolve(), { once: true }));
  ctx.runs.hold(key, abort);
  void ctx.runs.track(key, done);
  return abort;
}

describe('WhatsApp collaborators', () => {
  it('runtime uses the injected helper and settles an unopened database as disconnected', () => {
    const ctx = context();
    const helper = { binaryPath: 'fixture', storesRoot: '/owned' };
    const r = createWhatsappRuntime(ctx, { sendPairing: vi.fn(), helper: () => helper });
    expect(r.helper()).toBe(helper);
    expect(r.settle()).toMatchObject({ id: 'whatsapp', status: 'not-connected' });
  });

  it('checks join an in-flight account import under its account slot', async () => {
    const ctx = context();
    const checks = createWhatsappChecks(runtime(ctx), vi.fn());
    const first = checks.runImport(account, { sync: true });
    const second = checks.runImport(account, { sync: false });
    expect(second).toBe(first);
    await first;
    expect(ctx.backfill).toHaveBeenCalledTimes(1);
    expect(ctx.backfill).toHaveBeenCalledWith(
      expect.objectContaining({ step: 'messages', sync: true }),
      expect.any(AbortSignal),
      undefined,
      1,
    );
  });

  it('files ignore Retry while the database is closed', () => {
    const ctx = context();
    const r = runtime(ctx);
    const spec = vi.fn(r.spec);
    createWhatsappFiles({ ...r, spec }).retryDownloads(account.id);
    expect(spec).not.toHaveBeenCalled();
    expect(ctx.runs.keys(filesSlot(account.id))).toEqual([]);
  });

  it('disconnect quiesces both account lanes and stop aborts pairing', async () => {
    const ctx = context();
    const disconnect = createWhatsappDisconnect(runtime(ctx), { prepareWhatsappStoreRelease: vi.fn() } as never);
    const importAbort = heldRun(ctx, slot(account.id));
    const fileAbort = heldRun(ctx, filesSlot(account.id));
    await disconnect.retention.quiesce(account.id);
    expect(importAbort.signal.aborted).toBe(true);
    expect(fileAbort.signal.aborted).toBe(true);
    const pairAbort = heldRun(ctx, PAIR_SLOT);
    await disconnect.stop();
    expect(pairAbort.signal.aborted).toBe(true);
  });

  it('connection refuses another pairing before calling the helper or import', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-collaborators-'));
    dirs.push(dir);
    db = open(join(dir, 'brief.db'));
    const ctx = context(db);
    const r = runtime(ctx);
    const helper = vi.fn(r.helper);
    const sendPairing = vi.fn();
    const connect = createWhatsappConnection({ ...r, helper, deps: { sendPairing } }, vi.fn(), vi.fn(), {
      prepareWhatsappStoreRelease: vi.fn(),
    } as never).connect;
    heldRun(ctx, PAIR_SLOT);
    const result = await connect({});
    expect(result.error).toMatch(/Another WhatsApp account is being linked/);
    expect(sendPairing).toHaveBeenCalledWith(expect.objectContaining({ state: 'failed', error: 'already-pairing' }));
    expect(helper).not.toHaveBeenCalled();
  });
});
