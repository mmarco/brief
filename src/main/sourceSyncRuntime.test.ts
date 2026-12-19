import { it, expect, vi } from 'vitest';
import { open } from '../db';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  recordSourceSyncOutcome,
} from '../db/source/sourceSyncSchedule';
import { recordExplicitSyncResult, sourceSyncPort as hostSourceSyncPort, syncRunFailure } from './sourceSyncRuntime';
import { SourceSyncScheduler, retryDelayMs } from './sourceSyncScheduler';
import { runStalledError } from './workers/backfill-client';
import { BrowserNeedsUpdateError } from '../shared/node/browser-session/errors';
import { listSourceSyncSnapshots } from '../db/source/sourceSyncStatus';
import { activateGoogleDrive } from '../db/google/googleDriveAccounts';
import { GoogleDriveError, type GoogleDriveSourceClient } from '../connectors/google-drive/source-client';
import { runGoogleDriveSource } from './googleDriveSourceDriver';

// These existing scheduler scenarios describe Mac source acquisition.
const sourceSyncPort = (
  db: Parameters<typeof hostSourceSyncPort>[0],
  adapter: Parameters<typeof hostSourceSyncPort>[1],
  random?: () => number,
) => hostSourceSyncPort(db, adapter, random, 'darwin');

for (const outcome of ['completed', 'yielded', 'file-only', 'stale', 'disabled'] as const)
  it(`Apple Mail recovery from a discovery block: ${outcome}`, () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'apple-mail', 'mail:recovery');
      const connection = setSourceEnabled(db, account.id, true);
      if (outcome === 'stale') {
        setSourceEnabled(db, account.id, false);
        setSourceEnabled(db, account.id, true);
      }
      initializeSourceSyncSchedule(db);
      recordSourceSyncOutcome(db, account.id, getSourceConnection(db, account.id).generation, {
        state: 'blocked',
        reason: 'unavailable',
        errorCode: 'mail-account-unavailable',
      });
      if (outcome === 'disabled') setSourceEnabled(db, account.id, false);
      const health = () => db.prepare('SELECT * FROM source_sync_schedule WHERE account_id=?').get(account.id);
      const before = health();
      recordExplicitSyncResult(
        db,
        {
          kind: 'apple-mail',
          backfillDays: 365,
          workDomains: [],
          sourceModel: { activate: false, controlGeneration: 0, step: outcome === 'file-only' ? 'files' : 'metadata' },
          browser: {
            endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
            account: { provider: 'apple', accountKey: 'me@icloud.example' },
            origins: PROVIDER_ORIGINS.apple,
          },
        },
        {
          batchesProcessed: 1,
          contentSeen: 0,
          contactsSeen: 0,
          durationMs: 1,
          accountOutcomes: [
            {
              accountId: account.id,
              generation: connection.generation,
              state: outcome === 'yielded' ? 'yielded' : 'completed',
              checkedAt: 1000,
            },
          ],
        },
        1000,
      );
      if (outcome === 'completed' || outcome === 'yielded')
        expect(health()).toMatchObject({
          error_code: null,
          blocked_reason: null,
          last_success_at: outcome === 'completed' ? 1000 : null,
          next_eligible_at: outcome === 'completed' ? 301000 : 1000,
        });
      else expect(health()).toEqual(before);
    } finally {
      db.close();
    }
  });

