import { afterEach, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({
  app: { getPath: () => '/unused', getLocaleCountryCode: () => 'US' },
  utilityProcess: {},
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('./ipc/events.js', () => ({ sendToWindows: vi.fn() }));
vi.mock('./sourceDispatch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sourceDispatch')>()),
  runTrackedSourceSpec: vi.fn(),
  runSourceSpec: vi.fn(),
}));
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
} from '../db/source/sourceSyncSchedule';
import { seedRecord } from '../db/rag/testing';
import { createSourceBackfill } from './sourceBackfill';
import { SourceSyncCoordinator } from './sourceSyncCoordinator';
import { SourceSyncScheduler } from './sourceSyncScheduler';
import { sourceSyncPort } from './sourceSyncRuntime';
import { runTrackedSourceSpec } from './sourceDispatch';
import type { BackfillSpec } from './workers/backfill-protocol';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(100000);
  vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
  const db = open(':memory:');
  const account = ensureSourceAccount(db, 'gmail', 'owned@example.test');
  const connection = setSourceEnabled(db, account.id, true);
  seedRecord(db, 'gmail', 'kept-message', { accountId: account.id });
  initializeSourceSyncSchedule(db);
  recordSourceSyncOutcome(db, account.id, connection.generation, {
    state: 'completed',
    checkedAt: 100,
    nextEligibleAt: 200,
  });
  recordSourceSyncOutcome(db, account.id, connection.generation, {
    state: 'blocked',
    reason: 'unavailable',
    errorCode: 'source-check-failed',
  });
  const spec: BackfillSpec = {
    kind: 'gmail',
    step: 'metadata',
    sourceAccount: { id: account.id, key: account.account_key, generation: connection.generation },
    workDomains: [],
    browser: {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'google', accountKey: account.account_key },
      origins: PROVIDER_ORIGINS.google,
    },
  };
  const owner = createSourceBackfill({ db: () => db, coordinator: new SourceSyncCoordinator() });
  return { db, account, connection, spec, owner };
}
it('a real explicit backfill catch replaces stale Gmail block and the timer resumes without losing records', async () => {
  const { db, account, spec, owner } = setup();
  let scheduler: SourceSyncScheduler | undefined;
  try {
    const records = db.prepare('SELECT id,revision,payload_hash FROM source_records ORDER BY id').all();
    const accountCount = db.prepare('SELECT count(*) FROM source_accounts').pluck().get();
    vi.mocked(runTrackedSourceSpec).mockRejectedValue(
      Object.assign(new Error('private'), { name: 'GmailRateLimitError', retryAfterMs: 60000 }),
    );
    await expect(owner.run(spec, undefined, 'boot')).rejects.toThrow('private');
    const health = listSourceSyncHealth(db)[0]!;
    expect(health).toMatchObject({
      blocked_reason: null,
      error_code: 'gmail-rate-limited',
      failure_count: 1,
      last_success_at: 100,
      last_attempt_at: 100000,
    });
    expect(health.next_eligible_at).toBe(160000);
    const run = vi.fn(async () => ({ state: 'completed' as const }));
    scheduler = new SourceSyncScheduler(
      {
        now: () => Date.now(),
        random: () => 0.5,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
      },
      sourceSyncPort(db, { executionKey: (_source, id) => `gmail:${id}`, run }),
    );
    scheduler.start();
    await vi.advanceTimersByTimeAsync(59999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(listSourceSyncHealth(db)[0]).toMatchObject({
      blocked_reason: null,
      error_code: null,
      last_success_at: 160000,
      failure_count: 0,
    });
    expect(db.prepare('SELECT id,revision,payload_hash FROM source_records ORDER BY id').all()).toEqual(records);
    expect(db.prepare('SELECT count(*) FROM source_accounts').pluck().get()).toBe(accountCount);
    expect(db.prepare('SELECT count(*) FROM gmail_messages WHERE account_id=?').pluck().get(account.id)).toBe(1);
  } finally {
    scheduler?.stop();
    db.close();
  }
});
it.each(['cancelled', 'files', 'stale', 'disabled', 'automatic'] as const)(
  '%s work cannot reopen a blocked account',
  async (mode) => {
    const { db, account, spec, owner } = setup();
    try {
      if (mode === 'stale' || mode === 'disabled') setSourceEnabled(db, account.id, false);
      if (mode === 'stale') setSourceEnabled(db, account.id, true);
      const before = db.prepare('SELECT * FROM source_sync_schedule').all();
      const error = Object.assign(new Error('private'), {
        name: mode === 'cancelled' ? 'AbortError' : 'GmailApiError',
      });
      vi.mocked(runTrackedSourceSpec).mockRejectedValue(error);
      await expect(
        owner.run(
          mode === 'files' ? { ...spec, step: 'files' } : spec,
          undefined,
          mode === 'automatic' ? 'automatic' : 'boot',
        ),
      ).rejects.toThrow();
      expect(db.prepare('SELECT * FROM source_sync_schedule').all()).toEqual(before);
    } finally {
      db.close();
    }
  },
);
it.each([
  ['Error', 'slack-invalid-auth'],
  ['Error', 'permission-denied'],
] as const)('records %s %s of an explicit run as a failure and never blocks the row (D10)', async (_name, code) => {
  // make-source-imports-resilient D10: a failure of a Connect, a Reimport or the launch resume never blocks the row.
  // The browser account state shows a lost sign-in; a scheduled check that fails the same way still blocks.
  const { db, spec, owner } = setup();
  try {
    vi.mocked(runTrackedSourceSpec).mockRejectedValue(Object.assign(new Error('private'), { name: 'Error', code }));
    await expect(owner.run(spec, undefined, 'boot')).rejects.toThrow();
    expect(listSourceSyncHealth(db)[0]).toMatchObject({
      blocked_reason: null,
      error_code: code,
      failure_count: 1,
      last_success_at: 100,
    });
  } finally {
    db.close();
  }
});

it('a cancellation during an attempted check cannot clear the stale block', async () => {
  const { db, spec, owner } = setup();
  const abort = new AbortController();
  try {
    const before = db.prepare('SELECT * FROM source_sync_schedule').all();
    vi.mocked(runTrackedSourceSpec).mockImplementation(async () => {
      abort.abort();
      throw Object.assign(new Error('private'), { name: 'GmailApiError' });
    });
    await expect(owner.run(spec, abort.signal, 'boot')).rejects.toThrow();
    expect(db.prepare('SELECT * FROM source_sync_schedule').all()).toEqual(before);
  } finally {
    db.close();
  }
});

it('scheduled Gmail failures log the same closed diagnostic without provider text', async () => {
  const { db, spec, owner } = setup();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const diagnostic = {
      status: 429,
      exitCode: 7,
      operation: 'getProfile',
      reason: 'rate-limit',
      attempts: 6,
      retryAfterMs: 0,
    };
    vi.mocked(runTrackedSourceSpec).mockRejectedValue(
      Object.assign(new Error('sentinel-private-provider'), {
        name: 'GmailRateLimitError',
        gmailDiagnostic: diagnostic,
      }),
    );
    await expect(owner.run(spec, undefined, 'automatic')).rejects.toThrow();
    const output = JSON.stringify(warn.mock.calls);
    expect(output).toContain('gmail-rate-limited');
    expect(output).toContain('getProfile');
    expect(output).toContain('429');
    expect(output).not.toContain('sentinel-private');
  } finally {
    warn.mockRestore();
    db.close();
  }
});
