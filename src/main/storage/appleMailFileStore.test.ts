import { it, expect } from 'vitest';
import { rmSync, writeFileSync, readFileSync, symlinkSync, existsSync, openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { open } from '../../db/index';
import { appleMailDriverFixture } from '../testing/appleMailDriverFixture';
import { runAppleMailSource } from '../appleMailSourceDriver';
import { appleMailAccounts } from '../../db/apple/appleMailAccounts';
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
import {
  downloadAppleMailFiles,
  inspectedAppleMailFile,
  verifiedAppleMailFile,
  safeAppleMailPath,
  cleanupAppleMailFiles,
} from './appleMailFileStore';
import { mailFileFingerprint } from '../../connectors/apple-mail/source-mime';
import { settleFailedTransfer } from './sourceFileStore';
import { retainThenPurge, treeDigest } from '../testing/retainedMediaPurge';
async function setup() {
  const f = await appleMailDriverFixture();
  const abort = new AbortController();
  await expect(
    runAppleMailSource(f.db, {
      ...f.options,
      signal: abort.signal,
      afterAccept: async (e) => {
        if (e.type === 'batch' && e.terminal) abort.abort();
      },
    }),
  ).rejects.toThrow();
  const a = appleMailAccounts(f.db)[0]!;
  const generation = getSourceConnection(f.db, a.id).generation;
  const file = f.db.prepare("SELECT id FROM apple_mail_attachments WHERE filename='report.pdf'").get() as {
    id: string;
  };
  // This fixture's local report is three bytes; size is required for an automatic copy.
  f.db.prepare('UPDATE apple_mail_attachments SET declared_size=3 WHERE id=?').run(file.id);
  const copy = (hooks: Parameters<typeof downloadAppleMailFiles>[6] = {}) =>
    downloadAppleMailFiles(
      f.db,
      f.options.filesRoot,
      a.id,
      generation,
      join(f.root, 'Mail'),
      new AbortController().signal,
      hooks,
    );
  return {
    ...f,
    a,
    generation,
    id: file.id,
    copy,
    close: () => {
      f.db.close();
      rmSync(f.root, { recursive: true, force: true });
    },
  };
}
it('keeps disk failures retryable, detects same-size corruption and rejects disabled retry', async () => {
  const f = await setup();
  try {
    await f.copy({
      afterWrite: async () => {
        throw Object.assign(new Error('full'), { code: 'ENOSPC' });
      },
    });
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
it('a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest', async () => {
  const f = await setup();
  try {
    await f.copy({
      afterRename: async () => {
        throw Object.assign(new Error('io'), { code: 'EIO' });
      },
    });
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
it('reports unavailable local bytes and succeeds after Mail supplies a resource', async () => {
  const f = await setup();
  try {
    const job = appleMailFileJob(f.db, f.id)!;
    const locator = JSON.parse(job.locator_json!) as {
      path: string;
    };
    const path = join(f.root, 'Mail', locator.path);
    const bytes = readFileSync(path);
    rmSync(path);
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('not-downloaded');
    writeFileSync(path, bytes);
    await runAppleMailSource(f.db, { ...f.options, activate: false });
    // A fresh Mail walk reports unknown size again. The user requests its local copy explicitly.
    changeAppleMailFile(f.db, f.id, 'fetch');
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('downloaded');
  } finally {
    f.close();
  }
});
it('rejects hostile destinations, symlinks, mismatched accounts and declared sizes', async () => {
  const f = await setup();
  try {
    await expect(safeAppleMailPath(f.options.filesRoot, f.a.id, f.a.id + '/../escape')).rejects.toThrow();
    const job = appleMailFileJob(f.db, f.id)!;
    const locator = JSON.parse(job.locator_json!);
    const path = join(f.root, 'Mail', locator.path);
    const bytes = readFileSync(path);
    rmSync(path);
    symlinkSync(
      process.platform === 'win32' ? f.root : '/etc/passwd',
      path,
      process.platform === 'win32' ? 'junction' : 'file',
    );
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('failed');
    rmSync(path);
    writeFileSync(path, bytes);
    locator.fingerprint = await mailFileFingerprint(path);
    f.db
      .prepare('UPDATE apple_mail_attachments SET locator_json=?,declared_size=99 WHERE id=?')
      .run(JSON.stringify(locator), f.id);
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('failed');
    f.db.prepare('UPDATE apple_mail_accounts SET authority=? WHERE account_id=?').run('wrong', f.a.id);
    changeAppleMailFile(f.db, f.id, 'retry');
    await f.copy();
    expect(appleMailFileJob(f.db, f.id)?.state).toBe('failed');
  } finally {
    f.close();
  }
});
for (const seam of ['afterWrite', 'afterRename'] as const)
  it(`fences Disconnect on an independent connection at ${seam}`, async () => {
    const f = await setup(),
      other = open(join(f.root, 'brief.db'));
    try {
      await expect(
        f.copy({
          [seam]: async () => {
            beginSourceDisconnect(other, 'apple-mail', 'delete', f.a.id);
            removeSourceRecords(other, 'apple-mail', f.a.id);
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
it('streams an explicitly requested 256 MiB local attachment with bounded external memory', async () => {
  const f = await setup();
  try {
    const original = appleMailFileJob(f.db, f.id)!;
    const locator = JSON.parse(original.locator_json!);
    const path = join(f.root, 'Mail', locator.path);
    const fd = openSync(path, 'w');
    const chunk = Buffer.alloc(1024 * 1024, 65);
    const size = 256 * 1024 * 1024;
    for (let n = 0; n < 256; n++) writeSync(fd, chunk);
    closeSync(fd);
    Object.assign(locator, { start: 0, end: size, encoding: 'binary', fingerprint: await mailFileFingerprint(path) });
    f.db
      .prepare('UPDATE apple_mail_attachments SET locator_json=?,declared_size=? WHERE id=?')
      .run(JSON.stringify(locator), size, f.id);
    changeAppleMailFile(f.db, f.id, 'fetch');
    const baseline = process.memoryUsage().external;
    let peak = baseline;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().external)), 2);
    try {
      await f.copy();
    } finally {
      clearInterval(timer);
    }
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'downloaded', byte_count: size });
    expect(peak - baseline).toBeLessThan(96 * 1024 * 1024);
    expect(existsSync((await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id))!)).toBe(true);
  } finally {
    f.close();
  }
}, 15000);
it('does not let an old file failure erase a replacement part job on another connection', async () => {
  const f = await setup(),
    other = open(join(f.root, 'brief.db'));
  let replaced = false;
  try {
    await f.copy({
      afterWrite: async () => {
        if (replaced || appleMailFileJob(f.db, f.id)?.state !== 'downloading') return;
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
      },
    });
    expect(appleMailFileJob(f.db, f.id)).toMatchObject({ state: 'downloaded', fingerprint: 'replacement' });
    expect(f.db.prepare('SELECT count(*) n FROM apple_mail_file_cleanup').get()).toEqual({ n: 0 });
  } finally {
    other.close();
    f.close();
  }
});
it('stops acquisition on permission loss instead of completing an empty file run', async () => {
  const f = await setup();
  try {
    await expect(
      f.copy({
        afterWrite: async () => {
          throw Object.assign(new Error('denied'), { code: 'EPERM' });
        },
      }),
    ).rejects.toMatchObject({ code: 'EPERM' });
    expect(f.db.prepare("SELECT count(*) n FROM apple_mail_attachment_downloads WHERE state='pending'").get()).toEqual({
      n: 1,
    });
  } finally {
    f.close();
  }
});
it('returns a copy the pass itself cancelled to pending instead of failing it with a numeric code', async () => {
  const f = await setup();
  try {
    const pass = new AbortController();
    await expect(
      downloadAppleMailFiles(f.db, f.options.filesRoot, f.a.id, f.generation, join(f.root, 'Mail'), pass.signal, {
        afterWrite: async () => {
          pass.abort();
        },
      }),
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

// retain-deleted-source-records (plan section 7): the Mail store Brief copies from is never written.
it('shows a deleted message’s held copy in the retained detail, removes only Brief’s copy, and leaves the Mail store unchanged', async () => {
  const f = await setup();
  try {
    await f.copy();
    const copyPath = (await verifiedAppleMailFile(f.db, f.options.filesRoot, f.id))!;
    const recordId = f.db
      .prepare('SELECT record_id FROM apple_mail_attachments WHERE id=?')
      .pluck()
      .get(f.id) as string;
    const originalSourceDigestBefore = treeDigest(join(f.root, 'Mail'));
    const { manifest, status } = await retainThenPurge(f.db, recordId, f.options.filesRoot, () =>
      cleanupAppleMailFiles(f.db, f.options.filesRoot, f.a.id),
    );
    expect(manifest?.attachments.find((a) => a.id === f.id)).toMatchObject({ state: 'downloaded' });
    expect(status).toMatchObject({ status: 'complete' });
    expect(existsSync(copyPath)).toBe(false);
    const originalSourceDigestAfter = treeDigest(join(f.root, 'Mail'));
    expect(originalSourceDigestAfter).toBe(originalSourceDigestBefore);
  } finally {
    f.close();
  }
});