it('settles store siblings independently and rejects late status after Disconnect', async () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-mail', 'mail:a');
    const b = ensureSourceAccount(db, 'apple-mail', 'mail:b');
    const ac = setSourceEnabled(db, a.id, true),
      bc = setSourceEnabled(db, b.id, true);
    const port = sourceSyncPort(db, {
      executionKey: () => 'apple-mail-store:test',
      run: async () => ({ state: 'completed' }),
    });
    const key = port.due().find((row) => row.accountId === a.id)!;
    expect(port.attempt(key, 100)).toBe(true);
    port.settle(
      key,
      {
        state: 'failed',
        accountOutcomes: [
          { accountId: a.id, generation: ac.generation, state: 'completed', checkedAt: 110 },
          { accountId: b.id, generation: bc.generation, state: 'failed', errorCode: 'mail-store-unavailable' },
        ],
      },
      130,
      120,
    );
    expect(listSourceSyncHealth(db).find((row) => row.account_id === a.id)).toMatchObject({
      last_success_at: 110,
      failure_count: 0,
      next_eligible_at: 120 + 5 * 60_000,
    });
    expect(listSourceSyncHealth(db).find((row) => row.account_id === b.id)).toMatchObject({
      last_success_at: null,
      failure_count: 1,
      error_code: 'mail-store-unavailable',
      next_eligible_at: 130,
    });
    setSourceEnabled(db, a.id, false);
    port.settle(key, { state: 'completed' }, 999, 999);
    expect(getSourceConnection(db, a.id).enabled).toBe(0);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === a.id)).toBeUndefined();
  } finally {
    db.close();
  }
});
it('records only terminal manual metadata checks, never a file batch or yielded slice', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'gmail', 'me@example.test');
    const c = setSourceEnabled(db, a.id, true);
    const spec = {
      kind: 'gmail' as const,
      sourceAccount: { id: a.id, key: a.account_key, generation: c.generation },
      workDomains: [],
      browser: {
        endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
        account: { provider: 'google' as const, accountKey: a.account_key },
        origins: PROVIDER_ORIGINS.google,
      },
    };
    const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
    recordExplicitSyncResult(db, { ...spec, step: 'files' }, result, 100);
    expect(listSourceSyncHealth(db)).toEqual([]);
    recordExplicitSyncResult(db, { ...spec, step: 'metadata' }, { ...result, yielded: true }, 100);
    expect(listSourceSyncHealth(db)[0]?.last_success_at).toBeNull();
    recordExplicitSyncResult(db, { ...spec, step: 'metadata' }, result, 120);
    expect(listSourceSyncHealth(db)[0]).toMatchObject({ last_success_at: 120, next_eligible_at: 60_120 });
  } finally {
    db.close();
  }
});
it('an Outlook Mail file batch never records a check; its walk does (add-microsoft-outlook-mail)', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'outlook-mail', 'tenant:me@outlook.com');
    const c = setSourceEnabled(db, a.id, true);
    const spec = {
      kind: 'outlook-mail' as const,
      sourceAccount: { id: a.id, key: a.account_key, generation: c.generation },
      address: 'me@outlook.com',
      workDomains: [],
      browser: {
        endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
        account: { provider: 'microsoft' as const, accountKey: a.account_key },
        origins: { signIn: 'http://signin.microsoft.localhost:9', app: {}, siteDataDomains: [] },
      },
    };
    const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
    recordExplicitSyncResult(db, { ...spec, step: 'files' }, result, 100);
    expect(listSourceSyncHealth(db)).toEqual([]);
    recordExplicitSyncResult(db, { ...spec, step: 'metadata' }, result, 120);
    expect(listSourceSyncHealth(db)[0]).toMatchObject({ last_success_at: 120 });
  } finally {
    db.close();
  }
});
it('records a blocked check as its reason, keeps it out of automatic timing, and refuses a stale attempt', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'google-contacts', 'me@example.test');
    const c = setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: (source, id) => `${source}:${id}`,
      run: async () => ({ state: 'completed' }),
    });
    const key = port.due()[0]!;
    expect(port.attempt({ ...key, generation: c.generation + 1 }, 10)).toBe(false);
    expect(port.attempt(key, 10)).toBe(true);
    port.settle(key, { state: 'blocked', reason: 'reconnect-required', errorCode: 'sign-in-needed' }, 999, 20);
    expect(port.due()[0]).toMatchObject({ blockedReason: 'reconnect-required', nextEligibleAt: 0, lane: 'google' });
    expect(listSourceSyncSnapshots(db, 30)[0]).toMatchObject({
      status: 'reconnect-required',
      errorCode: 'sign-in-needed',
      lastAttemptAt: 10,
    });
    port.settle(key, { state: 'completed' }, 500, 40);
    expect(port.due()[0]).toMatchObject({ blockedReason: null, nextEligibleAt: 500 });
    expect(listSourceSyncHealth(db)[0]?.last_success_at).toBe(40);
  } finally {
    db.close();
  }
});
it('ignores committed page notices and never counts a yielded slice as a check', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-notes', 'notes:a');
    const c = setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: () => 'apple-notes-store:test',
      run: async () => ({ state: 'yielded' }),
    });
    const key = port.due()[0]!;
    port.settle(
      key,
      {
        state: 'yielded',
        reconciliationDueAt: 77,
        accountOutcomes: [
          { accountId: a.id, generation: c.generation, state: 'committed' },
          { accountId: a.id, generation: c.generation, state: 'yielded' },
        ],
      },
      999,
      50,
    );
    expect(listSourceSyncHealth(db)[0]).toMatchObject({
      last_success_at: null,
      next_eligible_at: 50,
      reconciliation_due_at: 77,
      failure_count: 0,
    });
  } finally {
    db.close();
  }
});
it('records explicit Contacts and iMessage completions with their own cadence and reconciliation', () => {
  const db = open(':memory:');
  try {
    const contacts = ensureSourceAccount(db, 'apple-contacts', 'contacts-store');
    const cc = setSourceEnabled(db, contacts.id, true);
    const messages = ensureSourceAccount(db, 'imessage', 'messages-store:/chat.db');
    const mc = setSourceEnabled(db, messages.id, true);
    const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
    recordExplicitSyncResult(
      db,
      {
        kind: 'apple-contacts',
        sourceModel: { accountId: contacts.id, generation: cc.generation },
        browser: {
          endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
          account: { provider: 'apple', accountKey: contacts.account_key },
          origins: PROVIDER_ORIGINS.apple,
        },
      },
      result,
      1_000,
    );
    recordExplicitSyncResult(
      db,
      {
        kind: 'imessage',
        sourceAccount: { id: messages.id, key: messages.account_key, generation: mc.generation },
        binaryPath: '/imsg',
        chatDbPath: '/chat.db',
        attachmentsRoot: '/a',
        step: 'messages',
      },
      result,
      1_000,
    );
    const health = listSourceSyncHealth(db);
    expect(health.find((row) => row.account_id === contacts.id)).toMatchObject({
      last_success_at: 1_000,
      next_eligible_at: 1_000 + 15 * 60_000,
      reconciliation_due_at: null,
    });
    expect(health.find((row) => row.account_id === messages.id)).toMatchObject({
      last_success_at: 1_000,
      next_eligible_at: 61_000,
      reconciliation_due_at: 1_000 + 15 * 60_000,
    });
    recordExplicitSyncResult(
      db,
      {
        kind: 'imessage',
        sourceAccount: { id: messages.id, key: messages.account_key, generation: mc.generation },
        binaryPath: '/imsg',
        chatDbPath: '/chat.db',
        attachmentsRoot: '/a',
        step: 'files',
      },
      result,
      5_000,
    );
    expect(listSourceSyncHealth(db).find((row) => row.account_id === messages.id)?.last_success_at).toBe(1_000);
  } finally {
    db.close();
  }
});
it('records failed siblings of a blocked store run as blocked with the store reason', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-mail', 'mail:a');
    const b = ensureSourceAccount(db, 'apple-mail', 'mail:b');
    const ac = setSourceEnabled(db, a.id, true),
      bc = setSourceEnabled(db, b.id, true);
    const port = sourceSyncPort(
      db,
      { executionKey: () => 'apple-mail-store:test', run: async () => ({ state: 'completed' }) },
      () => 0.5,
    );
    const key = port.due().find((row) => row.accountId === a.id)!;
    port.settle(
      key,
      {
        state: 'blocked',
        reason: 'permission-required',
        errorCode: 'permission-denied',
        accountOutcomes: [
          { accountId: a.id, generation: ac.generation, state: 'failed', errorCode: 'EPERM' },
          { accountId: b.id, generation: bc.generation, state: 'failed' },
        ],
      },
      999,
      100,
    );
    const health = listSourceSyncHealth(db);
    expect(health.find((row) => row.account_id === a.id)).toMatchObject({
      blocked_reason: 'permission-required',
      error_code: 'EPERM',
    });
    expect(health.find((row) => row.account_id === b.id)).toMatchObject({
      blocked_reason: 'permission-required',
      error_code: 'permission-denied',
    });
    expect(port.due().every((row) => row.blockedReason === 'permission-required')).toBe(true);
  } finally {
    db.close();
  }
});
it("classifies each failed store sibling by its own code, not by the run's first failure", () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-mail', 'mail:a');
    const b = ensureSourceAccount(db, 'apple-mail', 'mail:b');
    const ac = setSourceEnabled(db, a.id, true),
      bc = setSourceEnabled(db, b.id, true);
    const port = sourceSyncPort(
      db,
      { executionKey: () => 'apple-mail-store:test', run: async () => ({ state: 'completed' }) },
      () => 0.5,
    );
    const key = port.due().find((row) => row.accountId === a.id)!;
    const outcomes = [
      { accountId: a.id, generation: ac.generation, state: 'failed' as const, errorCode: 'mail-account-unavailable' },
      { accountId: b.id, generation: bc.generation, state: 'failed' as const, errorCode: 'mail-import-failed' },
    ];
    // The driver throws its first failure, so the run arrives blocked.
    port.settle(
      key,
      { state: 'blocked', reason: 'unavailable', errorCode: 'mail-account-unavailable', accountOutcomes: outcomes },
      999,
      100,
    );
    let health = listSourceSyncHealth(db);
    expect(health.find((row) => row.account_id === a.id)).toMatchObject({
      blocked_reason: 'unavailable',
      error_code: 'mail-account-unavailable',
    });
    expect(health.find((row) => row.account_id === b.id)).toMatchObject({
      blocked_reason: null,
      error_code: 'mail-import-failed',
      failure_count: 1,
      next_eligible_at: 100 + 30_000,
    });
    // The reverse order: a transient first failure does not leave the unavailable account retrying.
    port.settle(
      key,
      { state: 'failed', errorCode: 'mail-import-failed', accountOutcomes: [...outcomes].reverse() },
      5_000,
      200,
    );
    health = listSourceSyncHealth(db);
    expect(health.find((row) => row.account_id === a.id)).toMatchObject({
      blocked_reason: 'unavailable',
      error_code: 'mail-account-unavailable',
    });
    expect(health.find((row) => row.account_id === b.id)).toMatchObject({
      blocked_reason: null,
      failure_count: 2,
      next_eligible_at: 5_000,
    });
  } finally {
    db.close();
  }
});
it('backs off a sibling that keeps failing inside completed store runs', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-mail', 'mail:a');
    const b = ensureSourceAccount(db, 'apple-mail', 'mail:b');
    const ac = setSourceEnabled(db, a.id, true),
      bc = setSourceEnabled(db, b.id, true);
    const port = sourceSyncPort(
      db,
      { executionKey: () => 'apple-mail-store:test', run: async () => ({ state: 'completed' }) },
      () => 0.5,
    );
    const key = port.due().find((row) => row.accountId === a.id)!;
    const delays: number[] = [];
    for (let i = 0; i < 4; i++) {
      const now = 1_000_000 * (i + 1);
      port.settle(
        key,
        {
          state: 'completed',
          accountOutcomes: [
            { accountId: a.id, generation: ac.generation, state: 'completed', checkedAt: now },
            { accountId: b.id, generation: bc.generation, state: 'failed', errorCode: 'mail-import-failed' },
          ],
        },
        now + 60_000,
        now,
      );
      delays.push(listSourceSyncHealth(db).find((row) => row.account_id === b.id)!.next_eligible_at - now);
    }
    expect(delays).toEqual([30_000, 60_000, 120_000, 240_000]);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === b.id)?.failure_count).toBe(4);
  } finally {
    db.close();
  }
});
it('reads the due set without taking a write lock when no enabled account changed', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'apple-notes', 'notes:a');
    setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: () => 'apple-notes-store:test',
      run: async () => ({ state: 'completed' }),
    });
    expect(port.due()).toHaveLength(1);
    const transaction = vi.spyOn(db, 'transaction');
    const changes = db.prepare('SELECT total_changes() n').pluck();
    const before = changes.get();
    for (let i = 0; i < 5; i++) port.due();
    expect(transaction).not.toHaveBeenCalled();
    expect(changes.get()).toBe(before);
    // A Reimport (new generation) is still seeded on the next read.
    setSourceEnabled(db, a.id, false);
    setSourceEnabled(db, a.id, true);
    transaction.mockClear();
    expect(port.due()[0]?.generation).toBe(getSourceConnection(db, a.id).generation);
    expect(transaction).toHaveBeenCalledTimes(1);
  } finally {
    db.close();
  }
});
it('WhatsApp: only a finished messages check is recorded, with its reconciliation due; history and downloads are not checks', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'whatsapp', 'whatsapp:+14155552699');
    const c = setSourceEnabled(db, a.id, true);
    const spec = {
      kind: 'whatsapp' as const,
      sourceAccount: { id: a.id, key: a.account_key, generation: c.generation },
      browser: {
        endpoint: '',
        account: { provider: 'whatsapp' as const, accountKey: a.account_key },
        origins: PROVIDER_ORIGINS.whatsapp,
      },
      storeDir: '/store',
      storeEpoch: 'e',
      ownJid: '14155552699@s.whatsapp.net',
      backfillDays: 365,
    };
    const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
    recordExplicitSyncResult(db, { ...spec, step: 'files' }, result, 100);
    recordExplicitSyncResult(db, { ...spec, step: 'history' }, result, 100);
    expect(listSourceSyncHealth(db)).toEqual([]);
    recordExplicitSyncResult(db, { ...spec, step: 'messages' }, result, 100);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === a.id)).toMatchObject({
      last_success_at: 100,
      next_eligible_at: 100 + 5 * 60_000,
      reconciliation_due_at: 100 + 30 * 60_000,
    });
    expect(listSourceSyncSnapshots(db, 100).find((s) => s.accountId === a.id)).toMatchObject({
      source: 'whatsapp',
      filePending: 0,
      fileFailed: 0,
    });
  } finally {
    db.close();
  }
});
it('checks an enabled Apple Notes account again about a minute after its last completed check', async () => {
  for (const random of [0, 0.5, 1]) {
    const db = open(':memory:');
    try {
      const a = ensureSourceAccount(db, 'apple-notes', 'notes:a');
      setSourceEnabled(db, a.id, true);
      let now = 1_000_000;
      const port = sourceSyncPort(db, {
        executionKey: () => 'apple-notes-store:test',
        run: async () => ({ state: 'completed' }),
      });
      expect(port.due()[0]).toMatchObject({ cadenceMs: 60_000 });
      const scheduler = new SourceSyncScheduler(
        { now: () => now, random: () => random, setTimeout: () => 0, clearTimeout: () => {} },
        port,
      );
      scheduler.start();
      await vi.waitFor(() => expect(listSourceSyncHealth(db)[0]?.last_success_at).toBe(now));
      scheduler.stop();
      const row = listSourceSyncHealth(db)[0]!;
      // The scheduler's ±10% jitter around the one-minute cadence.
      expect(row.next_eligible_at - row.last_success_at!).toBe(Math.round(60_000 * (0.9 + random * 0.2)));
      now += 1;
    } finally {
      db.close();
    }
  }
});
it('schedules an enabled Obsidian vault on its own lane about every minute', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'obsidian', 'obsidian:/vault');
    setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: (source, id) => `${source}:${id}`,
      run: async () => ({ state: 'completed' }),
    });
    expect(port.due()[0]).toMatchObject({ lane: 'obsidian', cadenceMs: 60_000, executionKey: `obsidian:${a.id}` });
  } finally {
    db.close();
  }
});
it('schedules an enabled Google Drive account on the google lane, never local (one-owner-for-sync-lanes)', () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'google-drive', 'user@example.com');
    setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: (source, id) => `${source}:${id}`,
      run: async () => ({ state: 'completed' }),
    });
    expect(port.due()[0]).toMatchObject({ lane: 'google', executionKey: `google-drive:${a.id}` });
  } finally {
    db.close();
  }
});
it("a deferred run (a source's own pause) moves only the next time: no success, failure count or error change", () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'slack', 'slack:T1:U1');
    const c = setSourceEnabled(db, a.id, true);
    const port = sourceSyncPort(db, {
      executionKey: (_s, id) => `slack:${id}`,
      run: async () => ({ state: 'completed' }),
    });
    const key = { ...port.due()[0]!, priority: 'automatic' as const };
    port.settle(key, { state: 'completed' }, 500, 100);
    port.settle(key, { state: 'failed', errorCode: 'slack-offline' }, 900, 200);
    const before = listSourceSyncHealth(db)[0]!;
    expect(before).toMatchObject({ last_success_at: 100, failure_count: 1, error_code: 'slack-offline' });
    port.settle(key, { state: 'deferred', notBefore: 5_000 }, 5_000, 300);
    expect(listSourceSyncHealth(db)[0]).toEqual({ ...before, next_eligible_at: 5_000 });
    // Fenced like every outcome: a stale generation changes nothing.
    setSourceEnabled(db, a.id, false);
    port.settle({ ...key, generation: c.generation }, { state: 'deferred', notBefore: 9_000 }, 9_000, 400);
    expect(listSourceSyncHealth(db)).toEqual([]);
  } finally {
    db.close();
  }
});
// Value: protects=only a Slack check is a sync outcome: sign-in's catalog, the picker's suggest, downloads and Free up space never move health; fails_when=the slack guard is dropped and a download pass stamps "checked" or counts a failure; why_new=only gmail/imessage/whatsapp steps were tested; seam=none
it("records a Slack check as the account's sync outcome, and never its catalog, picker, download or Free up space runs", () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'slack', 'slack:T1:U1');
    const c = setSourceEnabled(db, a.id, true);
    const spec = {
      kind: 'slack' as const,
      sourceAccount: { id: a.id, key: a.account_key, generation: c.generation },
      storeDir: '/store',
      storeEpoch: 'e1',
      browser: {
        endpoint: '',
        account: { provider: 'slack' as const, accountKey: a.account_key },
        origins: PROVIDER_ORIGINS.slack,
      },
    };
    const result = { batchesProcessed: 1, contentSeen: 0, contactsSeen: 0, durationMs: 1 };
    for (const step of ['catalog', 'suggest', 'files', 'free-files'] as const)
      recordExplicitSyncResult(db, { ...spec, step }, result, 100);
    expect(listSourceSyncHealth(db)).toEqual([]);
    recordExplicitSyncResult(db, { ...spec, step: 'check' }, result, 1_000);
    expect(listSourceSyncHealth(db)[0]).toMatchObject({
      account_id: a.id,
      last_success_at: 1_000,
      next_eligible_at: 31_000,
      failure_count: 0,
    });
    recordExplicitSyncResult(
      db,
      { ...spec, step: 'files' },
      {
        ...result,
        accountOutcomes: [
          { accountId: a.id, generation: c.generation, state: 'failed' as const, errorCode: 'slack-offline' },
        ],
      },
      2_000,
    );
    expect(listSourceSyncHealth(db)[0]).toMatchObject({ last_success_at: 1_000, failure_count: 0, error_code: null });
  } finally {
    db.close();
  }
});
// Value: protects=a run ended for stalling is a failed check with its own code and the existing backoff, never a block, a success or a lost failure count; fails_when=run-stalled is dropped from the allowlist (it becomes source-check-failed) or classified as blocking/cancelled; why_new=refactoring-roadmap-2026-10 D9 adds the code; seam=the scheduler with a fixed clock
it('records a run ended for stalling (run-stalled) as a failed check, retried by the existing backoff', async () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'imessage', 'fixture:imsg-stub');
    const c = setSourceEnabled(db, a.id, true);
    const now = 5_000_000;
    let runs = 0;
    const port = sourceSyncPort(db, {
      executionKey: (_s, id) => `imessage:${id}`,
      // What main's scheduler adapter makes of the error BackfillClient settles a stalled run with.
      run: async () => {
        runs++;
        return syncRunFailure(runStalledError());
      },
    });
    expect(syncRunFailure(runStalledError())).toEqual({ state: 'failed', errorCode: 'run-stalled' });
    const scheduler = new SourceSyncScheduler(
      { now: () => now, random: () => 0.5, setTimeout: () => 0, clearTimeout: () => {} },
      port,
    );
    scheduler.start();
    await vi.waitFor(() => expect(listSourceSyncHealth(db)[0]?.failure_count).toBe(1));
    scheduler.stop();
    expect(runs).toBe(1);
    expect(listSourceSyncHealth(db)[0]).toMatchObject({
      account_id: a.id,
      generation: c.generation,
      error_code: 'run-stalled',
      failure_count: 1,
      blocked_reason: null,
      last_success_at: null,
      // The first retry of the existing backoff, with no jitter at random 0.5.
      next_eligible_at: now + retryDelayMs(1, 0.5),
    });
    const snapshot = listSourceSyncSnapshots(db, now, a.id)[0];
    expect(snapshot).toMatchObject({ status: 'waiting-to-retry', errorCode: 'run-stalled' });
  } finally {
    db.close();
  }
});
// Value: protects=every branch of the scheduler's mapping of a thrown run (yielded, the three blocked reasons, failed with retry-after) and that a thrown run's account outcomes ride along; fails_when=the logic moved out of index.ts swaps a blocked reason, loses accountOutcomes, drops retryAfterMs, or blocks/fails a cancellation; why_new=the mapping was extracted from index.ts untested and only its run-stalled branch has a test; seam=none
it('maps a thrown scheduled run to yielded, blocked (by reason) or failed, keeping its account outcomes', () => {
  const outcomes = [{ accountId: 'acct', generation: 1, state: 'committed' as const }];
  const thrown = (code: string, extra: Record<string, unknown> = {}): Error =>
    Object.assign(new Error(code), { code, ...extra });
  expect(syncRunFailure(thrown('aborted', { accountOutcomes: outcomes }))).toEqual({
    state: 'yielded',
    accountOutcomes: outcomes,
  });
  expect(syncRunFailure(thrown('aborted'))).toEqual({ state: 'yielded' });
  expect(syncRunFailure(thrown('google-drive-permission-denied'))).toEqual({
    state: 'blocked',
    reason: 'permission-required',
    errorCode: 'google-drive-permission-denied',
  });
  expect(syncRunFailure(thrown('slack-invalid-auth', { accountOutcomes: outcomes }))).toEqual({
    state: 'blocked',
    reason: 'reconnect-required',
    errorCode: 'slack-invalid-auth',
    accountOutcomes: outcomes,
  });
  expect(syncRunFailure(thrown('mail-account-unavailable'))).toEqual({
    state: 'blocked',
    reason: 'unavailable',
    errorCode: 'mail-account-unavailable',
  });
  expect(syncRunFailure(thrown('google-calendar-rate-limited', { retryAfterMs: 30_000 }))).toEqual({
    state: 'failed',
    errorCode: 'google-calendar-rate-limited',
    retryAfterMs: 30_000,
  });
  // Text that is not allowlisted never leaves as the code; a non-array accountOutcomes is ignored.
  expect(syncRunFailure(thrown('/Users/someone/private path', { accountOutcomes: 'nope' }))).toEqual({
    state: 'failed',
    errorCode: 'source-check-failed',
  });
});

