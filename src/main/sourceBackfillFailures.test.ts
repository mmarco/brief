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
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import { browserAccountState, setBrowserAccountState } from '../db/browser/browserAccounts';
import { recordBrowserFailure } from './browser-session/repairIpc';
import { recordBrowserStopSource } from './browser-session/updateCheck';
import { recordBrowserRunStop } from './browser-session/runFailure';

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

  it('keeps a source warning through yield and clears it after the failed operation succeeds', async () => {
    const db = open(':memory:');
    try {
      const notes = ensureSourceAccount(db, 'apple-notes', 'icloud:apple@example.com');
      setSourceEnabled(db, notes.id, true);
      initializeSourceSyncSchedule(db);
      const run = spec({ kind: 'apple-notes', sourceModel: { activate: false } });
      const owner = explicitRuns(db, [
        new BrowserNeedsUpdateError('icloud.notes-zone'),
        { yielded: true },
        { yielded: true, accountOutcomes: [], readOperations: ['icloud.notes-zone'] },
        { readOperations: ['icloud.notes-zone'] },
      ]);
      await expect(owner.run(run, undefined, 'boot')).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        account_id: notes.id,
        error_code: 'source-needs-update',
        recovery_operation: 'icloud.notes-zone',
        blocked_reason: null,
      });
      expect(listSourceSyncHealth(db)[0]?.failed_at).not.toBeNull();
      await owner.run(run, undefined, 'boot');
      expect(listSourceSyncHealth(db)[0]?.error_code).toBe('source-needs-update');
      const failedAt = listSourceSyncHealth(db)[0]!.failed_at!;
      while (Date.now() <= failedAt) await new Promise((resolve) => setTimeout(resolve, 1));
      await owner.run(run, undefined, 'boot');
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: null, failed_at: null, last_success_at: null });
      await owner.run(run, undefined, 'boot');
      expect(listSourceSyncHealth(db)[0]).toMatchObject({ error_code: null, failed_at: null });
    } finally {
      db.close();
    }
  });

  it('credits a WhatsApp recovery read only after a sync and a committed message batch', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+15550001');
      const { generation } = setSourceEnabled(db, account.id, true);
      recordBrowserStopSource(db, account.id, 'needs-update');
      const check = spec({
        kind: 'whatsapp',
        step: 'messages',
        sourceAccount: { id: account.id, key: account.account_key, generation },
        browser: { purpose: 'check', account: { provider: 'whatsapp', accountKey: account.account_key } },
      });
      const owner = explicitRuns(db, [
        { yielded: true, batchesProcessed: 0, readOperations: ['whatsapp.sync'] },
        { yielded: true, readOperations: ['whatsapp.olderHistory'] },
        { yielded: true, readOperations: ['whatsapp.sync'] },
      ]);
      for (let i = 0; i < 2; i++) {
        const result = await owner.run(check, undefined, 'automatic');
        expect(result.accountOutcomes?.[0]?.recoveryOperation).toBeUndefined();
      }
      const result = await owner.run(check, undefined, 'automatic');
      expect(result.accountOutcomes?.[0]).toMatchObject({ state: 'yielded', recoveryOperation: 'whatsapp.sync' });
    } finally {
      db.close();
    }
  });

  it('gives a legacy Gmail check credit only for a validated mailbox page committed before yielding', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'a@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      recordBrowserStopSource(db, account.id, 'needs-update');
      const check = spec({
        kind: 'gmail',
        step: 'metadata',
        sourceAccount: { id: account.id, key: account.account_key, generation },
        browser: { purpose: 'check', account: { provider: 'google', accountKey: account.account_key } },
      });
      const owner = explicitRuns(db, [
        { yielded: true, batchesProcessed: 1, readOperations: ['gmail.profile'] },
        { yielded: true, batchesProcessed: 2, readOperations: ['items.message'] },
        { yielded: true, batchesProcessed: 2, readOperations: ['gmail.mailboxPage'] },
      ]);
      for (let i = 0; i < 2; i++) {
        const result = await owner.run(check, undefined, 'automatic');
        expect(result.accountOutcomes?.[0]?.recoveryOperation).toBeUndefined();
      }
      const result = await owner.run(check, undefined, 'automatic');
      expect(result.accountOutcomes).toContainEqual({
        accountId: account.id,
        generation,
        state: 'yielded',
        recoveryOperation: 'gmail.mailboxPage',
      });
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
  it('records a source warning once and leaves the shared browser account connected', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'one@example.test');
      const { generation } = setSourceEnabled(db, account.id, true);
      const identity = { provider: 'google' as const, accountKey: account.account_key };
      setBrowserAccountState(db, identity, 'connected', 1);
      const error = new BrowserNeedsUpdateError('gmail.list');
      const owner = createSourceBackfill({
        db: () => db,
        coordinator: new SourceSyncCoordinator(),
        createClient: () =>
          ({
            run: async () => {
              throw error;
            },
          }) as unknown as BackfillClient,
        onRunFailure: (source, accountId, dispatchedGeneration, failure) => {
          const stop = recordBrowserRunStop(db, source, accountId, dispatchedGeneration, failure);
          if (stop) recordBrowserFailure(db, stop.account, stop.category, Date.now());
        },
      });
      await expect(
        owner.run(
          spec({
            kind: 'gmail',
            step: 'metadata',
            sourceAccount: { id: account.id, key: account.account_key, generation },
            browser: {
              endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
              account: identity,
              origins: PROVIDER_ORIGINS.google,
            },
          }),
          undefined,
          'boot',
        ),
      ).rejects.toBe(error);
      expect(listSourceSyncHealth(db)[0]).toMatchObject({
        error_code: 'source-needs-update',
        recovery_operation: 'gmail.list',
        failure_count: 1,
      });
      expect(browserAccountState(db, identity)).toBe('connected');
    } finally {
      db.close();
    }
  });
  it('reports the source, the account and the error of a failed run, and nothing for a cancelled one', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'one@example.test');
      const connection = setSourceEnabled(db, account.id, true);
      const run = spec({
        kind: 'gmail',
        step: 'metadata',
        sourceAccount: { id: account.id, key: account.account_key, generation: connection.generation },
        browser: {
          endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
          account: { provider: 'google', accountKey: account.account_key },
          origins: PROVIDER_ORIGINS.google,
        },
      });
      const failures: Array<[string, string, number, unknown]> = [];
      const error = new BrowserSignInNeededError();
      const owner = createSourceBackfill({
        db: () => db,
        coordinator: new SourceSyncCoordinator(),
        createClient: () =>
          ({
            run: async () => {
              throw error;
            },
          }) as unknown as BackfillClient,
        onRunFailure: (source, accountId, generation, err) => void failures.push([source, accountId, generation, err]),
      });
      await expect(owner.run(run)).rejects.toBe(error);
      expect(failures).toEqual([['gmail', account.id, connection.generation, error]]);
      const aborted = new AbortController();
      aborted.abort();
      await expect(owner.run(run, aborted.signal)).rejects.toMatchObject({ name: 'AbortError' });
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
      const mailConnection = setSourceEnabled(db, mail.id, true);
      const notesConnection = setSourceEnabled(db, notes.id, true);
      const failures: Array<[string, string, number, unknown]> = [];
      const error = new BrowserNeedsUpdateError('icloud.mail-list');
      const owner = createSourceBackfill({
        db: () => db,
        coordinator: new SourceSyncCoordinator(),
        createClient: () =>
          ({
            run: async () => {
              throw error;
            },
          }) as unknown as BackfillClient,
        onRunFailure: (source, accountId, generation, err) => void failures.push([source, accountId, generation, err]),
      });
      const browser = {
        endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
        account: { provider: 'apple', accountKey: mail.account_key },
        origins: PROVIDER_ORIGINS.apple,
      };
      await expect(owner.run(spec({ kind: 'apple-mail', sourceModel: { activate: false }, browser }))).rejects.toBe(
        error,
      );
      await expect(owner.run(spec({ kind: 'apple-notes', sourceModel: { activate: false }, browser }))).rejects.toBe(
        error,
      );
      expect(failures).toEqual([
        ['apple-mail', mail.id, mailConnection.generation, error],
        ['apple-notes', notes.id, notesConnection.generation, error],
      ]);
    } finally {
      db.close();
    }
  });
});
