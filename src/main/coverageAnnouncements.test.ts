/**
 * Every writer of Content/Inbox coverage tells the window (refactoring-roadmap-2026-10
 * D6, task 3.4): coverage re-reads on these events, with a 30 s fallback instead
 * of the 2 s poll, so a silent writer would leave coverage stale for up to 30 s.
 *
 *   writer                         event
 *   a run (check, Connect, Reimport,
 *     Gmail/Apple Mail files)      onSourceDataChanged per changed account (announceRunChanges)
 *   a run that fails               the accounts it reports, else every account of the source
 *   Inbox read state               onSourceDataChanged for the record's account (setRecordRead)
 *   Obsidian vault context         onConnectorStatusChanged (setContext), then the relabel run
 *   retention stages (accepted,    onSourceDataChanged per account and onConnectorStatusChanged
 *     each account's records         (sourceControl.ts retentionPorts; stage order in
 *     deleted, finished)             sourceControl.test.ts), the end status hint only
 *
 * iMessage, WhatsApp and Slack file copies and Slack's Free up space change no
 * record and announce nothing by design (specChangesRecords): views must not
 * re-read lists on file progress. Their attachment counts in coverage follow
 * the 30 s fallback; Settings' sync status polls them separately.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
const send = vi.hoisted(() => vi.fn());
vi.mock('./ipc/events.js', () => ({ sendToWindows: send }));
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  utilityProcess: {},
  BrowserWindow: { getAllWindows: () => [] },
}));
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db/index';
import { ensureSourceAccount } from '../db/source/sourceAccounts';
import { seedRecord } from '../db/rag/testing';
import type { ConnectorState } from '../shared/web/types';
import type { BackfillSpec, RunBackfillResult } from './workers/backfill-protocol';
import { createConnectorStatusNotifier, createConnectorStatusSetter } from './connectorStatusNotifier';
import { createContentIpc } from './ipc/content';
import { runObsidianRelabel, runObsidianSource } from './obsidianSourceDriver';
import { createSourceBackfill } from './sourceBackfill';
import { createSourceControl } from './sourceControl';
import { SourceSyncCoordinator } from './sourceSyncCoordinator';
import { SOURCE_KINDS, type SourceKind } from '../source/contract';
import type { SourceContext } from './sources/context';
import type { SourceModule } from './sources/module';
import { createObsidianSource } from './sources/obsidian/module';
import { RunSlots } from './sources/runSlots';

const dbs: Db[] = [];
const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  send.mockClear();
  for (const db of dbs.splice(0)) db.close();
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});
function memoryDb(): Db {
  const db = open(':memory:');
  dbs.push(db);
  return db;
}
const announced = (): string[] =>
  send.mock.calls
    .filter(([kind]) => kind === 'onSourceDataChanged')
    .map(([, event]) => (event as { accountId: string }).accountId);
const spec = (value: object): BackfillSpec => value as unknown as BackfillSpec;
/** A coordinator that settles every run with `outcome`, never running the work (the worker is not under test). */
const coordinator = (outcome: () => Promise<RunBackfillResult>): SourceSyncCoordinator =>
  ({ run: () => outcome() }) as unknown as SourceSyncCoordinator;

