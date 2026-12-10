import { retentionOperations } from '../db/source/sourceRetentionOperations';
import { retrySourceRetention } from './sourceRetention';
/**
 * Apple Mail Disconnect on the shared keep/delete path (task 11.8): the
 * deletion is journaled (phase 'deleting' plus the older
 * apple_mail_disconnect_pending row), fences reconnect, and the boot replay
 * (`replaySourceRetention`) finishes it, including a file removal that failed
 * the first time.
 */
import { it, expect, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { keepAppleMailData, mailControlGeneration } from '../db/apple/appleMailAccounts';
import { appleMailCleanupPage } from '../db/apple/appleMailFiles';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../db/source/sourceRetention';
import { verifiedAppleMailFile } from './storage/appleMailFileStore';
import { deleteRetainedSourceData, disconnectSource, replaySourceRetention } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
import { reconnectLocalAppleMail, seedLocalAppleMail } from './testing/appleMailSeed';

/** A profile with the earlier local Apple Mail data and its downloaded files. */
async function seeded() {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-retention-'));
  const db = open(join(root, 'brief.db'));
  const options = { filesRoot: join(root, 'source-files', 'apple-mail') };
  const mail = await seedLocalAppleMail(db, options.filesRoot);
  return { root, db, options, ...mail };
}
it('journals Disconnect and fences reconnect until the boot replay finishes it', async () => {
  const { root, db, options, account: a } = await seeded();
  try {
    const before = mailControlGeneration(db);
    beginSourceDisconnect(db, 'apple-mail', 'delete', a.id);
    expect(mailControlGeneration(db)).toBe(before + 1);
    removeSourceRecords(db, 'apple-mail', a.id);
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
    expect(() => reconnectLocalAppleMail(db)).toThrow('mail-cleanup-pending');
    const replay = await replaySourceRetention(db, inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot }));
    expect(replay['apple-mail']).toEqual({ cleanup: 'complete' });
    expect(getSourceConnection(db, a.id).phase).toBe('idle');
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('leaves a Disconnect whose file removal failed pending, and the boot replay retries and finishes it', async () => {
  const { root, db, options, account: a, file } = await seeded();
  try {
    const path = (await verifiedAppleMailFile(db, options.filesRoot, file!.id))!;
    // A non-empty directory where the copy was: unlink fails, so the removal stays journaled.
    rmSync(path);
    mkdirSync(path);
    writeFileSync(join(path, 'held'), 'x');
    const ports = inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot });
    expect(await disconnectSource(db, 'apple-mail', 'delete', ports, a.id)).toEqual({
      cleanup: 'pending',
      error: 'retention-pending',
    });
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(a.id)).toEqual({
      n: 0,
    });
    expect(appleMailCleanupPage(db, a.id).length).toBeGreaterThan(0);
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
    expect(() => reconnectLocalAppleMail(db)).toThrow('mail-cleanup-pending');
    rmSync(path, { recursive: true, force: true });
    const replay = await replaySourceRetention(db, ports);
    expect(replay['apple-mail']).toEqual({ cleanup: 'complete' });
    expect(appleMailCleanupPage(db)).toEqual([]);
    expect(getSourceConnection(db, a.id).phase).toBe('idle');
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('a failed deletion stage is resumed in the same session by operation identity, and keep still refuses it', async () => {
  const { root, db, options, account: a } = await seeded();
  try {
    const ports = inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot });
    const failing = {
      ...ports,
      deleteRecords: vi.fn(async () => {
        throw new Error('worker exited');
      }),
    };
    expect(await disconnectSource(db, 'apple-mail', 'delete', failing, a.id)).toEqual({
      cleanup: 'pending',
      error: 'retention-pending',
    });
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    const live = () =>
      db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(a.id);
    expect(live()).not.toEqual({ n: 0 });
    // Keep never finishes (or silently abandons) a deletion the user asked for.
    expect(() => keepAppleMailData(db, a.id)).toThrow('mail-cleanup-pending');
    await expect(disconnectSource(db, 'apple-mail', 'keep', ports, a.id)).rejects.toThrow('disconnect-pending');
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    // Only the saved operation identity retries its original scope and choice.
    await expect(deleteRetainedSourceData(db, 'apple-mail', ports, a.id)).rejects.toThrow('disconnect-pending');
    expect(await retrySourceRetention(db, retentionOperations(db)[0]!.operationId, ports)).toEqual({
      cleanup: 'complete',
    });
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle' });
    expect(live()).toEqual({ n: 0 });
    expect(appleMailCleanupPage(db, a.id)).toEqual([]);
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeUndefined();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
