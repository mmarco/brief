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
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appleMailDriverFixture } from './testing/appleMailDriverFixture';
import { runAppleMailSource } from './appleMailSourceDriver';
import { appleMailAccounts, keepAppleMailData, mailControlGeneration } from '../db/apple/appleMailAccounts';
import { appleMailCleanupPage } from '../db/apple/appleMailFiles';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../db/source/sourceRetention';
import { cleanupAppleMailFiles, verifiedAppleMailFile } from './storage/appleMailFileStore';
import { deleteRetainedSourceData, disconnectSource, replaySourceRetention } from './sourceRetention';
import { inProcessRetentionPorts } from './testing/inProcessRetention';
it('journals Disconnect and fences reconnect until the boot replay finishes it', async () => {
  const { root, db, options } = await appleMailDriverFixture();
  try {
    await runAppleMailSource(db, options);
    const a = appleMailAccounts(db)[0]!;
    const before = mailControlGeneration(db);
    beginSourceDisconnect(db, 'apple-mail', 'delete', a.id);
    expect(mailControlGeneration(db)).toBe(before + 1);
    removeSourceRecords(db, 'apple-mail', a.id);
    expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'deleting' });
    expect(db.prepare('SELECT 1 FROM apple_mail_disconnect_pending').get()).toBeDefined();
    await expect(runAppleMailSource(db, { ...options, controlGeneration: mailControlGeneration(db) })).rejects.toThrow(
      'mail-cleanup-pending',
    );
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
  const { root, db, options } = await appleMailDriverFixture();
  try {
    await runAppleMailSource(db, options);
    const a = appleMailAccounts(db)[0]!;
    const file = db.prepare("SELECT id FROM apple_mail_attachments WHERE filename='report.pdf'").get() as {
      id: string;
    };
    const path = (await verifiedAppleMailFile(db, options.filesRoot, file.id))!;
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
    await expect(runAppleMailSource(db, { ...options, controlGeneration: mailControlGeneration(db) })).rejects.toThrow(
      'mail-cleanup-pending',
    );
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
it('records message completion before held file work, and a failed file leaves the import complete', async () => {
  const { root, db, options } = await appleMailDriverFixture();
  try {
    await runAppleMailSource(db, {
      ...options,
      fileHooks: {
        afterWrite: async () => {
          expect(db.prepare('SELECT phase,last_success_at FROM apple_mail_cutover_state').get()).toEqual({
            phase: 'complete',
            last_success_at: 100001000,
          });
          throw Object.assign(new Error('full'), { code: 'ENOSPC' });
        },
      },
    });
    // The post-import file sweep, then the boot replay with no deletion accepted: neither touches the import.
    await cleanupAppleMailFiles(db, options.filesRoot);
    expect(appleMailCleanupPage(db)).toEqual([]);
    expect(
      (await replaySourceRetention(db, inProcessRetentionPorts(db, { mailFilesRoot: options.filesRoot })))[
        'apple-mail'
      ],
    ).toEqual({ cleanup: 'complete' });
    expect(db.prepare('SELECT phase FROM apple_mail_cutover_state').get()).toEqual({ phase: 'complete' });
    expect(db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='failed'").get()).toEqual({
      n: 2,
    });
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
it('a failed deletion stage is resumed in the same session by operation identity, and keep still refuses it', async () => {
  const { root, db, options } = await appleMailDriverFixture();
  try {
    await runAppleMailSource(db, options);
    const a = appleMailAccounts(db)[0]!;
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
