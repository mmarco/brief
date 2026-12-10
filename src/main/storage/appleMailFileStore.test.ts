/**
 * Apple Mail's attachment files on the shared source-file store: the iCloud file pass (add-browser-session-sources task
 * 10.2) reads each part from a fake iCloud Mail client, and the store keeps, verifies, fences and removes the copies.
 */
import { it, expect } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../../db/index';
import { mailControlGeneration } from '../../db/apple/appleMailAccounts';
import { beginSourceDisconnect, removeSourceRecords } from '../../db/source/sourceRetention';
import { getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import {
  appleMailFileJob,
  changeAppleMailFile,
  claimAppleMailFile,
  currentAppleMailFile,
  finishAppleMailFile,
  failAppleMailFile,
} from '../../db/apple/appleMailFiles';
import { FAKE_ICLOUD_MAIL_FILE, fakeIcloudMail } from '../../connectors/apple-mail/testing/fakeIcloudMail';
import { runAppleMailSource, type AppleMailRunOptions } from '../appleMailSourceDriver';
import {
  cleanupAppleMailFiles,
  downloadIcloudMailFiles,
  inspectedAppleMailFile,
  safeAppleMailPath,
  verifiedAppleMailFile,
  type IcloudMailPartReader,
} from './appleMailFileStore';
import { settleFailedTransfer } from './sourceFileStore';
import { SourceItemError } from '../../source/itemErrors';
import { retainThenPurge } from '../testing/retainedMediaPurge';

const NOW = Date.UTC(2026, 11, 6);
const bytes: IcloudMailPartReader = { partBytes: async () => FAKE_ICLOUD_MAIL_FILE };

/** 1 imported iCloud message with the attachment `report.pdf` (and `moreFiles` more), its copies still queued. */
async function setup(moreFiles = 0) {
  const root = mkdtempSync(join(tmpdir(), 'brief-mail-files-'));
  const db = open(join(root, 'brief.db'));
  const options: AppleMailRunOptions = {
    client: fakeIcloudMail({ now: NOW, attachment: true, moreFiles }),
    activate: true,
    controlGeneration: mailControlGeneration(db),
    days: 30,
    workDomains: [],
    filesRoot: join(root, 'source-files', 'apple-mail'),
    signal: new AbortController().signal,
    now: () => NOW,
  };
  await runAppleMailSource(db, { ...options, step: 'metadata' });
  const a = db.prepare("SELECT id FROM source_accounts WHERE source='apple-mail'").get() as { id: string };
  const generation = getSourceConnection(db, a.id).generation;
  const id = db.prepare("SELECT id FROM apple_mail_attachments WHERE filename='report.pdf'").pluck().get() as string;
  const copy = (reader: IcloudMailPartReader = bytes, signal = new AbortController().signal) =>
    downloadIcloudMailFiles(db, options.filesRoot, a.id, generation, reader, signal);
  return {
    root,
    db,
    options,
    a,
    generation,
    id,
    copy,
    close: () => {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const failing = (error: Error): IcloudMailPartReader => ({
  partBytes: async () => {
    throw error;
  },
});

it('keeps disk failures retryable, detects same-size corruption and rejects disabled retry', async () => {
  const f = await setup();
  try {
    await f.copy(failing(Object.assign(new Error('full'), { code: 'ENOSPC' })));
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'failed' });
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    const path = (await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id))!;
    expect(readFileSync(path, 'utf8')).toBe('pdf');
    writeFileSync(path, 'bad');
    // Ordinary inspection checks presence/size without reading attachment bytes.
    expect(await inspectedAppleMailFile(f.db, f.options.filesRoot, f.id)).toBe(path);
    expect(await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id)).toBeNull();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('missing');
    setSourceEnabled(f.db, f.a.id, false);
    expect(() => changeAppleMailFile(f.db, f.id, 'retry')).toThrow('reconnect-required');
  } finally {
    f.close();
  }
});
// Task 14.4: a job whose copy is gone reports no stored size (Content shows `bytes` as "N bytes stored" whatever the state).
it('a failed copy, and a Retry of a missing copy, leave no stored size or digest', async () => {
  const f = await setup();
  try {
    await f.copy(failing(Object.assign(new Error('io'), { code: 'EIO' })));
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({
      state: 'failed',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    const path = (await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id))!;
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'downloaded', byte_count: 3 });
    rmSync(path);
    expect(await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id)).toBeNull();
    changeAppleMailFile(f.db, f.id, 'retry');
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({
      state: 'pending',
      relative_path: null,
      byte_count: null,
      digest: null,
    });
    changeAppleMailFile(f.db, f.id, 'cancel');
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'cancelled', byte_count: null, digest: null });
  } finally {
    f.close();
  }
});
it('completes a metadata check with files pending and drains a bounded file phase', async () => {
  const f = await setup();
  try {
    const checked = await runAppleMailSource(f.db, { ...f.options, activate: false, step: 'metadata' });
    expect(checked.accountOutcomes?.some((o) => o.state === 'completed')).toBe(true);
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('pending');
    const files = await runAppleMailSource(f.db, { ...f.options, activate: false, step: 'files', maxFileJobs: 1 });
    expect(files.accountOutcomes?.some((o) => o.state === 'yielded')).toBe(true);
    expect(
      f.db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='downloaded'").get(),
    ).toEqual({ n: 1 });
  } finally {
    f.close();
  }
});
it('reports a part the page does not give yet, and copies it after a Retry', async () => {
  const f = await setup();
  try {
    await f.copy(failing(new Error('mail-file-not-downloaded')));
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('not-downloaded');
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('downloaded');
  } finally {
    f.close();
  }
});
it('rejects hostile destinations and a copy larger than its declared size', async () => {
  const f = await setup();
  try {
    await expect(safeAppleMailPath(f.options.filesRoot, f.a.id, f.a.id + '/../escape')).rejects.toThrow();
    await f.copy({ partBytes: async () => Buffer.from('pdf!') });
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'failed', error_code: 'attachment-size-mismatch' });
  } finally {
    f.close();
  }
});
it('fences Disconnect on an independent connection during a part read', async () => {
  const f = await setup(),
    other = open(join(f.root, 'brief.db'));
  try {
    await expect(
      f.copy({
        partBytes: async () => {
          beginSourceDisconnect(other, 'apple-mail', 'delete', f.a.id);
          removeSourceRecords(other, 'apple-mail', f.a.id);
          return FAKE_ICLOUD_MAIL_FILE;
        },
      }),
    ).rejects.toThrow('stale-generation');
    expect(appleMailFileJob(f.db, f.id)).toBeUndefined();
    await cleanupAppleMailFiles(f.db, f.options.filesRoot);
    expect(f.db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
  } finally {
    other.close();
    f.close();
  }
});
it('does not let stale publication or failure replace a newer attempt on a second connection', async () => {
  const f = await setup(),
    other = open(join(f.root, 'brief.db'));
  try {
    const old = claimAppleMailFile(f.db, f.id, f.generation, f.a.id + '/old.tmp', f.a.id + '/old');
    changeAppleMailFile(other, f.id, 'cancel');
    changeAppleMailFile(other, f.id, 'retry');
    const fresh = claimAppleMailFile(other, f.id, f.generation, f.a.id + '/new.tmp', f.a.id + '/new');
    expect(currentAppleMailFile(f.db, old)).toBe(false);
    expect(() => finishAppleMailFile(f.db, old)).toThrow();
    failAppleMailFile(f.db, old, 'late');
    expect(currentAppleMailFile(other, fresh)).toBe(true);
    other.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(fresh.record_id);
    expect(() => finishAppleMailFile(f.db, fresh)).toThrow();
  } finally {
    other.close();
    f.close();
  }
});
it('does not let an old file failure erase a replacement part job on another connection', async () => {
  const f = await setup(),
    other = open(join(f.root, 'brief.db'));
  let replaced = false;
  try {
    await f.copy({
      partBytes: async () => {
        if (!replaced && appleMailFileJob(f.db, f.id)?.state === 'downloading') {
          replaced = true;
          other
            .transaction(() => {
              other.prepare("UPDATE apple_mail_attachments SET fingerprint='replacement' WHERE id=?").run(f.id);
              other
                .prepare(
                  "UPDATE apple_mail_attachment_downloads SET fingerprint='replacement',state='pending',temp_path=NULL,relative_path=NULL WHERE attachment_id=?",
                )
                .run(f.id);
            })
            .immediate();
        }
        return FAKE_ICLOUD_MAIL_FILE;
      },
    });
    expect(replaced).toBe(true);
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'downloaded', fingerprint: 'replacement' });
    expect(f.db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
  } finally {
    other.close();
    f.close();
  }
});
it('stops the pass when the Apple session is lost, and a Retry copies the part later', async () => {
  const f = await setup();
  try {
    await expect(
      f.copy(failing(Object.assign(new Error('signed out'), { name: 'BrowserSignInNeededError' }))),
    ).rejects.toMatchObject({ name: 'BrowserSignInNeededError' });
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'failed', error_code: 'download-failed' });
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('downloaded');
  } finally {
    f.close();
  }
});
it('fails only the job of a part that the message does not hold, and the pass goes on (make-source-imports-resilient 11.4)', async () => {
  const f = await setup(1);
  try {
    // The page cannot find part 2 in the raw message; part 3 is there.
    const missing: IcloudMailPartReader = {
      partBytes: async (_folder, _uid, partId) => {
        if (partId === '2') throw new SourceItemError('apple-mail-part-missing', 'attachment', null);
        return FAKE_ICLOUD_MAIL_FILE;
      },
    };
    // The pass ends without an error, so the Apple Account stays connected.
    await expect(f.copy(missing)).resolves.toBeUndefined();
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'failed', error_code: 'apple-mail-part-missing' });
    const other = f.db.prepare("SELECT id FROM apple_mail_attachments WHERE filename='report-1.pdf'").pluck().get();
    expect(appleMailFileJob(f.db, other as string)?.state).toBe('downloaded');
    // The next pass does not read the failed part again.
    await expect(f.copy(missing)).resolves.toBeUndefined();
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'failed', error_code: 'apple-mail-part-missing' });
  } finally {
    f.close();
  }
});
it('returns a copy the pass itself cancelled to pending instead of failing it with a numeric code', async () => {
  const f = await setup();
  try {
    const pass = new AbortController();
    await expect(
      f.copy(
        {
          partBytes: async () => {
            pass.abort();
            return FAKE_ICLOUD_MAIL_FILE;
          },
        },
        pass.signal,
      ),
    ).rejects.toThrow();
    const rows = f.db.prepare('SELECT state,error_code FROM apple_mail_attachment_downloads').all() as Array<{
      state: string;
      error_code: unknown;
    }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.state === 'pending' && r.error_code === null)).toBe(true);
    expect(f.db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('downloaded');
  } finally {
    f.close();
  }
});
it('settles a stall as download-stalled for Retry, a pass cancellation as a requeue, and a job cancel with its own code', () => {
  const codes = { cancelledCode: 'download-cancelled', failedCode: 'download-failed' };
  // A stalled transfer aborts its own controller with a coded reason; the pass is not cancelled.
  const stalled = new AbortController();
  stalled.abort(Object.assign(new Error('download-stalled'), { code: 'download-stalled' }));
  expect(settleFailedTransfer(new AbortController().signal, stalled.signal, new Error('aborted'), codes)).toEqual({
    release: false,
    code: 'download-stalled',
  });
  const pass = new AbortController();
  pass.abort();
  expect(settleFailedTransfer(pass.signal, pass.signal, pass.signal.reason, codes)).toEqual({ release: true });
  // A reasonless abort's DOMException code (20) never becomes an error code.
  const job = new AbortController();
  job.abort();
  expect(settleFailedTransfer(new AbortController().signal, job.signal, job.signal.reason, codes)).toEqual({
    release: false,
    code: 'download-cancelled',
  });
});

// retain-deleted-source-records (plan section 7): only Brief's own copy is removed.
it('shows a deleted message’s held copy in the retained detail and removes only Brief’s copy', async () => {
  const f = await setup();
  try {
    await f.copy();
    const copyPath = (await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id))!;
    const recordId = f.db
      .prepare('SELECT record_id FROM apple_mail_attachments WHERE id=?')
      .pluck()
      .get(f.id) as string;
    const { manifest, status } = await retainThenPurge(f.db, recordId, f.options.filesRoot, () =>
      cleanupAppleMailFiles(f.db, f.options.filesRoot, f.a.id),
    );
    expect(manifest?.attachments.find((a) => a.id === f.id)).toMatchObject({ state: 'downloaded' });
    expect(status).toMatchObject({ status: 'complete' });
    expect(existsSync(copyPath)).toBe(false);
  } finally {
    f.close();
  }
});
