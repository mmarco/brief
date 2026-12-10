/** One Apple Mail or Apple Notes account disconnected through the shared keep/delete path (beginSourceDisconnect + runSourceDeletion) while its sibling keeps importing. */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedLocalAppleMail } from './testing/appleMailSeed';
import { activateIcloudMailAccount, keepAppleMailData } from '../db/apple/appleMailAccounts';
import { acceptSourceRetention, beginSourceDisconnect } from '../db/source/sourceRetention';
import { activateAccount } from '../db/source/sourceRepositoryHelpers';
import { activateIcloudCalendarAccount } from '../db/apple/appleCalendarAccounts';
import { bindAppleNotesStore, selectIcloudNotesAccount } from '../db/apple/appleNotes';
import { icloudNotesBinding } from './appleNotesSourceDriver';
import { runSourceDeletion } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { open } from '../db';
import { startAppleNotesDisconnect } from '../db/apple/appleNotes';
import { seedLocalAppleNotes } from './testing/appleNotesSeed';
import { inspectionSummaries } from '../db/source/sourceInspection';
import { sourceEligibleSql } from '../db/source/sourceRetrieval';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('keeps or deletes the iCloud Mail account, which has no local mail store', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-icloud-retention-'));
  dirs.push(root);
  const db = open(join(root, 'brief.db'));
  try {
    const icloud = activateIcloudMailAccount(db, 'ada@icloud.example', 0);
    keepAppleMailData(db, icloud.id);
    expect(getSourceConnection(db, icloud.id).enabled).toBe(0);
    const again = activateIcloudMailAccount(db, 'ada@icloud.example', 0);
    expect(again.id).toBe(icloud.id);
    beginSourceDisconnect(db, 'apple-mail', 'delete', icloud.id);
    expect(getSourceConnection(db, icloud.id).phase).toBe('deleting');
  } finally {
    db.close();
  }
});

it('accepts 1 Disconnect of the 4 iCloud sources of 1 Apple Account as 1 group (D12)', () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-icloud-group-'));
  dirs.push(root);
  const db = open(join(root, 'brief.db'));
  const address = 'ada@icloud.example';
  try {
    const ids = [
      activateIcloudMailAccount(db, address, 0).id,
      activateAccount(db, 'apple-contacts', address, address, 'contacts-cleanup-pending').account.id,
      activateIcloudCalendarAccount(db, address).id,
      selectIcloudNotesAccount(db, bindAppleNotesStore(db, icloudNotesBinding(address), true), address, true)[0]!.id,
    ];
    const group = ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'] as const;
    acceptSourceRetention(db, group, 'keep', { accountKey: address });
    expect(ids.map((id) => getSourceConnection(db, id).enabled)).toEqual([0, 0, 0, 0]);
  } finally {
    db.close();
  }
});

it('targets one Apple Mail account while the sibling remains enabled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-selected-'));
  dirs.push(root);
  const db = open(join(root, 'brief.db'));
  const options = { filesRoot: join(root, 'source-files', 'apple-mail') };
  try {
    const { account: first } = await seedLocalAppleMail(db, options.filesRoot);
    const sibling = ensureSourceAccount(db, 'apple-mail', JSON.stringify([first.epoch, 'local://sibling/Inbox']));
    db.prepare('INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,?,?)').run(
      sibling.id,
      first.epoch,
      'local://sibling/Inbox',
    );
    setSourceEnabled(db, sibling.id, true);
    expect(() => keepAppleMailData(db, 'wrong')).toThrow('unknown-mail-account');
    expect(() => beginSourceDisconnect(db, 'apple-mail', 'keep', 'wrong')).toThrow('unknown-mail-account');
    const ports = inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot });
    const firstRecord = db
      .prepare("SELECT id,revision FROM source_records WHERE account_id=? AND state='live' LIMIT 1")
      .get(first.id) as { id: string; revision: number };
    beginSourceDisconnect(db, 'apple-mail', 'delete', sibling.id);
    expect(
      db
        .prepare(
          `SELECT 1 ok FROM source_records r JOIN source_connections c ON c.account_id=r.account_id WHERE r.id=? AND ${sourceEligibleSql('r', 'c', 'active')}`,
        )
        .get(firstRecord.id),
    ).toEqual({ ok: 1 });
    expect(await runSourceDeletion(db, 'apple-mail', ports)).toEqual({ cleanup: 'complete' });
    expect(getSourceConnection(db, first.id)).toMatchObject({ enabled: 1, phase: 'idle' });
    setSourceEnabled(db, sibling.id, true);
    beginSourceDisconnect(db, 'apple-mail', 'delete', first.id);
    expect(getSourceConnection(db, first.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(getSourceConnection(db, sibling.id)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(await runSourceDeletion(db, 'apple-mail', ports)).toEqual({ cleanup: 'complete' });
    expect(getSourceConnection(db, first.id)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(
      db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(first.id),
    ).toEqual({ n: 0 });
    expect(getSourceConnection(db, sibling.id)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
    beginSourceDisconnect(db, 'apple-mail', 'keep', sibling.id);
    expect(getSourceConnection(db, sibling.id)).toMatchObject({ enabled: 0, phase: 'idle' });
  } finally {
    db.close();
  }
});

it('targets one Apple Notes account without erasing the sibling', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brief-notes-selected-'));
  dirs.push(root);
  const db = open(join(root, 'brief.db'));
  try {
    const [first, sibling] = seedLocalAppleNotes(db);
    expect(first).toBeDefined();
    expect(sibling).toBeDefined();
    const count = (id: string) =>
      (db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(id) as { n: number })
        .n;
    expect(count(first!.id)).toBeGreaterThan(0);
    expect(count(sibling!.id)).toBeGreaterThan(0);
    expect(() => startAppleNotesDisconnect(db, 'wrong')).toThrow('unknown-notes-account');
    expect(() => beginSourceDisconnect(db, 'apple-notes', 'delete', 'wrong')).toThrow('unknown-notes-account');
    beginSourceDisconnect(db, 'apple-notes', 'delete', first!.id);
    expect(getSourceConnection(db, first!.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(db.prepare('SELECT 1 FROM apple_notes_disconnect_pending').get()).toBeDefined();
    expect(getSourceConnection(db, sibling!.id)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(
      inspectionSummaries(db).find((s) => s.source === 'apple-notes' && s.accountId === sibling!.id)?.count,
    ).toBeGreaterThan(0);
    expect(await runSourceDeletion(db, 'apple-notes', inProcessRetentionPorts(db))).toEqual({ cleanup: 'complete' });
    expect(getSourceConnection(db, first!.id)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(db.prepare('SELECT 1 FROM apple_notes_disconnect_pending').get()).toBeUndefined();
    expect(count(first!.id)).toBe(0);
    expect(count(sibling!.id)).toBeGreaterThan(0);
    expect(getSourceConnection(db, sibling!.id)).toMatchObject({ enabled: 1, phase: 'idle' });
    expect(
      inspectionSummaries(db).find((s) => s.source === 'apple-notes' && s.accountId === sibling!.id)?.count,
    ).toBeGreaterThan(0);
    beginSourceDisconnect(db, 'apple-notes', 'keep', sibling!.id);
    expect(getSourceConnection(db, sibling!.id)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(count(sibling!.id)).toBeGreaterThan(0);
  } finally {
    db.close();
  }
});
