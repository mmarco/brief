/**
 * Per-account Microsoft Disconnect (add-microsoft-outlook-mail 8.1): keep or delete one Microsoft account's Outlook
 * Mail through the one Disconnect path and the real retention ports, never touching the other account, and never
 * asking Microsoft for anything (D138: Brief forgets its own credential; there is no revocation).
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-outlook-retention-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US', getAppPath: () => '/app' },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: { openExternal: async () => undefined },
}));

import type { Db } from '../../../db/index';
import { microsoftAccount, setMicrosoftConsent } from '../../../db/microsoft/microsoftAccounts';
import { activateOutlookMail } from '../../../db/outlook-mail/outlookMailAccounts';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { removeSourceRecords } from '../../../db/source/sourceRetention';
import { inspectContent } from '../../../db/source/sourceInspection';
import type { InspectionDetail } from '../../../shared/web/sourceInspection';
import { retentionConflict, retentionOperations } from '../../../db/source/sourceRetentionOperations';
import { removeInboxAccountState } from '../../../db/inbox/inboxRetention';
import { OutlookGraphError } from '../../../connectors/outlook-mail/graph-client';
import type { SourceKind } from '../../../source/contract';
import { devFixtures } from '../../devFixturePort';
import { sourceFilesRoot } from '../../env';
import { disconnectSource, replaySourceRetention, type RetentionPorts } from '../../sourceRetention';
import type { SourceModule } from '../module';
import { retentionPortsFor } from '../registry';
import { outlookHarness, type OutlookHarness } from './testing/harness';

const harnesses: OutlookHarness[] = [];
afterEach(async () => {
  for (const h of harnesses.splice(0)) await h.dispose();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const dir of ['connector-state', 'source-files']) rmSync(join(userData, dir), { recursive: true, force: true });
});
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

function track(h: OutlookHarness): OutlookHarness {
  harnesses.push(h);
  const relaunch = h.relaunch;
  h.relaunch = () => track(relaunch());
  return h;
}

/** Main's retention ports over this harness's module, with the worker's record deletion run in process. */
function ports(h: OutlookHarness, fail: { cleanupFiles?: number } = {}): RetentionPorts {
  const left = { ...fail };
  const real = retentionPortsFor({ 'outlook-mail': h.module } as unknown as Record<SourceKind, SourceModule>, {
    quiesceScheduled: async () => undefined,
    async deleteRecords(source, accountId) {
      await removeInboxAccountState(h.db, accountId);
      removeSourceRecords(h.db, source, accountId);
    },
  });
  return {
    ...real,
    async cleanupFiles(source, accountId) {
      if ((left.cleanupFiles ?? 0) > 0) {
        left.cleanupFiles!--;
        throw new Error('file-cleanup-pending');
      }
      await real.cleanupFiles(source, accountId);
    },
  };
}

const count = (db: Db, sql: string, accountId: string): number => (db.prepare(sql).get(accountId) as { n: number }).n;
const total = (db: Db, table: string): number =>
  (db.prepare(`SELECT count(*) n FROM ${table}`).get() as { n: number }).n;
const messages = (db: Db, id: string) =>
  count(db, 'SELECT count(*) n FROM outlook_mail_messages WHERE account_id=?', id);
const liveRecords = (db: Db, id: string) =>
  count(db, "SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'", id);
const folders = (db: Db, id: string) => count(db, 'SELECT count(*) n FROM outlook_mail_folders WHERE account_id=?', id);
const attachments = (db: Db, id: string) =>
  count(
    db,
    'SELECT count(*) n FROM outlook_mail_attachments a JOIN outlook_mail_messages m ON m.record_id=a.record_id WHERE m.account_id=?',
    id,
  );
const downloads = (db: Db, id: string) =>
  count(db, 'SELECT count(*) n FROM outlook_mail_attachment_downloads WHERE account_id=?', id);
const copies = (db: Db, id: string): string[] =>
  (
    db
      .prepare(
        'SELECT relative_path p FROM outlook_mail_attachment_downloads WHERE account_id=? AND relative_path IS NOT NULL',
      )
      .all(id) as { p: string }[]
  ).map((r) => r.p);
