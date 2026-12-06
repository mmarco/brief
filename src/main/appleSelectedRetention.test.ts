/** One Apple Mail or Apple Notes account disconnected through the shared keep/delete path (beginSourceDisconnect + runSourceDeletion) while its sibling keeps importing. */
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
import { appleMailAccounts, beginAppleMailDeletion, keepAppleMailData } from '../db/apple/appleMailAccounts';
import { beginSourceDisconnect } from '../db/source/sourceRetention';
import { runSourceDeletion } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../db/source/sourceAccounts';
import { open } from '../db';
import { makeSourceNoteStore } from '../connectors/apple-notes/source-fixtures';
import { appleNotesAccounts, appleNotesControlGeneration, startAppleNotesDisconnect } from '../db/apple/appleNotes';
import { runAppleNotesSource } from './appleNotesSourceDriver';
import { inspectionSummaries } from '../db/source/sourceInspection';
import { sourceEligibleSql } from '../db/source/sourceRetrieval';
import { resumeEnabledAppleAccounts } from './appleRetentionResume';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('targets one Apple Mail account while the sibling remains enabled', async () => {
  const { root, db, options } = await appleMailDriverFixture();
  dirs.push(root);
  try {
    await runAppleMailSource(db, options);
    const first = appleMailAccounts(db)[0]!;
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
  const path = join(root, 'NoteStore.sqlite');
  makeSourceNoteStore(path).close();
  const db = open(join(root, 'brief.db'));
  try {
    await runAppleNotesSource(db, {
      path,
      activate: true,
      controlGeneration: appleNotesControlGeneration(db),
      signal: new AbortController().signal,
    });
    const [first, sibling] = appleNotesAccounts(db);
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
    const resume = vi.fn(async () => {});
    expect(resumeEnabledAppleAccounts(db, 'apple-notes', resume, () => {})).toBe(true);
    expect(resume).toHaveBeenCalledOnce();
    beginSourceDisconnect(db, 'apple-notes', 'keep', sibling!.id);
    expect(getSourceConnection(db, sibling!.id)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(count(sibling!.id)).toBeGreaterThan(0);
    expect(resumeEnabledAppleAccounts(db, 'apple-notes', resume, () => {})).toBe(false);
  } finally {
    db.close();
  }
});

it('resumes only still-enabled Apple siblings after a selected account is fenced', async () => {
  const { root, db, options } = await appleMailDriverFixture();
  dirs.push(root);
  try {
    await runAppleMailSource(db, options);
    const first = appleMailAccounts(db)[0]!;
    const sibling = ensureSourceAccount(db, 'apple-mail', JSON.stringify([first.epoch, 'local://sibling/Inbox']));
    db.prepare('INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,?,?)').run(
      sibling.id,
      first.epoch,
      'local://sibling/Inbox',
    );
    setSourceEnabled(db, sibling.id, true);
    beginAppleMailDeletion(db, first.id);
    const resume = vi.fn(async () => {}),
      onError = vi.fn();
    expect(resumeEnabledAppleAccounts(db, 'apple-mail', resume, onError)).toBe(true);
    expect(resume).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    setSourceEnabled(db, sibling.id, false);
    expect(resumeEnabledAppleAccounts(db, 'apple-mail', resume, onError)).toBe(false);
    expect(resume).toHaveBeenCalledOnce();
  } finally {
    db.close();
  }
});