it('stores a changed source read only on its own schedule and keeps sibling due', () => {
  const db = open(':memory:');
  try {
    const mail = ensureSourceAccount(db, 'gmail', 'one@example.test');
    const calendar = ensureSourceAccount(db, 'google-calendar', 'one@example.test');
    const a = setSourceEnabled(db, mail.id, true);
    setSourceEnabled(db, calendar.id, true);
    const port = sourceSyncPort(db, {
      executionKey: (source, id) => `${source}:${id}`,
      run: async () => ({ state: 'completed' }),
    });
    const key = port.due().find((row) => row.accountId === mail.id)!;
    port.attempt(key, 100);
    port.settle(key, syncRunFailure(new BrowserNeedsUpdateError('gmail.thread')), 30_100, 100);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === mail.id)).toMatchObject({
      generation: a.generation,
      error_code: 'source-needs-update',
      recovery_operation: 'gmail.thread',
      next_eligible_at: 30_100,
    });
    expect(port.due().find((row) => row.accountId === calendar.id)?.blockedReason).toBeNull();
    port.settle(key, { state: 'completed' }, 60_200, 200);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === mail.id)?.error_code).toBe('source-needs-update');
    port.settle(
      key,
      {
        state: 'yielded',
        accountOutcomes: [
          {
            accountId: mail.id,
            generation: a.generation,
            state: 'yielded',
            recoveryOperation: 'gmail.thread',
            recoveryFailedAt: 100,
            verifiedAt: 250,
          },
        ],
      },
      250,
      250,
    );
    expect(listSourceSyncHealth(db).find((row) => row.account_id === mail.id)).toMatchObject({
      error_code: null,
      last_success_at: 200,
    });
    port.settle(key, syncRunFailure(new BrowserNeedsUpdateError('gmail.thread')), 30_260, 260);
    port.settle(
      key,
      {
        state: 'completed',
        accountOutcomes: [
          {
            accountId: mail.id,
            generation: a.generation,
            state: 'completed',
            recoveryOperation: 'gmail.thread',
            recoveryFailedAt: 260,
            verifiedAt: 300,
          },
        ],
      },
      60_300,
      300,
    );
    expect(listSourceSyncHealth(db).find((row) => row.account_id === mail.id)?.error_code).toBeNull();
  } finally {
    db.close();
  }
});

