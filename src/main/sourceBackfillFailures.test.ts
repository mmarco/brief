/**
 * A failed run tells main which account failed and why (add-browser-session-sources D7, D17): main moves a browser
 * account whose session ended to "Sign-in needed" and offers Repair sign-ins. A cancelled run reports nothing.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('./ipc/events.js', () => ({ sendToWindows: vi.fn() }));
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  utilityProcess: {},
  BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('./env.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./env')>()),
  dbPath: () => '/unused/brief.db',
  connectorStateDir: () => '/unused/connector-state',
  phoneRegion: () => 'US',
}));
import { open, type Db } from '../db/index';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import { initializeSourceSyncSchedule, listSourceSyncHealth } from '../db/source/sourceSyncSchedule';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../shared/node/browser-session/errors';
import type { BackfillSpec, RunBackfillResult } from './workers/backfill-protocol';
import type { BackfillClient } from './workers/backfill-client';
import { createSourceBackfill } from './sourceBackfill';
import { SourceSyncCoordinator } from './sourceSyncCoordinator';

const spec = (value: object): BackfillSpec => value as unknown as BackfillSpec;

/** A source backfill whose worker gives the answers of `answers` in order: an Error is thrown, a result is returned. */
function explicitRuns(db: Db, answers: Array<Error | Partial<RunBackfillResult>>) {
  return createSourceBackfill({
    db: () => db,
    coordinator: new SourceSyncCoordinator(),
    createClient: () =>
      ({
        run: async () => {
          const answer = answers.shift();
          if (answer instanceof Error) throw answer;
          return { batchesProcessed: 1, contactsSeen: 0, contentSeen: 0, durationMs: 1, ...answer };
        },
      }) as unknown as BackfillClient,
  });
}

describe('createSourceBackfill records the outcome of an explicit run (make-source-imports-resilient D10)', () => {
  it.each([
    ['Connect', 'manual'],
    ['Reimport', 'manual'],
    ['the launch resume', 'boot'],
  ] as const)('records a failed %s run of Google Contacts and never blocks the row', async (_run, priority) => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'google-contacts', 'contacts@example.test');
      const connection = setSourceEnabled(db, account.id, true);
      expect(listSourceSyncHealth(db)).toEqual([]);
      const run = spec({
        kind: 'google-contacts',
        sourceAccount: { id: account.id, key: account.account_key, generation: connection.generation },
      });
      const owner = explicitRuns(db, [new BrowserSignInNeededError(), {}]);
      const before = Date.now();
      await expect(owner.run(run, undefined, priority)).rejects.toBeInstanceOf(BrowserSignInNeededError);
      const failed = listSourceSyncHealth(db)[0]!;
      expect(failed).toMatchObject({ account_id: account.id, error_code: 'sign-in-needed', blocked_reason: null });
      expect(failed.failure_count).toBe(1);
      expect(failed.failed_at).toBeGreaterThanOrEqual(before);
      await owner.run(run, undefined, priority);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: null, failed_at: null, blocked_reason: null });
    } finally {
      db.close();
    }
  });

  it('clears the failure of an explicit run with a later yielded run, for a source with no account in its spec', async () => {
    const db = open(':memory:');
    try {
      const notes = ensureSourceAccount(db, 'apple-notes', 'icloud:apple@example.com');
      setSourceEnabled(db, notes.id, true);
      initializeSourceSyncSchedule(db);
      const run = spec({ kind: 'apple-notes', sourceModel: { activate: false } });
      const owner = explicitRuns(db, [new BrowserNeedsUpdateError('icloud.notes-zone'), { yielded: true }]);
      await expect(owner.run(run, undefined, 'boot')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        account_id: notes.id,
        error_code: 'needs-update',
        blocked_reason: null,
      });
      expect(listSourceSyncHealth(db)[0]?.failed_at).not.toBeNull();
      await owner.run(run, undefined, 'boot');
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: null, failed_at: null });
    } finally {
      db.close();
    }
  });

  it('records the failed account of a store run that otherwise completed', async () => {
    const db = open(':memory:');
    try {
      const mail = ensureSourceAccount(db, 'apple-mail', 'icloud:apple@example.com');
      const { generation } = setSourceEnabled(db, mail.id, true);
      const owner = explicitRuns(db, [
        { accountOutcomes: [{ accountId: mail.id, generation, state: 'failed', errorCode: 'source-check-failed' }] },
      ]);
      await owner.run(spec({ kind: 'apple-mail', sourceModel: { activate: false } }), undefined, 'manual');
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        account_id: mail.id,
        error_code: 'source-check-failed',
        blocked_reason: null,
        failure_count: 1,
      });
    } finally {
      db.close();
    }
  });
});

describe('createSourceBackfill onRunFailure', () => {
  it('reports the source, the account and the error of a failed run, and nothing for a cancelled one', async () => {
    const db = open(':memory:');
    try {
      const failures: Array<[string, string, unknown]> = [];
      const error = new BrowserSignInNeededError();
      const owner = createSourceBackfill({
        db: () => db,
        coordinator: {
          run: async () => {
            throw error;
          },
        } as unknown as SourceSyncCoordinator,
        onRunFailure: (source, accountId, err) => void failures.push([source, accountId, err]),
      });
      await expect(owner.run(spec({ kind: 'gmail', step: 'metadata', sourceAccount: { id: 'G1' } }))).rejects.toBe(
        error,
      );
      expect(failures).toEqual([['gmail', 'G1', error]]);
      const aborted = new AbortController();
      aborted.abort();
      await expect(
        owner.run(spec({ kind: 'gmail', step: 'metadata', sourceAccount: { id: 'G1' } }), aborted.signal),
      ).rejects.toBe(error);
      expect(failures).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('reports the enabled Apple Account of an Apple Mail or Apple Notes run, which names no account in its spec', async () => {
    // Task 17.13: these 2 specs run the one Apple Account (D2) without its id. A changed page must still move that
    // account to needs-update and record the stop, or the source stays blocked while the account reads connected.
    const db = open(':memory:');
    try {
      const mail = ensureSourceAccount(db, 'apple-mail', 'icloud:apple@example.com');
      const notes = ensureSourceAccount(db, 'apple-notes', 'icloud:apple@example.com');
      ensureSourceAccount(db, 'apple-mail', 'icloud:old@example.com');
      setSourceEnabled(db, mail.id, true);
      setSourceEnabled(db, notes.id, true);
      const failures: Array<[string, string, unknown]> = [];
      const error = new BrowserNeedsUpdateError('icloud.mail-list');
      const owner = createSourceBackfill({
        db: () => db,
        coordinator: {
          run: async () => {
            throw error;
          },
        } as unknown as SourceSyncCoordinator,
        onRunFailure: (source, accountId, err) => void failures.push([source, accountId, err]),
      });
      await expect(owner.run(spec({ kind: 'apple-mail', sourceModel: { activate: false } }))).rejects.toBe(error);
      await expect(owner.run(spec({ kind: 'apple-notes', sourceModel: { activate: false } }))).rejects.toBe(error);
      expect(failures).toEqual([
        ['apple-mail', mail.id, error],
        ['apple-notes', notes.id, error],
      ]);
    } finally {
      db.close();
    }
  });
});