/** Both fixture accounts granted and imported, their files drained: the personal (me@outlook.com) and the work one (me@contoso.com). */
async function twoAccounts() {
  const h = track(outlookHarness({ userData, mode: 'default' }));
  await h.module.connect({ backfillDays: 3650 });
  await h.module.connect({ backfillDays: 3650 });
  await h.settled();
  const rows = h.module.statusExtras!().accounts!;
  const work = rows.find((a) => a.key.includes('contoso'))!;
  const personal = rows.find((a) => a.key.includes('outlook.com'))!;
  expect(work.state).toBe('connected');
  expect(personal.state).toBe('connected');
  return { h, work, personal };
}

/** Every request Brief could make to Microsoft from here on: the platform fetch and the fixture's Graph. */
function microsoftRequests(h: OutlookHarness): () => number {
  const global = vi.spyOn(globalThis, 'fetch');
  const fixtures = devFixtures()!;
  const graph = vi.fn(fixtures.outlookGraphFetch());
  vi.spyOn(fixtures, 'outlookGraphFetch').mockReturnValue(graph as unknown as typeof fetch);
  const before = { interactive: h.authCalls.length, silent: h.silentCalls.length, backfills: h.backfills().length };
  return () =>
    global.mock.calls.length +
    graph.mock.calls.length +
    (h.authCalls.length - before.interactive) +
    (h.silentCalls.length - before.silent) +
    (h.backfills().length - before.backfills);
}

