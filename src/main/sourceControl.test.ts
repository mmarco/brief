import { recordSourceNeedsUpdate } from '../db/source/sourceSyncSchedule';
import { SourceSyncScheduler } from './sourceSyncScheduler';
import { readSourceStatusFacts, readWhatsappHistory } from '../db/source/sourceStatusMetadata';
import { listSourceSyncSnapshots } from '../db/source/sourceSyncStatus';
import { describe, it, expect, vi } from 'vitest';
import { open, type Db } from '../db';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { acceptSourceRetention } from '../db/source/sourceRetention';
import { retentionOperations } from '../db/source/sourceRetentionOperations';
import { SOURCE_KINDS, type SourceKind } from '../source/contract';
import type { ConnectorState } from '../shared/web/types';
import { createSourceControl } from './sourceControl';
import { SourceSyncCoordinator } from './sourceSyncCoordinator';
import type { SourceModule } from './sources/module';
import type { SourceContext } from './sources/context';
import { RunSlots } from './sources/runSlots';
import { seedRecord } from '../db/rag/testing';
import { setMailStar } from '../db/inbox/inboxMailStars';
import { publishWhatsappStarred } from '../db/whatsapp/whatsappStarred';
import { activateWhatsapp, whatsappStoreFor } from '../db/whatsapp/whatsappAccounts';

import { ImportProgressStore } from './importProgressStore';
import { activateGmail, finishGmailImport } from '../db/gmail/gmailAccounts';
import { catalogEntry, slackHarness } from '../db/testing/slack';
import { setConversationStarOptOut } from '../db/chat/chatLocalState';
import { markUpgradeStep } from '../db/browser/browserUpgradeSteps';
import { appleRemovalStep } from './browser-session/appleUpgrade';

function setup(
  db: Db,
  override?: Partial<
    Pick<import('./workers/retrieval-client').RetrievalClient, 'sourceFacts' | 'syncStatus' | 'whatsappHistory'>
  >,
  deps: Partial<
    Pick<
      import('./sourceControl').SourceControlDeps,
      | 'scheduler'
      | 'afterDataDeleted'
      | 'backfillClient'
      | 'chatFilesRoot'
      | 'quiesceEmailAccount'
      | 'deleteEmailAccount'
      | 'announceEvidencePurged'
    >
  > = {},
) {
  const states = new Map<string, ConnectorState>();
  const announceSourceChange = vi.fn<(accountId: string, options?: { removal?: boolean }) => void>();
  const importProgress = new ImportProgressStore();
  const ctx: SourceContext = {
    db,
    importProgress,
    runs: new RunSlots(),
    connectorStatus: states,
    statusChanged: vi.fn(),
    setStatus(id, status, error) {
      const row = { id, status, ...(error ? { error } : {}) };
      states.set(id, row);
      return row;
    },
    backfill: async () => {
      throw new Error('unused');
    },
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => {},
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
    metadata: () => ({
      sourceFacts: () => readSourceStatusFacts(db, async () => {}),
      syncStatus: async () => listSourceSyncSnapshots(db, Date.now()),
      whatsappHistory: async () => readWhatsappHistory(db),
      ...override,
    }),
    backfillClient: () => {
      throw new Error('unused');
    },
    announceSourceChange,
    ...deps,
  });
  return { ...control, modules, states, statusChanged: ctx.statusChanged, announceSourceChange, importProgress };
}

it('queues only an enabled source with a current reader warning and joins its pending check', () => {
  const db = open(':memory:');
  const queue = new SourceSyncScheduler(
    { now: () => 0, setTimeout: () => 0, clearTimeout: () => {}, random: () => 0 },
    {
      due: () => [],
      attempt: () => true,
      held: () => true,
      settle: () => {},
      run: async () => ({ state: 'completed' }),
    },
  );
  try {
    const { operations } = setup(db, undefined, { scheduler: () => queue });
    const { id } = ensureSourceAccount(db, 'obsidian', 'vault');
    const { generation } = setSourceEnabled(db, id, true);
    queue.start();
    expect(operations.retryRead(id)).toBe(false);
    expect(recordSourceNeedsUpdate(db, id, generation, 'items.file', 1, 30000)).toBe(true);
    const request = vi.spyOn(queue, 'request');
    expect(operations.retryRead(id)).toBe(true);
    expect(operations.retryRead(id)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ accountId: id, generation, priority: 'manual' }));
    setSourceEnabled(db, id, false);
    expect(operations.retryRead(id)).toBe(false);
  } finally {
    queue.stop();
    db.close();
  }
});

