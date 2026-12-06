import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('./ipc/events.js', () => ({ sendToWindows: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  utilityProcess: {},
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('./env.js', () => ({ connectorStateDir: () => '/unused', dbPath: () => ':memory:', phoneRegion: () => '' }));
const dispatch = vi.hoisted(() => ({ inProcess: vi.fn() }));
vi.mock('./sourceDispatch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sourceDispatch.js')>();
  return { ...actual, runTrackedSourceSpec: dispatch.inProcess };
});
import { open, type Db } from '../db/index.js';
import { activateGmail, finishGmailImport } from '../db/gmail/gmailAccounts.js';
import { noteRunActivity } from '../shared/node/runActivity.js';
import type { ImportProgressReport } from '../shared/web/importProgress.js';
import { ImportProgressStore } from './importProgressStore.js';
import { createSourceBackfill } from './sourceBackfill.js';
import type { SourceSyncCoordinator } from './sourceSyncCoordinator.js';
import type { BackfillClient, BackfillClientOptions } from './workers/backfill-client.js';
import type { BackfillSpec, RunBackfillResult } from './workers/backfill-protocol.js';

const RESULT: RunBackfillResult = { batchesProcessed: 1, contactsSeen: 0, contentSeen: 1, durationMs: 1 };
const coordinator = {
  run: (_k: unknown, _l: unknown, _i: unknown, fn: () => unknown) => fn(),
} as unknown as SourceSyncCoordinator;
const reading = (count: number): ImportProgressReport[] => [
  { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count } } },
];

function setup(
  work: (spec: BackfillSpec, report: (r: ImportProgressReport[]) => void, db: Db) => Promise<RunBackfillResult>,
) {
  const db = open(':memory:');
  const account = activateGmail(db, 'a@example.com', 0);
  const store = new ImportProgressStore();
  let options: BackfillClientOptions | undefined;
  const owner = createSourceBackfill({
    db: () => db,
    coordinator,
    importProgress: store,
    createClient: (opts) => {
      options = opts;
      return {
        run: (spec: BackfillSpec) => work(spec, (imports) => options?.onSourceProgress?.({ spec, imports }), db),
      } as unknown as BackfillClient;
    },
  });
  const spec = (over: Partial<Extract<BackfillSpec, { kind: 'gmail' }>> = {}): BackfillSpec =>
    ({ kind: 'gmail', sourceAccount: account, ...over }) as BackfillSpec;
  return { db, account, store, owner, spec };
}

afterEach(() => {
  delete process.env.BRIEF_BACKFILL_IN_PROCESS;
  dispatch.inProcess.mockReset();
});

describe('main feeds the import progress store', () => {
  it('begins an import entry when the account phase is importing', async () => {
    const { store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(40));
      return { ...RESULT, yielded: true };
    });
    await owner.run(spec());
    expect(store.view('gmail', account.id)).toMatchObject({ step: 'reading', read: { count: 40 }, readingDone: false });
  });

  it('a routine check of a complete account opens no entry', async () => {
    const { db, store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(41));
      return RESULT;
    });
    finishGmailImport(db, account.id);
    await owner.run(spec());
    expect(store.view('gmail', account.id)).toBeNull();
  });

  it('a Reimport opens the entry for a complete account', async () => {
    const { db, store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(3));
      return { ...RESULT, yielded: true };
    });
    finishGmailImport(db, account.id);
    store.markImport('gmail', account.id);
    await owner.run(spec());
    expect(store.view('gmail', account.id)?.read.count).toBe(3);
  });

  it('reports from a files-phase run do not open or change the entry', async () => {
    const { store, owner, spec, account } = setup(async (s, report) => {
      report(reading('step' in s && s.step === 'files' ? 999 : 10));
      return { ...RESULT, yielded: true };
    });
    await owner.run(spec());
    await owner.run(spec({ step: 'files' }));
    expect(store.view('gmail', account.id)?.read.count).toBe(10);
  });

  it('a settled run whose account phase is no longer importing marks reading-done', async () => {
    const { store, owner, spec, account } = setup(async (_s, report, db) => {
      report(reading(70));
      finishGmailImport(db, account.id);
      return RESULT;
    });
    await owner.run(spec());
    expect(store.view('gmail', account.id)).toMatchObject({ step: 'preparing-search', readingDone: true });
  });

  it('a yielded Reimport dispatch keeps reading although the durable state reads complete', async () => {
    const { db, store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(8));
      return { ...RESULT, yielded: true };
    });
    finishGmailImport(db, account.id);
    store.markImport('gmail', account.id);
    await owner.run(spec());
    expect(store.view('gmail', account.id)).toMatchObject({ step: 'reading', readingDone: false });
  });

  it('an account whose outcome failed inside a run that settled is marked failed', async () => {
    const { store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(4));
      return {
        ...RESULT,
        accountOutcomes: [{ accountId: account.id, generation: 1, state: 'failed', errorCode: 'x' }],
      };
    });
    await owner.run(spec());
    expect(store.view('gmail', account.id)?.failed).toBe(true);
  });

  it('a thrown run marks failed, an aborted one clears', async () => {
    let fail: Error = new Error('boom');
    const { store, owner, spec, account } = setup(async (_s, report) => {
      report(reading(12));
      throw fail;
    });
    await expect(owner.run(spec())).rejects.toThrow('boom');
    expect(store.view('gmail', account.id)).toMatchObject({ failed: true, read: { count: 12 } });
    fail = Object.assign(new Error('aborted'), { name: 'AbortError' });
    await expect(owner.run(spec())).rejects.toThrow('aborted');
    expect(store.view('gmail', account.id)).toBeNull();
  });

  it('the in-process arm feeds the same store', async () => {
    process.env.BRIEF_BACKFILL_IN_PROCESS = '1';
    dispatch.inProcess.mockImplementation(async () => {
      noteRunActivity({ step: 'reading', read: { noun: 'messages', count: 5 } });
      return { type: 'backfill', result: { ...RESULT, yielded: true } };
    });
    const { store, owner, spec, account } = setup(async () => RESULT);
    await owner.run(spec());
    expect(store.view('gmail', account.id)?.read.count).toBe(5);
  });
});