describe('runs', () => {
  it('a run announces each account it changed, within one coalescing window', async () => {
    vi.useFakeTimers();
    const owner = createSourceBackfill({
      db: memoryDb,
      coordinator: coordinator(async () => ({ changedAccounts: ['G1', 'G2'] }) as RunBackfillResult),
    });
    await owner.run(spec({ kind: 'gmail', sourceAccount: { id: 'G1' } }), undefined, 'automatic');
    expect(announced()).toEqual([]);
    await vi.advanceTimersByTimeAsync(150);
    expect(announced()).toEqual(['G1', 'G2']);
  });

  it('a failed run announces the accounts it committed, and a crashed one every account of its source', async () => {
    vi.useFakeTimers();
    const db = memoryDb();
    const a = ensureSourceAccount(db, 'imessage', 'store-a');
    const b = ensureSourceAccount(db, 'imessage', 'store-b');
    let error: Error = Object.assign(new Error('partial'), { changedAccounts: [a.id] });
    const owner = createSourceBackfill({
      db: () => db,
      coordinator: coordinator(async () => {
        throw error;
      }),
    });
    await expect(owner.run(spec({ kind: 'imessage', sourceAccount: { id: a.id } }))).rejects.toThrow('partial');
    await vi.advanceTimersByTimeAsync(150);
    expect(announced()).toEqual([a.id]);
    send.mockClear();
    error = new Error('backfill worker exited (code 1)');
    await expect(owner.run(spec({ kind: 'imessage', sourceAccount: { id: a.id } }))).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(150);
    expect(announced().sort()).toEqual([a.id, b.id].sort());
  });

  it('Gmail file copies announce; iMessage, WhatsApp and Slack file copies and Free up space do not, by design', async () => {
    vi.useFakeTimers();
    const owner = createSourceBackfill({
      db: memoryDb,
      coordinator: coordinator(async () => ({ changedAccounts: ['X'] }) as RunBackfillResult),
    });
    await owner.run(spec({ kind: 'gmail', step: 'files', sourceAccount: { id: 'X' } }), undefined, 'automatic');
    await vi.advanceTimersByTimeAsync(150);
    expect(announced()).toEqual(['X']);
    send.mockClear();
    for (const quiet of [
      { kind: 'imessage', step: 'files', sourceAccount: { id: 'X' } },
      { kind: 'whatsapp', step: 'files', sourceAccount: { id: 'X' } },
      { kind: 'slack', step: 'files', sourceAccount: { id: 'X' } },
      { kind: 'slack', step: 'free-files', sourceAccount: { id: 'X' } },
    ])
      await owner.run(spec(quiet), undefined, 'automatic');
    await vi.advanceTimersByTimeAsync(150);
    expect(announced()).toEqual([]);
  });
});