// Value: protects=Settings' 5 s status read carries an import's progress while it lives and drops it once search has caught up (show-import-progress D3); fails_when=the overlay is missing, outlives search preparation, or shows on a disabled row; why_new=new overlay; seam=none
it('overlays progress while an import lives and drops it after reading-done with no projection pending', async () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
    setSourceEnabled(db, account.id, true);
    let projectionPending = 3;
    const control = setup(db, {
      syncStatus: async () =>
        listSourceSyncSnapshots(db, Date.now()).map((row) =>
          row.accountId === account.id ? { ...row, projectionPending } : row,
        ),
    });
    const generation = getSourceConnection(db, account.id).generation;
    control.importProgress.begin({
      source: 'gmail',
      accountId: account.id,
      generation,
      windowStartMs: 0,
      importing: true,
    });
    control.importProgress.report('gmail', account.id, [
      { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: 40 } } },
    ]);
    const mine = async () => (await control.operations.syncStatus()).find((r) => r.accountId === account.id);
    expect((await mine())?.progress).toMatchObject({ step: 'reading', read: { count: 40 } });
    control.importProgress.settle('gmail', account.id, 'reading-done');
    expect((await mine())?.progress).toMatchObject({ step: 'preparing-search', readingDone: true });
    projectionPending = 0;
    expect((await mine())?.progress).toBeUndefined();
    expect(control.importProgress.view('gmail', account.id)).toBeNull();
  } finally {
    db.close();
  }
});

it('the status read moves an import that finished after its last dispatch to preparing search', async () => {
  const db = open(':memory:');
  try {
    const account = activateGmail(db, 'me@example.test', 0);
    const control = setup(db, {
      syncStatus: async () =>
        listSourceSyncSnapshots(db, Date.now()).map((row) =>
          row.accountId === account.id ? { ...row, projectionPending: 5 } : row,
        ),
    });
    control.importProgress.begin({
      source: 'gmail',
      accountId: account.id,
      generation: account.generation,
      windowStartMs: 0,
      importing: true,
    });
    control.importProgress.report('gmail', account.id, [
      { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: 406 } } },
    ]);
    control.importProgress.settle('gmail', account.id, 'yielded');
    const mine = async () => (await control.operations.syncStatus()).find((r) => r.accountId === account.id);
    expect((await mine())?.progress).toMatchObject({ step: 'reading' });
    // Gmail records its completion after the dispatch settled.
    finishGmailImport(db, account.id);
    expect((await mine())?.progress).toMatchObject({ step: 'preparing-search', readingDone: true });
  } finally {
    db.close();
  }
});

it('Disconnect clears every entry of the account', async () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
    setSourceEnabled(db, account.id, true);
    const other = ensureSourceAccount(db, 'gmail', 'other@example.test');
    setSourceEnabled(db, other.id, true);
    const control = setup(db);
    for (const id of [account.id, other.id]) {
      control.importProgress.begin({
        source: 'gmail',
        accountId: id,
        generation: 1,
        windowStartMs: 0,
        importing: true,
      });
      control.importProgress.report('gmail', id, [
        { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: 9 } } },
      ]);
    }
    await control.operations.disconnect('gmail', { retention: 'keep', accountId: account.id });
    expect(control.importProgress.view('gmail', account.id)).toBeNull();
    expect(control.importProgress.view('gmail', other.id)?.read.count).toBe(9);
  } finally {
    db.close();
  }
});

it('awaits mail preparation shutdown before releasing a credential and deleting its private work', async () => {
  const db = open(':memory:');
  try {
    const account = ensureSourceAccount(db, 'gmail', 'me@example.test');
    setSourceEnabled(db, account.id, true);
    const order: string[] = [];
    const control = setup(db, undefined, {
      quiesceEmailAccount: async (id) => {
        expect(id).toBe(account.id);
        order.push('quiesce');
      },
      deleteEmailAccount: async (id) => {
        expect(id).toBe(account.id);
        order.push('private-delete');
      },
    });
    control.modules.gmail.retention.release = () => {
      expect(order).toContain('quiesce');
      order.push('credential-release');
    };
    await control.operations.disconnect('gmail', { retention: 'keep', accountId: account.id });
    expect(order).toEqual(['quiesce', 'credential-release']);
    await control.operations.deleteRetained('gmail', { accountId: account.id });
    expect(order.indexOf('private-delete')).toBeGreaterThan(order.indexOf('quiesce'));
  } finally {
    db.close();
  }
});

