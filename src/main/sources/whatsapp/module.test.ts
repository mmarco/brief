/**
 * WhatsApp in main on the browser path: the module's runs over the real driver and a fake page source. Ported from the
 * tests that ran over the WhatsApp helper fixture before task 17.8 removed it (f1f724d3b): history beside media, a scheduled check
 * that cannot reach WhatsApp, the saved import window, automatic media and boot resume.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-whatsapp-module-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
}));

import { open, type Db } from '../../../db/index';
import { whatsappAccountKey, whatsappAccounts } from '../../../db/whatsapp/whatsappAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { requestWhatsappFile } from '../../../db/whatsapp/whatsappFiles';
import { WhatsappError } from '../../../connectors/whatsapp/errors';
import { fakePage, photo, row } from '../../../connectors/whatsapp/testing/fakePageSource';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { ConnectorState } from '../../../shared/web/types';
import type { BackfillSpec, RunBackfillResult } from '../../workers/backfill-protocol';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from '../../connectorStatusNotifier';
import { runWhatsappSpec } from '../../whatsappSourceDriver';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget';
import { MESSAGE_ATTACHMENT_AUTO_LIMIT } from '../../../shared/web/messageAttachmentSize';
import { RunSlots } from '../runSlots';
import type { SourceContext } from '../context';
import { createWhatsappSource } from './module';
import type { WhatsappBrowserPort } from './runtime';

const DAY = 86_400_000;
const NUMBER = '+15550001234';
const ANA = '14155551234@s.whatsapp.net';
const roots: string[] = [];
const dbs: Db[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dbs.splice(0)) d.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  rmSync(join(userData, 'connector-state'), { recursive: true, force: true });
});
afterAll(() => rmSync(userData, { recursive: true, force: true }));

/** The source with a fake browser port that pairs NUMBER, and a backfill that runs the driver over a fake page. */
function harness() {
  const root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-module-'));
  roots.push(root);
  const db = open(join(root, 'brief.db'));
  dbs.push(db);
  const fake = fakePage();
  // Ana's chat: a message, a small photo (downloaded automatically) and one above the automatic limit (on request).
  fake.page.chat(ANA, 'Ana', [
    row(ANA, 'ana-1', { ts: Math.floor((Date.now() - 60_000) / 1000) }),
    photo(ANA, 'ana-photo', Date.now() - DAY),
    photo(ANA, 'ana-big-photo', Date.now() - 2 * DAY, MESSAGE_ATTACHMENT_AUTO_LIMIT + 1),
  ]);
  fake.page.media.set('ana-photo', 'photo-bytes');
  fake.page.media.set('ana-big-photo', 'big-photo-bytes');
  const states = new Map<string, BrowserAccountState>();
  const port: WhatsappBrowserPort = {
    signIn: async () => {
      states.set(whatsappAccountKey(NUMBER), 'connected');
      return {
        kind: 'signed-in',
        identity: { provider: 'whatsapp', accountKey: whatsappAccountKey(NUMBER), label: NUMBER, tenant: null },
      };
    },
    spec: async (accountKey) => ({
      endpoint: 'ws://127.0.0.1:1/devtools/browser/x',
      account: { provider: 'whatsapp', accountKey },
      origins: { signIn: 'https://web.whatsapp.com', app: { web: 'https://web.whatsapp.com' }, siteDataDomains: [] },
    }),
    state: (accountKey) => states.get(accountKey) ?? null,
    contextSpec: (accountKey) => ({
      endpoint: '',
      account: { provider: 'whatsapp', accountKey },
      origins: { signIn: 'https://web.whatsapp.com', app: { web: 'https://web.whatsapp.com' }, siteDataDomains: [] },
    }),
  };
  const gate: { history: Promise<void> | null } = { history: null };
  const backfill = vi.fn(async (spec: BackfillSpec, signal?: AbortSignal): Promise<RunBackfillResult> => {
    if (spec.kind !== 'whatsapp') throw new Error('unexpected spec');
    if (spec.step === 'history' && gate.history) await gate.history;
    return runWhatsappSpec(db, spec, {
      signal: signal ?? new AbortController().signal,
      region: 'US',
      filesRoot: join(root, 'source-files', 'whatsapp'),
      source: fake.source,
    });
  });
  const connectorStatus = new Map<string, ConnectorState>();
  const ctx: SourceContext = {
    get db() {
      return db;
    },
    runs: new RunSlots(),
    connectorStatus,
    setStatus: createConnectorStatusSetter(
      connectorStatus,
      createConnectorStatusNotifier(() => undefined),
    ),
    backfill: backfill as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged: vi.fn(),
  };
  const source = createWhatsappSource(ctx, {
    storesRoot: join(root, 'whatsapp', 'stores'),
    recoverAccount: async () => undefined,
    browser: port,
  });
  const idle = async () => {
    for (let i = 0; i < 400 && ctx.runs.keys('whatsapp').length; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
  };
  const count = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
  const download = (id: string) =>
    db
      .prepare(
        `SELECT d.attachment_id id, d.state, d.error_code code FROM whatsapp_attachment_downloads d
         JOIN whatsapp_attachments a ON a.id=d.attachment_id JOIN whatsapp_messages m ON m.record_id=a.record_id
         WHERE m.message_id=?`,
      )
      .get(id) as { id: string; state: string; code: string | null };
  const steps = () => backfill.mock.calls.map(([spec]) => (spec.kind === 'whatsapp' ? spec.step : spec.kind));
  return { db, fake, source, backfill, gate, idle, count, download, steps };
}

describe('WhatsApp in main on the browser path (ported from the WhatsApp helper fixture tests, task 17.8)', () => {
  it('continues bounded history through the account owner until no other chat is due', async () => {
    const h = harness();
    await h.source.module.connect({});
    await h.idle();
    const id = whatsappAccounts(h.db)[0]!.id;
    let batches = 0;
    h.backfill.mockImplementation(async (spec: BackfillSpec) => {
      const base = { batchesProcessed: 1, contactsSeen: 0, contentSeen: 0, durationMs: 1 };
      if (spec.kind === 'whatsapp' && spec.step === 'history' && ++batches === 1) return { ...base, moreDue: true };
      return base;
    });
    await h.source.module.runScheduled!(id, getSourceConnection(h.db, id).generation, 'history');
    expect(batches).toBe(2);
  });

  it('keeps a verified message read across later due batches, reconciliation and history', async () => {
    const h = harness();
    await h.source.module.connect({});
    await h.idle();
    const accountId = whatsappAccounts(h.db)[0]!.id;
    const generation = getSourceConnection(h.db, accountId).generation;
    const proof = {
      accountId,
      generation,
      state: 'completed' as const,
      recoveryOperation: 'whatsapp.sync',
      recoveryFailedAt: 100,
      verifiedAt: 200,
    };
    let dueBatch = 0;
    h.backfill.mockImplementation(async (spec: BackfillSpec) => {
      const base = { batchesProcessed: 1, contactsSeen: 0, contentSeen: 0, durationMs: 1 };
      if (spec.kind !== 'whatsapp' || spec.step === 'files') return base;
      if (spec.step === 'messages' && spec.sync) {
        dueBatch++;
        return dueBatch === 1 ? { ...base, moreDue: true, accountOutcomes: [proof] } : base;
      }
      return base;
    });
    expect(await h.source.module.runScheduled!(accountId, generation, 'proof')).toMatchObject({
      state: 'completed',
      accountOutcomes: [proof],
    });
    expect(dueBatch).toBe(2);
    expect(h.steps()).toContain('history');
  });

  it('keeps a verified read and its failure timestamp when a later due batch yields', async () => {
    const h = harness();
    await h.source.module.connect({});
    await h.idle();
    const accountId = whatsappAccounts(h.db)[0]!.id;
    const generation = getSourceConnection(h.db, accountId).generation;
    const proof = {
      accountId,
      generation,
      state: 'completed' as const,
      recoveryOperation: 'whatsapp.sync',
      recoveryFailedAt: 100,
      verifiedAt: 200,
    };
    let dueBatch = 0;
    h.backfill.mockImplementation(async (spec: BackfillSpec) => {
      const base = { batchesProcessed: 1, contactsSeen: 0, contentSeen: 0, durationMs: 1 };
      if (spec.kind !== 'whatsapp' || spec.step === 'files') return base;
      dueBatch++;
      return dueBatch === 1
        ? { ...base, moreDue: true, accountOutcomes: [proof] }
        : { ...base, batchesProcessed: 0, yielded: true };
    });
    expect(await h.source.module.runScheduled!(accountId, generation, 'proof')).toMatchObject({
      state: 'yielded',
      accountOutcomes: [{ ...proof, state: 'yielded' }],
    });
    expect(dueBatch).toBe(2);
  });

  it('stops due batches when the worker reports an account failure', async () => {
    const h = harness();
    await h.source.module.connect({});
    await h.idle();
    const accountId = whatsappAccounts(h.db)[0]!.id;
    const generation = getSourceConnection(h.db, accountId).generation;
    h.backfill.mockClear();
    const failed = {
      accountId,
      generation,
      state: 'failed' as const,
      errorCode: 'source-needs-update',
      recoveryOperation: 'whatsapp.sync',
    };
    h.backfill.mockResolvedValueOnce({
      batchesProcessed: 1,
      contactsSeen: 0,
      contentSeen: 0,
      durationMs: 1,
      moreDue: true,
      accountOutcomes: [failed],
    } as RunBackfillResult);
    expect(await h.source.module.runScheduled!(accountId, generation, 'failed')).toMatchObject({
      state: 'failed',
      errorCode: 'source-needs-update',
      accountOutcomes: [failed],
    });
    expect(h.steps().filter((step) => step !== 'files')).toEqual(['messages']);
  });
  it('media downloads while older history is still waiting on the phone', async () => {
    const h = harness();
    let release!: () => void;
    h.gate.history = new Promise<void>((resolve) => (release = resolve));
    await h.source.module.connect({});
    await vi.waitFor(() => {
      expect(h.download('ana-photo').state).toBe('downloaded');
      expect(h.steps()).toContain('history');
    });
    expect(h.count('SELECT count(*) n FROM whatsapp_chat_coverage')).toBe(0);
    release();
    await h.idle();
    expect(h.count('SELECT count(*) n FROM whatsapp_chat_coverage')).toBeGreaterThan(0);
  });

  it('a scheduled check that cannot reach WhatsApp fails for backoff and keeps what earlier reads brought', async () => {
    const h = harness();
    await h.source.module.connect({});
    await h.idle();
    const [account] = whatsappAccounts(h.db);
    const before = h.count('SELECT count(*) n FROM whatsapp_messages');
    expect(before).toBeGreaterThan(0);
    h.fake.source.sync = async () => {
      throw new WhatsappError('whatsapp-unreachable');
    };
    await expect(
      h.source.module.runScheduled!(account!.id, getSourceConnection(h.db, account!.id).generation, 'offline'),
    ).rejects.toMatchObject({ code: 'whatsapp-unreachable' });
    expect(h.count('SELECT count(*) n FROM whatsapp_messages')).toBe(before);
  });

  it('uses the saved import window and returns yielded without reconciliation or history', async () => {
    const h = harness();
    await h.source.module.connect({ backfillDays: 90 });
    await h.idle();
    const [account] = whatsappAccounts(h.db);
    const imported = h.backfill.mock.calls.find(([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages');
    expect(imported?.[0]).toMatchObject({ backfillDays: 90 });
    h.backfill.mockClear();
    h.backfill.mockImplementation(async (spec: BackfillSpec) =>
      spec.kind === 'whatsapp' && spec.step === 'files'
        ? { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 }
        : { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 0, yielded: true },
    );
    expect(
      await h.source.module.runScheduled!(account!.id, getSourceConnection(h.db, account!.id).generation, 'yield'),
    ).toMatchObject({ state: 'yielded', reconciliationDueAt: expect.any(Number) });
    const messages = h.backfill.mock.calls.filter(([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages');
    expect(messages).toHaveLength(SCHEDULED_COMMITTED_PAGES);
    expect(h.steps().filter((step) => step !== 'files' && step !== 'messages')).toEqual([]);
    expect(messages[0]?.[0]).toMatchObject({ backfillDays: 90, sync: true });
    expect(messages.slice(1).every(([spec]) => spec.kind === 'whatsapp' && spec.sync === false)).toBe(true);
  });

  it('downloads small media at once, and a large one only after a request through Retry', async () => {
    const h = harness();
    await h.source.module.connect({ backfillDays: 365 });
    await h.idle();
    expect(h.download('ana-photo')).toMatchObject({ state: 'downloaded', code: null });
    expect(h.download('ana-big-photo').state).toBe('on-demand');
    const [account] = whatsappAccounts(h.db);
    expect(requestWhatsappFile(h.db, h.download('ana-big-photo').id)).toBe(true);
    h.source.retryDownloads(account!.id);
    await vi.waitFor(() => expect(h.download('ana-big-photo').state).toBe('downloaded'));
  });

  it('boot resumes an enabled account with the saved window: a check, then older history', async () => {
    const h = harness();
    await h.source.module.connect({ backfillDays: 180 });
    await h.idle();
    h.backfill.mockClear();
    await h.source.module.resume?.([]);
    await h.idle();
    expect(
      h.backfill.mock.calls.some(
        ([spec]) => spec.kind === 'whatsapp' && spec.step === 'messages' && spec.sync && spec.backfillDays === 180,
      ),
    ).toBe(true);
    expect(h.steps()).toContain('history');
  });
});