it('a delete Disconnect, wired as main wires it, tells open views the account changed', async () => {
  vi.useFakeTimers();
  vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
  try {
    const db = memoryDb();
    const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:gone');
    const backfill = createSourceBackfill({ db: () => db, coordinator: new SourceSyncCoordinator() });
    const states = new Map<string, ConnectorState>();
    const ctx: SourceContext = {
      db,
      runs: new RunSlots(),
      connectorStatus: states,
      setStatus: createConnectorStatusSetter(
        states,
        createConnectorStatusNotifier(() => undefined),
      ),
      backfill: async () => {
        throw new Error('unused');
      },
      scheduledAborts: new Map(),
      scheduledSettlements: new Map(),
      stopScheduled: async () => undefined,
      statusChanged: vi.fn(),
    };
    const modules = Object.fromEntries(
      SOURCE_KINDS.map((kind): [SourceKind, SourceModule] => [
        kind,
        {
          kind,
          connect: vi.fn(async () => ({ id: kind, status: 'connected' as const })),
          retention: { quiesce: vi.fn(async () => {}), release: vi.fn(), cleanupFiles: vi.fn(async () => {}) },
        },
      ]),
    ) as Record<SourceKind, SourceModule>;
    const control = createSourceControl({
      ctx,
      modules,
      coordinator: new SourceSyncCoordinator(),
      scheduler: () => null,
      metadata: () => {
        throw new Error('unused');
      },
      backfillClient: () => {
        throw new Error('unused');
      },
      announceSourceChange: backfill.announceSourceChange,
    });
    await control.operations.disconnect('apple-calendar', { retention: 'delete', accountId: account.id });
    await vi.advanceTimersByTimeAsync(150);
    expect(announced()).toContain(account.id);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('Inbox read state announces the record’s account', async () => {
  const db = memoryDb();
  const record = seedRecord(db, 'gmail', 'one');
  const announce = vi.fn();
  const ipc = createContentIpc({
    db: () => db,
    announceSourceChange: announce,
    reader: () => {
      throw new Error('unused');
    },
    filesRoot: () => '/unused',
    reveal: () => undefined,
    summary: (s) => s,
    retry: {
      appleMail: vi.fn(),
      gmail: vi.fn(),
      imessage: vi.fn(),
      whatsapp: vi.fn(),
      slack: vi.fn(),
      outlookMail: vi.fn(),
    },
  });
  // The write waits for the lock without holding the window (writeRetry.ts), so the announce follows it.
  await ipc.setRecordRead({} as never, record.id, true);
  expect(announce).toHaveBeenCalledWith(record.account_id);
});

// Value: protects=a read choice on a record that is gone (deleted by a Disconnect meanwhile) still fails visibly instead of answering as if it were saved; fails_when=the handler stops checking the retried write's result, so the window's Mark unread reports success while nothing was stored; why_new=the found check now reads the value writeWithoutHolding resolves with (refactoring-roadmap-2026-10 D8), deferred to TODOS.md P3 as trivial; seam=none
it('Inbox read state refuses a record that no longer exists, writing and announcing nothing', async () => {
  const db = memoryDb();
  const announce = vi.fn();
  const ipc = createContentIpc({
    db: () => db,
    announceSourceChange: announce,
    reader: () => {
      throw new Error('unused');
    },
    filesRoot: () => '/unused',
    reveal: () => undefined,
    summary: (s) => s,
    retry: {
      appleMail: vi.fn(),
      gmail: vi.fn(),
      imessage: vi.fn(),
      whatsapp: vi.fn(),
      slack: vi.fn(),
      outlookMail: vi.fn(),
    },
  });
  await expect(ipc.setRecordRead({} as never, 'gmail:gone', false)).rejects.toThrow('Record not found');
  expect(announce).not.toHaveBeenCalled();
  expect(db.prepare('SELECT count(*) FROM record_read_state').pluck().get()).toBe(0);
});

it('an Obsidian vault context change tells the window at once, before its relabel run', async () => {
  let relabelStarted = false;
  let openRelabel: () => void = () => undefined;
  const relabelGate = new Promise<void>((done) => {
    openRelabel = done;
  });
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-coverage-events-')));
  roots.push(root);
  const vault = join(root, 'Notes');
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(vault, '.obsidian', 'app.json'), '{}');
  writeFileSync(join(vault, 'a.md'), 'alpha');
  const db = open(join(root, 'brief.db'));
  dbs.push(db);
  const connectorStatus = new Map<string, ConnectorState>();
  const runs = new RunSlots();
  const ctx: SourceContext = {
    db,
    runs,
    connectorStatus,
    setStatus: createConnectorStatusSetter(
      connectorStatus,
      createConnectorStatusNotifier(() => undefined),
    ),
    backfill: (async (s: BackfillSpec, signal?: AbortSignal) => {
      if (s.kind !== 'obsidian') throw new Error('unexpected spec');
      const o = { accountId: s.sourceAccount.id, signal: signal ?? new AbortController().signal };
      if (s.step !== 'relabel') return runObsidianSource(db, o);
      relabelStarted = true;
      await relabelGate;
      return runObsidianRelabel(db, o);
    }) as unknown as SourceContext['backfill'],
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
    statusChanged: vi.fn(),
  };
  const source = createObsidianSource(ctx, { pickFolder: async () => vault });
  await source.module.connect({});
  for (const key of runs.keys('obsidian:')) await runs.running(key);
  const accountId = (db.prepare("SELECT id FROM source_accounts WHERE source='obsidian'").get() as { id: string }).id;
  vi.mocked(ctx.statusChanged!).mockClear();
  await source.setContext(accountId, 'work');
  // The relabel run has started and is held: only setContext itself can have told the window.
  expect(relabelStarted).toBe(true);
  expect(ctx.statusChanged).toHaveBeenCalledTimes(1);
  openRelabel();
  for (const key of runs.keys('obsidian:')) await runs.running(key);
});