// Value: protects=a refusal of 1 shared drive no longer blocks the whole Drive schedule as permission-required, while a
// refusal of the whole Drive still does (make-source-imports-resilient 7.5, D7); fails_when=1 shared drive's 403 stops
// every Drive check until the user acts; why_new=7.5; seam=the Drive driver with a fake client
it('blocks the Drive schedule for a denial of the whole Drive, and not for a denial of 1 shared drive', async () => {
  const db = open(':memory:');
  try {
    const account = activateGoogleDrive(db, 'drive-user@example.com');
    const client = (denied: 'shared' | 'whole') =>
      ({
        listDrives: async () => ({ drives: [{ id: 'closed', name: 'Closed' }], nextPageToken: null }),
        startPageToken: async (driveId?: string) => {
          if (denied === 'whole' || driveId === 'closed') throw new GoogleDriveError('permission-denied', 403);
          return 'start';
        },
        listFiles: async () => {
          if (denied === 'whole') throw new GoogleDriveError('permission-denied', 403);
          return { files: [], nextPageToken: null, incompleteSearch: false };
        },
        listChanges: async () => {
          if (denied === 'whole') throw new GoogleDriveError('permission-denied', 403);
          return { changes: [], nextPageToken: null, newStartPageToken: 'after' };
        },
        getFile: async () => {
          throw new GoogleDriveError('not-found', 404);
        },
      }) as unknown as GoogleDriveSourceClient;
    const run = (denied: 'shared' | 'whole') =>
      runGoogleDriveSource(db, client(denied), account, { signal: new AbortController().signal }).then(
        () => ({ state: 'completed' as const }),
        (error: unknown) => syncRunFailure(error),
      );

    // 1 shared drive refused: the run completes, and the drive is set aside.
    expect(await run('shared')).toEqual({ state: 'completed' });
    expect(
      db.prepare('SELECT kind, reason_code FROM source_set_aside_items WHERE account_id=?').all(account.id),
    ).toEqual([{ kind: 'drive', reason_code: 'google-drive-drive-denied' }]);
    // The whole Drive refused: the schedule waits for the user.
    expect(await run('whole')).toEqual({
      state: 'blocked',
      reason: 'permission-required',
      errorCode: 'google-drive-permission-denied',
    });
  } finally {
    db.close();
  }
});