describe('Microsoft account Disconnect (8.1)', () => {
  it('an interrupted acceptance leaves both accounts enabled, nothing stopped and no credential forgotten', async () => {
    const { h, work, personal } = await twoAccounts();
    const quiesce = vi.spyOn(h.module.retention, 'quiesce');
    const release = vi.spyOn(h.module.retention, 'release');
    h.db.exec(`CREATE TEMP TRIGGER interrupt_accept BEFORE INSERT ON source_retention_operations
      BEGIN SELECT RAISE(ABORT,'interrupted'); END`);
    await expect(disconnectSource(h.db, 'outlook-mail', 'delete', ports(h), work.id)).rejects.toThrow('interrupted');
    for (const row of [work, personal]) {
      expect(getSourceConnection(h.db, row.id)).toMatchObject({ enabled: 1, phase: 'idle' });
      expect(h.credentialExists(row.key)).toBe(true);
    }
    expect(retentionOperations(h.db)).toEqual([]);
    expect(quiesce).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('delete of me@contoso.com removes only its data, account and credential, and asks Microsoft nothing', async () => {
    const { h, work, personal } = await twoAccounts();
    const root = sourceFilesRoot('outlook-mail');
    const kept = {
      connection: getSourceConnection(h.db, personal.id),
      messages: messages(h.db, personal.id),
      folders: folders(h.db, personal.id),
      attachments: attachments(h.db, personal.id),
      copies: copies(h.db, personal.id),
    };
    expect(messages(h.db, work.id)).toBeGreaterThan(0);
    expect(folders(h.db, work.id)).toBeGreaterThan(0);
    expect(kept.copies.length).toBeGreaterThan(0);
    const requests = microsoftRequests(h);

    expect(await disconnectSource(h.db, 'outlook-mail', 'delete', ports(h), work.id)).toEqual({ cleanup: 'complete' });

    expect(requests()).toBe(0);
    expect(liveRecords(h.db, work.id)).toBe(0);
    expect(messages(h.db, work.id)).toBe(0);
    expect(folders(h.db, work.id)).toBe(0);
    expect(downloads(h.db, work.id)).toBe(0);
    expect(microsoftAccount(h.db, work.key)).toBeNull();
    expect(h.credentialExists(work.key)).toBe(false);
    expect(retentionOperations(h.db)).toEqual([]);
    // me@outlook.com: its credential, enabled state, generation, records, folders, attachment rows and copies stay.
    expect(getSourceConnection(h.db, personal.id)).toEqual(kept.connection);
    expect(h.credentialExists(personal.key)).toBe(true);
    expect(messages(h.db, personal.id)).toBe(kept.messages);
    expect(folders(h.db, personal.id)).toBe(kept.folders);
    expect(attachments(h.db, personal.id)).toBe(kept.attachments);
    expect(copies(h.db, personal.id)).toEqual(kept.copies);
    for (const p of kept.copies) expect(existsSync(join(root, p))).toBe(true);
    expect(h.module.statusExtras!().accounts!.map((a) => [a.key, a.state])).toEqual([[personal.key, 'connected']]);
  });

  it('delete of the account holding attachments removes its attachment rows and copies, and only them', async () => {
    // The fixture's attachments are the personal mailbox's: deleting it proves the copies go with their account.
    const { h, work, personal } = await twoAccounts();
    const root = sourceFilesRoot('outlook-mail');
    const removed = copies(h.db, personal.id);
    expect(attachments(h.db, personal.id)).toBeGreaterThan(0);
    expect(removed.length).toBeGreaterThan(0);
    for (const p of removed) expect(existsSync(join(root, p))).toBe(true);
    const kept = { connection: getSourceConnection(h.db, work.id), messages: messages(h.db, work.id) };
    const requests = microsoftRequests(h);

    expect(await disconnectSource(h.db, 'outlook-mail', 'delete', ports(h), personal.id)).toEqual({
      cleanup: 'complete',
    });

    expect(requests()).toBe(0);
    expect(attachments(h.db, personal.id)).toBe(0);
    expect(total(h.db, 'outlook_mail_attachments')).toBe(0); // the work mailbox has none
    expect(downloads(h.db, personal.id)).toBe(0);
    for (const p of removed) expect(existsSync(join(root, p))).toBe(false);
    expect(total(h.db, 'outlook_mail_file_cleanup')).toBe(0);
    expect(microsoftAccount(h.db, personal.key)).toBeNull();
    expect(h.credentialExists(personal.key)).toBe(false);
    expect(getSourceConnection(h.db, work.id)).toEqual(kept.connection);
    expect(messages(h.db, work.id)).toBe(kept.messages);
    expect(h.credentialExists(work.key)).toBe(true);
  });

  it('keep leaves the records readable as disconnected-retained, forgets the credential, and a reconnect asks consent', async () => {
    const { h, work, personal } = await twoAccounts();
    const before = messages(h.db, work.id);
    const requests = microsoftRequests(h);

    expect(await disconnectSource(h.db, 'outlook-mail', 'keep', ports(h), work.id)).toEqual({ cleanup: 'complete' });

    expect(requests()).toBe(0);
    expect(h.credentialExists(work.key)).toBe(false);
    expect(h.credentialExists(personal.key)).toBe(true);
    expect(liveRecords(h.db, work.id)).toBe(before);
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === work.key)).toMatchObject({
      state: 'disconnected-retained',
      count: before,
    });
    expect(getSourceConnection(h.db, personal.id).enabled).toBe(1);

    vi.restoreAllMocks();
    const asked = h.authCalls.length;
    await h.module.connect({ accountKey: work.key });
    await h.settled();
    const consent = h.authCalls.slice(asked);
    expect(consent).toHaveLength(1);
    expect(consent[0]).toMatchObject({ loginHint: 'fixture-work@contoso.example' });
    expect(consent[0]!.scopes.some((s) => s.endsWith('/Mail.Read'))).toBe(true);
    expect(h.credentialExists(work.key)).toBe(true);
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === work.key)).toMatchObject({ state: 'connected' });
  });

  // Value: protects=Content's detail marks a message retained only after a keep Disconnect, never for a paused
  // (cancelled) account, which is not enabled either; fails_when=the overlay keys on `enabled`, misses the keep, or
  // marks a connected account; why_new=add-microsoft-outlook-mail 12.1 review round 2; seam=module.contentDetail
  it('marks a detail retained after keep only, not after Cancel', async () => {
    const { h, work, personal } = await twoAccounts();
    const retained = (accountId: string): boolean | undefined => {
      const id = (
        h.db.prepare('SELECT record_id id FROM outlook_mail_messages WHERE account_id=? LIMIT 1').get(accountId) as {
          id: string;
        }
      ).id;
      const detail = h.module.contentDetail!(inspectContent(h.db, id)!) as InspectionDetail & { retained?: boolean };
      return detail.retained;
    };
    expect([retained(work.id), retained(personal.id)]).toEqual([false, false]);
    h.module.cancel!(personal.id);
    expect(getSourceConnection(h.db, personal.id).enabled).toBe(0);
    expect(retained(personal.id)).toBe(false);
    await disconnectSource(h.db, 'outlook-mail', 'keep', ports(h), work.id);
    expect([retained(work.id), retained(personal.id)]).toEqual([true, false]);
  });

  it("Disconnect clears the account's failed-import message", async () => {
    const h = track(outlookHarness({ userData, mode: 'default' }));
    h.failBackfills(new OutlookGraphError('outlook-mail-unavailable', 503, null));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await h.module.connect({ backfillDays: 3650 });
    await h.settled();
    const [row] = h.module.statusExtras!().accounts!;
    expect(row).toMatchObject({ state: 'interrupted' });
    await disconnectSource(h.db, 'outlook-mail', 'keep', ports(h), row!.id);
    // Enabled again without a run (as a reconnect does before its import starts): no stale failure is shown.
    const account = microsoftAccount(h.db, row!.key)!;
    setMicrosoftConsent(h.db, account.key, 'outlook-mail', 'granted', Date.now());
    activateOutlookMail(h.db, account.key, account.address, 0);
    const again = h.module.statusExtras!().accounts![0]!;
    expect(again.state).not.toBe('interrupted');
    expect(again.message).toBeUndefined();
  });

  it('refuses an account Brief does not hold, disabling nothing', async () => {
    const { h, work, personal } = await twoAccounts();
    await expect(disconnectSource(h.db, 'outlook-mail', 'delete', ports(h), 'no-such-account')).rejects.toThrow(
      /unknown-account|invalid-retention-scope/,
    );
    for (const row of [work, personal]) {
      expect(getSourceConnection(h.db, row.id).enabled).toBe(1);
      expect(h.credentialExists(row.key)).toBe(true);
    }
    expect(retentionOperations(h.db)).toEqual([]);
  });

  it('a restart mid-delete replays the deletion and finishes it, the other account untouched', async () => {
    const { h, work, personal } = await twoAccounts();
    const personalMessages = messages(h.db, personal.id);
    expect(await disconnectSource(h.db, 'outlook-mail', 'delete', ports(h, { cleanupFiles: 1 }), work.id)).toEqual({
      cleanup: 'pending',
      error: 'retention-pending',
    });
    expect(getSourceConnection(h.db, work.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(retentionOperations(h.db).map((op) => op.accountIds)).toEqual([[work.id]]);
    // Its own row stays, reporting the pending deletion (Retry lives on that account's block).
    expect(h.module.statusExtras!().accounts!.find((a) => a.key === work.key)).toMatchObject({
      id: work.id,
      label: 'fixture-work@contoso.example',
      state: 'cleanup-pending',
      settingsUrl: 'https://myapps.microsoft.com',
      microsoft: { accountType: 'work' },
    });
    // Only its own Connect is fenced while pending; the personal account keeps importing.
    expect(retentionConflict(h.db, 'outlook-mail', undefined, work.key)).toBe(true);
    expect(retentionConflict(h.db, 'outlook-mail', undefined, personal.key)).toBe(false);
    const dispatched = h.backfills().length;
    await h.module.connect({ accountKey: personal.key });
    await h.settled();
    expect(
      h
        .backfills()
        .slice(dispatched)
        .some((s) => s.kind === 'outlook-mail' && s.sourceAccount.id === personal.id),
    ).toBe(true);
    expect(getSourceConnection(h.db, personal.id).enabled).toBe(1);
    expect(h.credentialExists(personal.key)).toBe(true);

    const again = h.relaunch();
    const requests = microsoftRequests(again);
    expect((await replaySourceRetention(again.db, ports(again)))['outlook-mail']).toEqual({ cleanup: 'complete' });
    expect(requests()).toBe(0);
    expect(retentionOperations(again.db)).toEqual([]);
    expect(getSourceConnection(again.db, work.id).phase).toBe('idle');
    expect(messages(again.db, work.id)).toBe(0);
    expect(downloads(again.db, work.id)).toBe(0);
    expect(microsoftAccount(again.db, work.key)).toBeNull();
    // Finished: the account's row is gone; the personal one remains.
    expect(again.module.statusExtras!().accounts!.map((a) => [a.key, a.state])).toEqual([[personal.key, 'connected']]);
    expect(messages(again.db, personal.id)).toBe(personalMessages);
    expect(getSourceConnection(again.db, personal.id).enabled).toBe(1);
  });
});