describe('retention through source control', () => {
  it('announces retained-data deletion even when the disconnected state does not change', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const account = ensureSourceAccount(db, 'gmail', 'retained');
      const c = setup(db);
      c.states.set('gmail', { id: 'gmail', status: 'not-connected' });
      const state = await c.operations.deleteRetained('gmail', { accountId: account.id });
      expect(state.status).toBe('not-connected');
      expect(state.cleanup).toBeNull();
      // Accepted, records deleted, finished: each tells the window (coverage re-reads on it).
      expect(c.statusChanged).toHaveBeenCalledTimes(3);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  // Coverage refreshes on events, not by polling (refactoring-roadmap-2026-10 D6): no retention stage is silent.
  it('a keep Disconnect announces as soon as it is accepted, before the running import has settled', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'imessage', 'store');
      setSourceEnabled(db, account.id, true);
      const c = setup(db);
      const atQuiesce = vi.fn(() => ({
        status: vi.mocked(c.statusChanged!).mock.calls.length,
        accounts: c.announceSourceChange.mock.calls.map(([id]) => id),
      }));
      c.modules.imessage.retention.quiesce = vi.fn(async () => {
        atQuiesce();
      });
      await c.operations.disconnect('imessage', { retention: 'keep' });
      // Open lists (Inbox, Chat, Content) hear the account; coverage and Settings hear the status hint.
      expect(atQuiesce).toHaveReturnedWith({ status: 1, accounts: [account.id] });
      expect(c.statusChanged).toHaveBeenCalledTimes(2);
      expect(c.announceSourceChange.mock.calls).toEqual([[account.id, { removal: true }]]);
      expect(getSourceConnection(db, account.id).enabled).toBeFalsy();
    } finally {
      db.close();
    }
  });
  it('a delete Disconnect announces each account once its records are deleted, before its files and the end', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const first = ensureSourceAccount(db, 'slack', 'slack:T0001');
      const second = ensureSourceAccount(db, 'slack', 'slack:T0002');
      for (const a of [first, second]) setSourceEnabled(db, a.id, true);
      const c = setup(db);
      const seen: Array<[string, number, string[]]> = [];
      c.modules.slack.retention.cleanupFiles = vi.fn(async (accountId?: string) => {
        seen.push([
          accountId ?? '',
          vi.mocked(c.statusChanged!).mock.calls.length,
          c.announceSourceChange.mock.calls.map(([id]) => id),
        ]);
      });
      await c.operations.disconnect('slack', { retention: 'delete' });
      // At acceptance (each account, one status hint), then each account's deleted records before its files, then the end.
      // Accounts are deleted in the operation's order, whichever comes first.
      const accepted = [first.id, second.id].sort();
      const deleted = seen.map(([id]) => id);
      expect([...deleted].sort()).toEqual(accepted);
      const order = (ids: string[]) => [...ids.slice(0, 2).sort(), ...ids.slice(2)];
      expect(seen.map(([id, status, ids]) => [id, status, order(ids)])).toEqual([
        [deleted[0], 2, [...accepted, deleted[0]]],
        [deleted[1], 3, [...accepted, deleted[0], deleted[1]]],
      ]);
      expect(c.statusChanged).toHaveBeenCalledTimes(4);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  // Value: protects=every retention announcement is a removal, so the window drops warm pages of a removed account (spec: Account deleted while Inbox is closed); fails_when=a retention stage announces without the flag; why_new=new field; seam=none
  it('marks every retention announcement as a removal', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:removal');
      setSourceEnabled(db, account.id, true);
      const c = setup(db);
      await c.operations.disconnect('apple-calendar', { retention: 'delete', accountId: account.id });
      expect(c.announceSourceChange.mock.calls.length).toBeGreaterThanOrEqual(2);
      for (const call of c.announceSourceChange.mock.calls) expect(call).toEqual([account.id, { removal: true }]);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  // retain-deleted-source-records plan section 6: an accepted account Delete denies its evidence at once, so every
  // window must drop loaded evidence of the account then, not when the deletion ends; Keep denies nothing.
  it('broadcasts evidence invalidation for an accepted account Delete, before its records go, and never for Keep', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:evidence');
      setSourceEnabled(db, account.id, true);
      const announceEvidencePurged = vi.fn();
      const c = setup(db, undefined, { announceEvidencePurged });
      const atCleanup = vi.fn(() => announceEvidencePurged.mock.calls.length);
      c.modules['apple-calendar'].retention.cleanupFiles = vi.fn(async () => {
        atCleanup();
      });
      await c.operations.disconnect('apple-calendar', { retention: 'delete', accountId: account.id });
      expect(announceEvidencePurged.mock.calls).toEqual([[{ recordIds: [], accountIds: [account.id] }]]);
      expect(atCleanup).toHaveReturnedWith(1);

      const kept = ensureSourceAccount(db, 'imessage', 'store-evidence');
      setSourceEnabled(db, kept.id, true);
      await c.operations.disconnect('imessage', { retention: 'keep' });
      expect(announceEvidencePurged).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it('a Retry of a pending operation announces its stages too', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:retry');
      const c = setup(db);
      let fail = true;
      c.modules['apple-calendar'].retention.cleanupFiles = vi.fn(async () => {
        if (fail) throw new Error('busy');
      });
      await c.operations.disconnect('apple-calendar', { retention: 'delete', accountId: account.id });
      const operationId = retentionOperations(db)[0]!.operationId;
      vi.mocked(c.statusChanged!).mockClear();
      c.announceSourceChange.mockClear();
      fail = false;
      await expect(c.operations.retryRetention(operationId)).resolves.toBe('complete');
      // Resumed at its delete stage: accepted again, records (again), then the end.
      expect(c.statusChanged).toHaveBeenCalledTimes(3);
      expect(c.announceSourceChange.mock.calls).toEqual([
        [account.id, { removal: true }],
        [account.id, { removal: true }],
      ]);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it('cleans Chat draft files before in-process source deletion and preserves records when cleanup fails', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const first = seedRecord(db, 'imessage', 'first'),
        order: string[] = [];
      const worker = vi.fn(async (action: { action: string; accountId: string }, root: string) => {
        expect(action).toEqual({ action: 'delete-account', accountId: first.account_id });
        expect(root).toBe('/owned/chat-files');
        order.push('files');
        expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(first.id)).toBe('live');
        return {};
      });
      const c = setup(db, undefined, {
        chatFilesRoot: () => '/owned/chat-files',
        backfillClient: () =>
          ({ chatDraftFiles: worker }) as unknown as import('./workers/backfill-client').BackfillClient,
        afterDataDeleted: () => order.push('deleted'),
      });
      await c.operations.deleteRetained('imessage', { accountId: first.account_id });
      expect(order).toEqual(['files', 'deleted']);
      expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(first.id)).toBe('deleted');

      const second = seedRecord(db, 'whatsapp', 'second');
      const failing = setup(db, undefined, {
        chatFilesRoot: () => '/owned/chat-files',
        backfillClient: () =>
          ({
            chatDraftFiles: async () => {
              throw new Error('cleanup refused');
            },
          }) as unknown as import('./workers/backfill-client').BackfillClient,
      });
      await failing.operations.deleteRetained('whatsapp', { accountId: second.account_id }).catch(() => undefined);
      expect(db.prepare('SELECT state FROM source_records WHERE id=?').pluck().get(second.id)).toBe('live');
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it('in-process Delete removes Brief mail stars and WhatsApp starred facts; Keep leaves them (consolidate-inbox-filters)', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    const count = (table: string, accountId: string) =>
      db.prepare(`SELECT count(*) FROM ${table} WHERE account_id=?`).pluck().get(accountId);
    try {
      const mail = seedRecord(db, 'gmail', 'g1');
      setSourceEnabled(db, mail.account_id, true);
      setMailStar(db, { source: 'gmail', accountId: mail.account_id, identity: { kind: 'record', id: mail.id } }, true);
      const wa = activateWhatsapp(db, {
        e164: '+14155552699',
        rebind: true,
        ownJid: '14155552699@s.whatsapp.net',
        lowerBound: 0,
        now: 1,
      });
      const store = whatsappStoreFor(db, wa.id)!;
      expect(
        publishWhatsappStarred(db, {
          accountId: wa.id,
          generation: wa.generation,
          storeEpoch: store.epoch,
          rows: [{ chatJid: '14155552671@s.whatsapp.net', msgId: 'w1', starredAt: 1000 }],
          now: 1,
        }),
      ).toBe('published');
      const c = setup(db);
      await c.operations.disconnect('gmail', { retention: 'keep', accountId: mail.account_id });
      await c.operations.disconnect('whatsapp', { retention: 'keep', accountId: wa.id });
      expect(count('inbox_mail_stars', mail.account_id)).toBe(1);
      expect(count('whatsapp_starred_messages', wa.id)).toBe(1);
      expect(count('whatsapp_starred_state', wa.id)).toBe(1);
      await c.operations.deleteRetained('gmail', { accountId: mail.account_id });
      await c.operations.deleteRetained('whatsapp', { accountId: wa.id });
      expect(count('inbox_mail_stars', mail.account_id)).toBe(0);
      expect(count('whatsapp_starred_messages', wa.id)).toBe(0);
      expect(count('whatsapp_starred_state', wa.id)).toBe(0);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  // Value: protects=a Slack conversation star opt-out survives a retained Disconnect and goes with Delete, through the
  // real retention flow (inbox-filters "It SHALL survive a retained Disconnect" and "be removed with its account's
  // data"; final review Important 1); fails_when=Keep runs the delete stage or Delete leaves the opt-out; why_new=
  // unify-inbox-stars final fix wave; seam=in-process backfill
  it('in-process Delete removes a Slack star opt-out; Keep leaves it (unify-inbox-stars)', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    const optOuts = (accountId: string) =>
      db.prepare('SELECT count(*) FROM conversation_star_opt_outs WHERE account_id=?').pluck().get(accountId);
    try {
      const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
      setSourceEnabled(db, h.account, true);
      setConversationStarOptOut(db, { source: 'slack', accountId: h.account, nativeConversationId: 'C1' }, true, 1);
      const c = setup(db);
      await c.operations.disconnect('slack', { retention: 'keep', accountId: h.account });
      expect(optOuts(h.account)).toBe(1);
      await c.operations.deleteRetained('slack', { accountId: h.account });
      expect(optOuts(h.account)).toBe(0);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it("scopes a Google Disconnect to one Google account, fencing only that account's sign-ins while it is pending", async () => {
    const db = open(':memory:');
    try {
      const c = setup(db);
      const work = ensureSourceAccount(db, 'gmail', 'me@work.com');
      const workCal = ensureSourceAccount(db, 'google-calendar', 'me@work.com');
      const me = ensureSourceAccount(db, 'gmail', 'me@gmail.com');
      for (const a of [work, workCal, me]) setSourceEnabled(db, a.id, true);
      await expect(c.operations.disconnect('gmail', { retention: 'keep' })).rejects.toThrow('account-required');
      await expect(c.operations.disconnect('gmail', { retention: 'keep', accountId: 'unknown' })).rejects.toThrow();
      expect(retentionOperations(db)).toEqual([]);
      c.modules.gmail.retention.release = vi.fn(() => {
        throw new Error('secret path');
      });
      const disconnected = await c.operations.disconnect('google-calendar', {
        retention: 'keep',
        accountId: workCal.id,
      });
      expect(disconnected.pendingRetention).toHaveLength(1);
      expect(getSourceConnection(db, work.id).enabled).toBe(0);
      expect(getSourceConnection(db, workCal.id).enabled).toBe(0);
      expect(getSourceConnection(db, me.id).enabled).toBe(1);
      expect(() => c.operations.connect('google-contacts', { accountKey: 'me@work.com' })).toThrow(
        'disconnect-pending',
      );
      await c.operations.connect('google-contacts', { accountKey: 'me@gmail.com' });
      // Add Google account learns its account at sign-in, where the module checks it.
      await c.operations.connect('gmail');
      expect(c.modules['google-contacts'].connect).toHaveBeenCalledOnce();
      await c.replayRetention(); // failure returns normally, allowing startup to continue
      const id = (await c.operations.statuses()).find((s) => s.id === 'google-calendar')!.pendingRetention![0]!
        .operationId;
      c.modules.gmail.retention.release = vi.fn();
      expect(await c.operations.retryRetention(id)).toBe('complete');
      expect(await c.operations.retryRetention(id)).toBe('unavailable');
      expect(c.modules.gmail.retention.release).toHaveBeenCalledWith('keep', false, {
        accountIds: [work.id],
        allAccounts: false,
        accountKeys: ['me@work.com'],
      });
      await c.operations.connect('google-contacts', { accountKey: 'me@work.com' });
      expect(c.modules['google-contacts'].connect).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });
  it("scopes an Outlook Mail Disconnect to one Microsoft account, fencing only that account's Connect while pending", async () => {
    const db = open(':memory:');
    try {
      const c = setup(db);
      const work = ensureSourceAccount(db, 'outlook-mail', 'tenant:me@contoso.com');
      const personal = ensureSourceAccount(db, 'outlook-mail', 'consumers:me@outlook.com');
      for (const a of [work, personal]) setSourceEnabled(db, a.id, true);
      const before = getSourceConnection(db, personal.id);
      // A Microsoft Disconnect, or deletion of retained data, always names one account: never every Microsoft account.
      await expect(c.operations.disconnect('outlook-mail', { retention: 'keep' })).rejects.toThrow('account-required');
      await expect(c.operations.deleteRetained('outlook-mail')).rejects.toThrow('account-required');
      expect(getSourceConnection(db, work.id).enabled).toBe(1);
      expect(getSourceConnection(db, personal.id)).toEqual(before);
      expect(retentionOperations(db)).toEqual([]);
      await expect(
        c.operations.disconnect('outlook-mail', { retention: 'keep', accountId: 'unknown' }),
      ).rejects.toThrow();
      expect(retentionOperations(db)).toEqual([]);
      c.modules['outlook-mail'].retention.release = vi.fn(() => {
        throw new Error('secret path');
      });
      const disconnected = await c.operations.disconnect('outlook-mail', { retention: 'keep', accountId: work.id });
      expect(disconnected.pendingRetention).toHaveLength(1);
      // A browser-session source has no OAuth-era access page: the dialog links Microsoft's own page (D11).
      expect(disconnected.revokeUrl ?? '').toBe('');
      expect(getSourceConnection(db, work.id).enabled).toBe(0);
      expect(getSourceConnection(db, personal.id)).toEqual(before);
      expect(() => c.operations.connect('outlook-mail', { accountKey: 'tenant:me@contoso.com' })).toThrow(
        'disconnect-pending',
      );
      // The other account's Reconnect, and Add Microsoft account (which learns its account at sign-in), stay usable.
      await c.operations.connect('outlook-mail', { accountKey: 'consumers:me@outlook.com' });
      await c.operations.connect('outlook-mail');
      expect(c.modules['outlook-mail'].connect).toHaveBeenCalledTimes(2);
      const id = disconnected.pendingRetention![0]!.operationId;
      c.modules['outlook-mail'].retention.release = vi.fn();
      expect(await c.operations.retryRetention(id)).toBe('complete');
      expect(c.modules['outlook-mail'].retention.release).toHaveBeenCalledWith('keep', false, {
        accountIds: [work.id],
        allAccounts: false,
        accountKeys: ['tenant:me@contoso.com'],
      });
      await c.operations.connect('outlook-mail', { accountKey: 'tenant:me@contoso.com' });
      expect(c.modules['outlook-mail'].connect).toHaveBeenCalledTimes(3);
    } finally {
      db.close();
    }
  });
  // Value: protects=a deletion a previous launch accepted, finished by boot's replay after the window opened, reaches coverage and Settings at once; fails_when=replayRetention ends without a status hint, leaving the finished state to the 30 s fallback; why_new=interactive paths are tested, the replay is not; seam=none
  it('a boot replay of a delete tells the window when it ends', async () => {
    const db = open(':memory:');
    vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
    try {
      const account = ensureSourceAccount(db, 'apple-calendar', 'calendar-account:replayed');
      acceptSourceRetention(db, ['apple-calendar'], 'delete', account.id);
      const c = setup(db);
      await c.replayRetention();
      expect(getSourceConnection(db, account.id).phase).not.toBe('deleting');
      expect(c.announceSourceChange.mock.calls).toContainEqual([account.id, { removal: true }]);
      // Accepted, records deleted, and the end of the replay: the last one comes after the deletion finished.
      expect(c.statusChanged).toHaveBeenCalledTimes(3);
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it('invalidates a delayed permission continuation even after Disconnect completes', async () => {
    const db = open(':memory:');
    try {
      const c = setup(db);
      let resume!: () => void;
      let current = true;
      c.modules['imessage'].connect = async (options) => {
        await new Promise<void>((resolve) => {
          resume = resolve;
        });
        current = options!.isCurrent!();
        return { id: 'imessage', status: 'not-connected' };
      };
      const connecting = c.operations.connect('imessage');
      await c.operations.disconnect('imessage', { retention: 'keep' });
      resume();
      await connecting;
      expect(current).toBe(false);
      expect(retentionOperations(db)).toEqual([]);
    } finally {
      db.close();
    }
  });
  // Value: protects=routine reclaim runs once an account's records are actually gone, in-process or in the worker, and never after a failed deletion; fails_when=the hook is dropped, runs before removal, or fires on failure; why_new=storageMaintenance tests fake the trigger, nothing drives deleteRecords; seam=none
  it("asks storage maintenance to reclaim only after an account's records were deleted (reclaim-profile-storage)", async () => {
    const db = open(':memory:');
    try {
      const record = seedRecord(db, 'gmail', 'kept-then-deleted');
      const remaining = (): number =>
        (
          db
            .prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'")
            .get(record.account_id) as { n: number }
        ).n;
      expect(remaining()).toBe(1);
      const seen: number[] = [];
      vi.stubEnv('BRIEF_BACKFILL_IN_PROCESS', '1');
      await setup(db, undefined, {
        afterDataDeleted: () => {
          seen.push(remaining());
        },
      }).operations.deleteRetained('gmail', { accountId: record.account_id });
      expect(seen).toEqual([0]);
      vi.unstubAllEnvs();

      // The worker path: called after the worker's deletion resolves, and not at all when it fails.
      const worker = ensureSourceAccount(db, 'imessage', 'store');
      const order: string[] = [];
      const ok = setup(db, undefined, {
        backfillClient: () =>
          ({
            deleteSourceData: async () => {
              order.push('worker-deleted');
              return { removed: 0 };
            },
          }) as unknown as import('./workers/backfill-client').BackfillClient,
        afterDataDeleted: () => {
          order.push('reclaim');
        },
      });
      await ok.operations.deleteRetained('imessage', { accountId: worker.id });
      expect(order).toEqual(['worker-deleted', 'reclaim']);

      const failed = ensureSourceAccount(db, 'apple-calendar', 'failing');
      const afterFailure = vi.fn();
      const broken = setup(db, undefined, {
        backfillClient: () =>
          ({
            deleteSourceData: async () => {
              throw new Error('worker exited');
            },
          }) as unknown as import('./workers/backfill-client').BackfillClient,
        afterDataDeleted: afterFailure,
      });
      await broken.operations.deleteRetained('apple-calendar', { accountId: failed.id }).catch(() => undefined);
      expect(afterFailure).not.toHaveBeenCalled();
    } finally {
      db.close();
      vi.unstubAllEnvs();
    }
  });
  it('does not conceal a database failure during replay', async () => {
    const db = open(':memory:');
    acceptSourceRetention(db, ['gmail'], 'keep');
    const c = setup(db);
    db.close();
    await expect(c.replayRetention()).rejects.toThrow('connection is not open');
  });
});

it('includes stored Messages and Contacts device identities in the Settings status read', async () => {
  const db = open(':memory:');
  try {
    const messages = ensureSourceAccount(db, 'imessage', 'messages-store');
    const contacts = ensureSourceAccount(db, 'apple-contacts', 'contacts-store');
    const rows = await setup(db).operations.statuses();
    expect(rows.find((row) => row.id === 'imessage')?.retainedAccounts).toEqual([
      expect.objectContaining({ id: messages.id, key: 'messages-store', label: 'Messages on this Mac' }),
    ]);
    expect(rows.find((row) => row.id === 'apple-contacts')?.retainedAccounts).toEqual([
      expect.objectContaining({ id: contacts.id, key: 'contacts-store', label: 'Contacts on this Mac' }),
    ]);
  } finally {
    db.close();
  }
});

it('Settings status never falls back to corpus reads on main, and revalidates accounts after await', async () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'gmail', 'test');
    const facts = await readSourceStatusFacts(db, async () => {});
    let resolve!: (f: typeof facts) => void;
    const c = setup(db, {
      sourceFacts: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    c.modules.gmail.statusExtras = () => ({
      status: db.prepare('SELECT enabled FROM source_connections WHERE account_id=?').get(a.id)
        ? getSourceConnection(db, a.id).enabled
          ? 'connected'
          : 'not-connected'
        : 'not-connected',
    });
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (/count\s*\(|source_records|gmail_messages|apple_mail_messages/i.test(sql)) throw Error('corpus read on main');
      return prepare(sql);
    }) as typeof db.prepare);
    const pending = c.operations.statuses();
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(a.id);
    resolve(facts);
    expect((await pending).find((s) => s.id === 'gmail')?.status).toBe('connected');
    const changed = c.operations.statuses();
    db.prepare('UPDATE source_connections SET generation=generation+1 WHERE account_id=?').run(a.id);
    resolve(facts);
    await expect(changed).rejects.toThrow('source-status-unavailable');
    const removed = c.operations.statuses();
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(a.id);
    resolve(facts);
    expect((await removed).find((s) => s.id === 'gmail')?.status).toBe('not-connected');
  } finally {
    db.close();
    vi.restoreAllMocks();
  }
});
it('worker failure rejects status and late WhatsApp history excludes removed or deleting accounts', async () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'whatsapp', 'one'),
      b = ensureSourceAccount(db, 'whatsapp', 'two');
    const history = { chats: 1, reached: 1, exhausted: 0, pending: 0, unanswered: 0 };
    let resolve!: (h: Record<string, typeof history>) => void;
    const c = setup(db, {
      sourceFacts: async () => {
        throw Error('worker-exited');
      },
      whatsappHistory: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    await expect(c.operations.statuses()).rejects.toThrow('worker-exited');
    const pending = c.operations.whatsappHistory();
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(a.id);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(b.id);
    resolve({ [a.id]: history, [b.id]: history });
    expect(await pending).toEqual({});
    expect(c.modules.whatsapp.connect).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});
it('composes current sync schedule state after awaiting worker counts without a corpus scan', async () => {
  const db = open(':memory:');
  try {
    const a = ensureSourceAccount(db, 'gmail', 'sync');
    setSourceEnabled(db, a.id, true);
    const old = listSourceSyncSnapshots(db, Date.now());
    old[0]!.projectionPending = 3;
    let resolve!: (rows: typeof old) => void;
    const c = setup(db, {
      syncStatus: () =>
        new Promise((r) => {
          resolve = r;
        }),
    });
    const read = c.operations.syncStatus();
    db.prepare("UPDATE source_connections SET phase='deleting',enabled=0 WHERE account_id=?").run(a.id);
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
      if (/count\s*\(|source_records|attachment_downloads/i.test(sql)) throw Error('main corpus scan');
      return prepare(sql);
    }) as typeof db.prepare);
    resolve(old);
    expect(await read).toMatchObject([
      { accountId: a.id, enabled: false, status: 'disconnected', projectionPending: 3 },
    ]);
    expect(c.modules.gmail.connect).not.toHaveBeenCalled();
  } finally {
    db.close();
    vi.restoreAllMocks();
  }
});

// Value: protects=an iCloud import of an Apple source starts only after the upgrade removed its earlier local data (add-browser-session-sources D9 step 5); fails_when=Connect runs while the removal is pending; why_new=new gate; seam=none
it('refuses an Apple Connect until the upgrade removal of its earlier local data completes', async () => {
  const db = open(':memory:');
  try {
    const c = setup(db);
    expect(() => c.operations.connect('apple-notes')).toThrow('apple-removal-pending');
    expect(c.modules['apple-notes'].connect).not.toHaveBeenCalled();
    markUpgradeStep(db, appleRemovalStep('apple-notes'), 1);
    await c.operations.connect('apple-notes');
    expect(c.modules['apple-notes'].connect).toHaveBeenCalledOnce();
  } finally {
    db.close();
  }
});
