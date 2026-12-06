/**
 * Delete from Brief's main-side runner over a real Gmail import with a downloaded attachment copy: the worker's
 * pages (in process here), the source's own file journal and the settle step. Completion requires the owned copy to
 * be physically gone; a crash or a failed removal leaves the job honestly pending or failed, and Retry or the next
 * launch finishes it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../db/index';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { GogGmailClient } from '../connectors/gmail/gog-client';
import {
  createGmailFixture,
  fixtureTokens,
  FIXTURE_SELF_EMAIL,
  type GmailFixtureOptions,
} from '../connectors/gmail/test-fixtures';
import { runGmailSource } from './gmailSourceDriver';
import { gmailFileEngine, pendingGmailFile } from '../db/gmail/gmailFiles';
import { getSourceConnection } from '../db/source/sourceAccounts';
import { writeFileSync } from 'node:fs';
import { cleanupGmailFiles, downloadGmailFiles, verifiedGmailFile } from './storage/gmailFileStore';
import {
  acceptRecordDeletion,
  addRecordPurgeReceipt,
  previewRecordDeletion,
  recordPurgeStatus,
  runRecordPurgePages,
  type HelperEraseTarget,
  type RecordPurgeOptions,
} from '../db/source/sourceRecordPurge';
import { createRetentionFixture, type RetentionFixture } from '../index/testing/retainedSourceFixture';
import { forgetWhatsappStore } from '../db/whatsapp/whatsappAccounts';
import { getSourceLifecycle } from '../db/source/sourceLifecycle';
import { createContentMedia, type PdfDocument } from './media/contentMedia';
import { inProcessReader } from './ipc/testing/reader';
import { setLaunchLocation } from '../db/launchLocation';
import {
  acceptRecordPurge,
  replayRecordPurges,
  retryRecordPurgeJob,
  runRecordPurge,
  settleReleasedPurges,
  type RecordPurgePorts,
} from './recordPurge';

interface Setup {
  dir: string;
  path: string;
  db: Db;
  root: string;
  accountId: string;
  close(): void;
}
let s: Setup | undefined;
afterEach(() => {
  s?.close();
  s = undefined;
});

async function setup(download = true, fixture: GmailFixtureOptions = {}): Promise<Setup> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-record-purge-'));
  const path = join(dir, 'brief.db');
  const db = open(path);
  const root = join(dir, 'files');
  const fx = createGmailFixture(fixture);
  const client = new GogGmailClient({
    binaryPath: '/unused',
    gogHome: dir,
    credentials: { clientId: 'c', clientSecret: 's' },
    tokens: fixtureTokens(),
    spawnFn: fx.spawnFn,
  });
  const account = activateGmail(db, FIXTURE_SELF_EMAIL, 0);
  await runGmailSource(db, client, account, { workDomains: [], signal: new AbortController().signal });
  if (download)
    await downloadGmailFiles(db, root, account.id, account.generation, client, new AbortController().signal);
  const out: Setup = {
    dir,
    path,
    db,
    root,
    accountId: account.id,
    close: () => {
      if (out.db.open) out.db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return out;
}

/** The record and local path of one downloaded attachment copy. */
async function downloaded(f: Setup): Promise<{ recordId: string; attachmentId: string; file: string }> {
  const row = f.db
    .prepare(
      `SELECT a.record_id,a.id FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id
       WHERE d.state='downloaded' ORDER BY a.id LIMIT 1`,
    )
    .get() as { record_id: string; id: string };
  const file = await verifiedGmailFile(f.db, f.root, row.id);
  expect(file).not.toBeNull();
  expect(existsSync(file!)).toBe(true);
  return { recordId: row.record_id, attachmentId: row.id, file: file! };
}

const ports = (f: Setup): RecordPurgePorts & { cleanups: number } => {
  const p = {
    cleanups: 0,
    runPages: async (jobId: string, options?: RecordPurgeOptions) => runRecordPurgePages(f.db, jobId, options),
    cleanupFiles: async (_source: string, accountId: string) => {
      p.cleanups++;
      await cleanupGmailFiles(f.db, f.root, accountId);
    },
  };
  return p;
};

describe('Delete from Brief runner', () => {
  it('completes only after the owned attachment copy is physically removed', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const preview = previewRecordDeletion(s.db, copy.recordId)!;
    expect(preview.ownedFileCount).toBeGreaterThanOrEqual(1);
    const job = acceptRecordDeletion(s.db, preview, Date.now());

    // The worker's pages alone: the copy still exists, so the job is not complete.
    expect(runRecordPurgePages(s.db, job.id)).toMatchObject({
      status: 'pending',
      phase: 'files',
      errorCode: 'file-cleanup-pending',
    });
    expect(existsSync(copy.file)).toBe(true);
    expect(getSourceLifecycle(s.db, copy.recordId)?.state).toBe('deleted-from-brief');

    const result = await runRecordPurge(s.db, job.id, ports(s));
    expect(result).toMatchObject({ status: 'complete', errorCode: null });
    expect(existsSync(copy.file)).toBe(false);
    expect(s.db.prepare('SELECT count(*) n FROM gmail_attachments WHERE record_id=?').get(copy.recordId)).toEqual({
      n: 0,
    });
    expect(
      s.db
        .prepare("SELECT count(*) n FROM source_record_purge_receipts WHERE purge_id=? AND state<>'done'")
        .get(job.id),
    ).toEqual({ n: 0 });
  });

  it('resumes after a crash between the database pages and file cleanup', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, copy.recordId)!, Date.now());
    runRecordPurgePages(s.db, job.id);
    // Crash: the process ends before main removed the file.
    s.db.close();
    s.db = open(s.path);
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'pending', errorCode: 'file-cleanup-pending' });
    expect(existsSync(copy.file)).toBe(true);

    const replayed = await replayRecordPurges(s.db, ports(s));
    expect(replayed).toEqual([expect.objectContaining({ jobId: job.id, status: 'complete' })]);
    expect(existsSync(copy.file)).toBe(false);
    // A second launch finds nothing open.
    expect(await replayRecordPurges(s.db, ports(s))).toEqual([]);
  });

  it('reports a failed removal honestly and completes on Retry', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, copy.recordId)!, Date.now());
    // Something that is not the owned file occupies its path: removal fails, never deletes it.
    unlinkSync(copy.file);
    mkdirSync(copy.file);

    const failed = await runRecordPurge(s.db, job.id, ports(s));
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'file-cleanup-failed' });
    expect(
      s.db.prepare('SELECT purge_state FROM source_record_lifecycle WHERE record_id=?').get(copy.recordId),
    ).toEqual({
      purge_state: 'failed',
    });
    expect(existsSync(copy.file)).toBe(true);

    rmSync(copy.file, { recursive: true });
    expect(await retryRecordPurgeJob(s.db, job.id, ports(s))).toMatchObject({ status: 'complete', errorCode: null });
    expect(
      s.db.prepare('SELECT purge_state FROM source_record_lifecycle WHERE record_id=?').get(copy.recordId),
    ).toEqual({
      purge_state: 'complete',
    });
  });

  /** One pending attachment download of a record, and that record. */
  const pendingOf = (f: Setup): { id: string; recordId: string } => {
    const pending = pendingGmailFile(f.db, f.accountId)!;
    const row = f.db.prepare('SELECT record_id FROM gmail_attachments WHERE id=?').get(pending.id) as {
      record_id: string;
    };
    return { id: pending.id, recordId: row.record_id };
  };

  it('fences every transfer of the record at acceptance, before any purge page runs', async () => {
    s = await setup(false);
    const { id, recordId } = pendingOf(s);
    const generation = getSourceConnection(s.db, s.accountId).generation;
    const temp = `${s.accountId}/staging-transfer`;
    const claimed = gmailFileEngine.claim(s.db, id, generation, temp, temp);
    mkdirSync(join(s.root, s.accountId), { recursive: true });
    writeFileSync(join(s.root, temp), 'bytes being written');

    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, recordId)!, Date.now());
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ phase: 'records' });
    // No purge page has run: the job rows still exist, yet nothing of the record can be claimed, named, prepared,
    // published or finished.
    expect(gmailFileEngine.current(s.db, claimed)).toBe(false);
    expect(() => gmailFileEngine.assignPath(s!.db, claimed, `${s!.accountId}/final-copy`)).toThrow('stale-gmail-file');
    expect(() => gmailFileEngine.preparePublication(s!.db, claimed, 19, 'digest')).toThrow('stale-gmail-file');
    expect(() => gmailFileEngine.finish(s!.db, claimed)).toThrow('stale-gmail-file');
    gmailFileEngine.release(s.db, claimed);
    expect(() => gmailFileEngine.claim(s!.db, id, generation, temp, temp)).toThrow('stale-gmail-file');
    const offered = gmailFileEngine.pending(s.db, s.accountId);
    if (offered)
      expect(
        (s.db.prepare('SELECT record_id FROM gmail_attachments WHERE id=?').get(offered.id) as { record_id: string })
          .record_id,
      ).not.toBe(recordId);

    expect(await runRecordPurge(s.db, job.id, ports(s))).toMatchObject({ status: 'complete' });
    expect(existsSync(join(s.root, temp))).toBe(false);
  });

  it('never reports completion while a transfer that prepared publication before acceptance can still link', async () => {
    s = await setup(false);
    const { id, recordId } = pendingOf(s);
    const generation = getSourceConnection(s.db, s.accountId).generation;
    const temp = `${s.accountId}/staging-publish`;
    const final = `${s.accountId}/linked-copy.bin`;
    let claimed = gmailFileEngine.claim(s.db, id, generation, temp, temp);
    claimed = gmailFileEngine.assignPath(s.db, claimed, final);
    gmailFileEngine.preparePublication(s.db, claimed, 5, 'digest');
    mkdirSync(join(s.root, s.accountId), { recursive: true });
    writeFileSync(join(s.root, temp), 'bytes');

    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, recordId)!, Date.now());
    // The transfer may still be linking: the records phase waits and journals nothing yet.
    expect(runRecordPurgePages(s.db, job.id)).toMatchObject({ status: 'pending', phase: 'records' });
    expect(s.db.prepare('SELECT count(*) n FROM gmail_attachments WHERE record_id=?').get(recordId)).toEqual({ n: 1 });
    // The link lands after acceptance; the transfer's fenced finish fails and journals its paths.
    writeFileSync(join(s.root, final), 'bytes');
    expect(() => gmailFileEngine.finish(s!.db, claimed)).toThrow('stale-gmail-file');
    gmailFileEngine.fail(s.db, claimed, 'download-cancelled');

    const pauses = { n: 0 };
    const result = await runRecordPurge(s.db, job.id, { ...ports(s), pause: async () => void pauses.n++ });
    expect(result).toMatchObject({ status: 'complete' });
    expect(existsSync(join(s.root, final))).toBe(false);
    expect(existsSync(join(s.root, temp))).toBe(false);
    expect(s.db.prepare('SELECT count(*) n FROM source_file_names WHERE attachment_id=?').get(id)).toEqual({ n: 0 });
  });

  it('a boot replay is not held back by a transfer row an ended process left mid-publication', async () => {
    s = await setup(false);
    const { id, recordId } = pendingOf(s);
    const generation = getSourceConnection(s.db, s.accountId).generation;
    const temp = `${s.accountId}/staging-crashed`;
    const final = `${s.accountId}/crashed-copy.bin`;
    let claimed = gmailFileEngine.claim(s.db, id, generation, temp, temp);
    claimed = gmailFileEngine.assignPath(s.db, claimed, final);
    gmailFileEngine.preparePublication(s.db, claimed, 5, 'digest');
    mkdirSync(join(s.root, s.accountId), { recursive: true });
    writeFileSync(join(s.root, final), 'bytes');
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, recordId)!, Date.now());
    // The process ends here; the next launch replays before any acquisition.
    s.db.close();
    s.db = open(s.path);
    expect(await replayRecordPurges(s.db, ports(s))).toEqual([
      expect.objectContaining({ jobId: job.id, status: 'complete' }),
    ]);
    expect(existsSync(join(s.root, final))).toBe(false);
  });

  it('joins duplicate runs of one job', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, copy.recordId)!, Date.now());
    const p = ports(s);
    const [a, b] = await Promise.all([runRecordPurge(s.db, job.id, p), runRecordPurge(s.db, job.id, p)]);
    expect(a).toEqual(b);
    expect(p.cleanups).toBe(1);
    expect(pendingGmailFile(s.db, s.accountId)?.id).not.toBe(copy.attachmentId);
  });
});

describe('Delete from Brief acceptance on main (plan section 6: broadcast invalidation)', () => {
  it('tells every window to drop the record evidence as soon as acceptance commits, then runs the job', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const order: string[] = [];
    const invalidations: unknown[] = [];
    let finished!: () => void;
    const ran = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const base = ports(s);
    const job = await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, {
      ...base,
      runPages: async (jobId, options) => {
        order.push('pages');
        return base.runPages(jobId, options);
      },
      invalidateEvidence: (change) => {
        order.push(`invalidate:${getSourceLifecycle(s!.db, copy.recordId)?.state}`);
        invalidations.push(change);
      },
      announce: () => finished(),
    });
    expect(invalidations).toEqual([{ recordIds: [copy.recordId], accountIds: [] }]);
    expect(job.recordId).toBe(copy.recordId);
    await ran;
    expect(order[0]).toBe('invalidate:deleted-from-brief');
    expect(order.slice(1).every((step) => step === 'pages')).toBe(true);
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'complete' });
  });

  // complete-uat-ws10-navigation-recovery D7.
  it('accepting Delete from Brief clears a location naming the record', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const other = (
      s.db.prepare('SELECT record_id FROM gmail_messages WHERE record_id<>? LIMIT 1').get(copy.recordId) as {
        record_id: string;
      }
    ).record_id;
    const saved = () => (s!.db.prepare('SELECT href FROM app_launch_location').get() as { href: string }).href;
    setLaunchLocation(s.db, `/content/${encodeURIComponent(other)}`, 1);
    await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, ports(s));
    expect(saved()).toBe(`/content/${encodeURIComponent(other)}`);
    setLaunchLocation(s.db, `/content/${encodeURIComponent(other)}`, 1);
    const second = previewRecordDeletion(s.db, other)!;
    await acceptRecordPurge(s.db, second, ports(s));
    expect(saved()).toBe('/');
  });

  it('broadcasts nothing for a stale preview', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const preview = previewRecordDeletion(s.db, copy.recordId)!;
    acceptRecordDeletion(s.db, preview, Date.now());
    const invalidations: unknown[] = [];
    await expect(
      acceptRecordPurge(s.db, preview, { ...ports(s), invalidateEvidence: (c) => invalidations.push(c) }),
    ).rejects.toThrow(/stale-delete-preview/);
    expect(invalidations).toEqual([]);
  });
});

describe('Delete from Brief revokes and cleans the record’s media (plan section 7)', () => {
  const owner = { window: 1, frame: '1:1' };
  async function openMedia(f: Setup, recordId: string) {
    const documents: PdfDocument[] = [];
    const media = createContentMedia({
      db: () => f.db,
      root: () => f.root,
      reader: () => inProcessReader(() => f.db),
      pdf: { open: async (d) => void documents.push(d), stop: () => {}, closeRecord: () => {} },
    });
    const m = (await media.prepare(owner, recordId, () => true))!;
    const pdf = m.attachments.find((a) => a.kind === 'pdf')!;
    expect(await media.openPdf(owner, m.grantId, pdf.id)).toBe(true);
    return { media, documents, manifest: m, pdf };
  }
  const openReceipts = (f: Setup, jobId: string) =>
    f.db
      .prepare("SELECT owner,state FROM source_record_purge_receipts WHERE purge_id=? AND state<>'done' ORDER BY owner")
      .all(jobId);

  /** A record whose downloaded attachment is the fixture's PDF (bodies are downloaded parts too). */
  async function downloadedPdf(f: Setup): Promise<{ recordId: string; file: string }> {
    const row = f.db
      .prepare(
        `SELECT a.record_id,a.id FROM gmail_attachments a JOIN gmail_attachment_downloads d ON d.attachment_id=a.id
         WHERE d.state='downloaded' AND a.mime_type='application/pdf' ORDER BY a.id LIMIT 1`,
      )
      .get() as { record_id: string; id: string };
    const file = await verifiedGmailFile(f.db, f.root, row.id);
    expect(existsSync(file!)).toBe(true);
    return { recordId: row.record_id, file: file! };
  }

  it('revokes at acceptance, before the broadcast, and completes only after the derived outputs are cleaned', async () => {
    s = await setup(true, { attachmentFixtures: true });
    const copy = await downloadedPdf(s);
    const { media, documents, manifest, pdf } = await openMedia(s, copy.recordId);
    const order: string[] = [];
    let cleaned!: () => void;
    const cleaning = new Promise<void>((resolve) => {
      cleaned = resolve;
    });
    let announced!: () => void;
    const done = new Promise<void>((resolve) => {
      announced = resolve;
    });
    const cleanups: unknown[][] = [];
    const job = await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, {
      ...ports(s),
      media: {
        revoke: (recordId, epoch) => {
          order.push(`revoke:${epoch}`);
          media.revokeRecordMedia(recordId, epoch);
        },
        cleanup: async (...args) => {
          cleanups.push(args);
          await cleaning;
        },
      },
      invalidateEvidence: () => order.push('invalidate'),
      announce: () => announced(),
    });
    expect(order).toEqual([`revoke:${job.epoch}`, 'invalidate']);
    expect(media.allowed(owner, `brief-media://content/${manifest.grantId}/${pdf.id}`)).toBe(false);
    expect(documents.filter((d) => !d.signal.aborted)).toHaveLength(0);
    await vi.waitFor(() => expect(cleanups).toEqual([['gmail', s!.accountId, copy.recordId]]));
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'pending' });
    expect(openReceipts(s, job.id)).toContainEqual({ owner: 'media:gmail', state: 'pending' });
    cleaned();
    await done;
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'complete', errorCode: null });
    expect(openReceipts(s, job.id)).toEqual([]);
    expect(existsSync(copy.file)).toBe(false);
    media.dispose();
  });

  it('a media cleanup that fails keeps the job pending, and the next launch finishes it', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const job = await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, {
      ...ports(s),
      media: {
        revoke: () => {},
        cleanup: async () => {
          throw new Error('media-helper-busy');
        },
      },
    });
    await vi.waitFor(() => expect(openReceipts(s!, job.id)).toEqual([{ owner: 'media:gmail', state: 'pending' }]));
    await new Promise((resolve) => setImmediate(resolve));
    expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'pending', errorCode: 'file-cleanup-pending' });
    const [replayed] = await replayRecordPurges(s.db, {
      ...ports(s),
      media: { revoke: () => {}, cleanup: async () => {} },
    });
    expect(replayed).toMatchObject({ jobId: job.id, status: 'complete' });
  });
});

describe('Delete from Brief acceptance cannot misreport after its commit (final review, Important 2)', () => {
  it('a throwing media revoke still broadcasts, runs the job and resolves with it', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const invalidations: unknown[] = [];
    let announced!: () => void;
    const done = new Promise<void>((resolve) => {
      announced = resolve;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const job = await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, {
        ...ports(s),
        media: {
          revoke: () => {
            throw new Error('revoke exploded with secret-subject');
          },
          cleanup: async () => {},
        },
        invalidateEvidence: (change) => invalidations.push(change),
        announce: () => announced(),
      });
      expect(job.recordId).toBe(copy.recordId);
      expect(invalidations).toEqual([{ recordIds: [copy.recordId], accountIds: [] }]);
      await done;
      expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'complete' });
      const logged = warn.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(logged).toMatch(/\[purge\] media revoke failed after acceptance/);
      expect(logged).not.toContain('secret-subject');
      expect(logged).not.toContain(copy.recordId);
    } finally {
      warn.mockRestore();
    }
  });

  it('a throwing broadcast still runs the job and resolves with it', async () => {
    s = await setup();
    const copy = await downloaded(s);
    let announced!: () => void;
    const done = new Promise<void>((resolve) => {
      announced = resolve;
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const job = await acceptRecordPurge(s.db, previewRecordDeletion(s.db, copy.recordId)!, {
        ...ports(s),
        invalidateEvidence: () => {
          throw new Error('window gone');
        },
        announce: () => announced(),
      });
      await done;
      expect(recordPurgeStatus(s.db, job.id)).toMatchObject({ status: 'complete' });
    } finally {
      warn.mockRestore();
    }
  });
});

describe('Delete from Brief reruns a records phase left waiting in the same session (final review, Important 1)', () => {
  it('schedules a bounded rerun after the in-flight wait and completes once the transfer settles', async () => {
    s = await setup(false);
    const { id, recordId } = pendingOf2(s);
    const generation = getSourceConnection(s.db, s.accountId).generation;
    const temp = `${s.accountId}/staging-slow`;
    const final = `${s.accountId}/slow-copy.bin`;
    let claimed = gmailFileEngine.claim(s.db, id, generation, temp, temp);
    claimed = gmailFileEngine.assignPath(s.db, claimed, final);
    gmailFileEngine.preparePublication(s.db, claimed, 5, 'digest');
    mkdirSync(join(s.root, s.accountId), { recursive: true });
    writeFileSync(join(s.root, temp), 'bytes');
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, recordId)!, Date.now());

    const scheduled: { run: () => void; delay: number }[] = [];
    const p: RecordPurgePorts = {
      ...ports(s),
      pause: async () => {},
      later: (run, delay) => void scheduled.push({ run, delay }),
    };
    // The transfer outlasts the bounded wait: the run returns pending in records and schedules one rerun.
    expect(await runRecordPurge(s.db, job.id, p)).toMatchObject({ status: 'pending', phase: 'records' });
    expect(scheduled.map((x) => x.delay)).toEqual([5_000]);
    // Another run while a rerun is scheduled does not stack a second timer.
    await runRecordPurge(s.db, job.id, p);
    expect(scheduled).toHaveLength(1);

    // The rerun fires while the transfer still holds it: it backs off further, no busy loop.
    scheduled.shift()!.run();
    await vi.waitFor(() => expect(scheduled).toHaveLength(1));
    expect(scheduled[0]!.delay).toBeGreaterThan(5_000);

    // The transfer settles (its fenced finish fails); the next rerun completes the job without a relaunch.
    writeFileSync(join(s.root, final), 'bytes');
    expect(() => gmailFileEngine.finish(s!.db, claimed)).toThrow('stale-gmail-file');
    gmailFileEngine.fail(s.db, claimed, 'download-cancelled');
    scheduled.shift()!.run();
    await vi.waitFor(() => expect(recordPurgeStatus(s!.db, job.id)).toMatchObject({ status: 'complete' }));
    expect(existsSync(join(s.root, final))).toBe(false);
    expect(scheduled).toHaveLength(0);
  });

  it('reruns a job left pending in its files phase in the same session', async () => {
    s = await setup();
    const copy = await downloaded(s);
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, copy.recordId)!, Date.now());
    addRecordPurgeReceipt(s.db, job.id, 'media:gmail', copy.recordId, Date.now());
    let busy = true;
    const scheduled: { run: () => void; delay: number }[] = [];
    const p: RecordPurgePorts = {
      ...ports(s),
      pause: async () => {},
      later: (run, delay) => void scheduled.push({ run, delay }),
      media: {
        revoke: () => {},
        cleanup: async () => {
          if (busy) throw new Error('media-helper-busy');
        },
      },
    };
    expect(await runRecordPurge(s.db, job.id, p)).toMatchObject({
      status: 'pending',
      phase: 'files',
      errorCode: 'file-cleanup-pending',
    });
    expect(scheduled.map((x) => x.delay)).toEqual([5_000]);
    busy = false;
    scheduled.shift()!.run();
    await vi.waitFor(() => expect(recordPurgeStatus(s!.db, job.id)).toMatchObject({ status: 'complete' }));
    expect(scheduled).toHaveLength(0);
  });

  it('a scheduled rerun after the profile closed does nothing', async () => {
    s = await setup(false);
    const { id, recordId } = pendingOf2(s);
    const generation = getSourceConnection(s.db, s.accountId).generation;
    let claimed = gmailFileEngine.claim(s.db, id, generation, `${s.accountId}/t`, `${s.accountId}/t`);
    claimed = gmailFileEngine.assignPath(s.db, claimed, `${s.accountId}/f.bin`);
    gmailFileEngine.preparePublication(s.db, claimed, 5, 'digest');
    const job = acceptRecordDeletion(s.db, previewRecordDeletion(s.db, recordId)!, Date.now());
    const scheduled: (() => void)[] = [];
    const p: RecordPurgePorts = { ...ports(s), pause: async () => {}, later: (run) => void scheduled.push(run) };
    await runRecordPurge(s.db, job.id, p);
    expect(scheduled).toHaveLength(1);
    s.db.close();
    expect(() => scheduled[0]!()).not.toThrow();
  });
});

function pendingOf2(f: Setup): { id: string; recordId: string } {
  const pending = pendingGmailFile(f.db, f.accountId)!;
  const row = f.db.prepare('SELECT record_id FROM gmail_attachments WHERE id=?').get(pending.id) as {
    record_id: string;
  };
  return { id: pending.id, recordId: row.record_id };
}

// erase-helper-cached-records: a WhatsApp message's helper-store copy is erased while the account stays linked.
describe('Delete from Brief helper erase', () => {
  let r: RetentionFixture | undefined;
  afterEach(() => {
    r?.close();
    r = undefined;
  });
  const NOW = 1_800_000_000_000;
  function linked(): { fx: RetentionFixture; jobId: string } {
    const fx = createRetentionFixture('whatsapp', { now: () => NOW });
    fx.db
      .prepare(
        "INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,link_state,created_at) VALUES('store-1',?,'e1','1@s.whatsapp.net','linked',?)",
      )
      .run(fx.accountId, NOW);
    const ref = fx.deliver('m-erase', 'held by the helper store');
    const job = acceptRecordDeletion(fx.db, previewRecordDeletion(fx.db, ref.recordId)!, NOW);
    r = fx;
    return { fx, jobId: job.id };
  }
  const helperPorts = (
    fx: RetentionFixture,
    helperErase: NonNullable<RecordPurgePorts['helperErase']>,
    later?: RecordPurgePorts['later'],
  ): RecordPurgePorts => ({
    runPages: async (jobId, options) => runRecordPurgePages(fx.db, jobId, options),
    cleanupFiles: async () => {},
    helperErase,
    ...(later ? { later } : {}),
  });

  it('runs the erase and completes once the helper confirms it', async () => {
    const { fx, jobId } = linked();
    const targets: HelperEraseTarget[] = [];
    const result = await runRecordPurge(
      fx.db,
      jobId,
      helperPorts(fx, async (target) => {
        targets.push(target);
      }),
    );
    expect(targets).toEqual([
      expect.objectContaining({ source: 'whatsapp', storeId: 'store-1', messageId: 'm-erase' }),
    ]);
    expect(result).toMatchObject({ status: 'complete', errorCode: null });
  });

  it('stays pending on a failed erase and runs it again later in the same session', async () => {
    const { fx, jobId } = linked();
    const scheduled: Array<() => void> = [];
    let fail = true;
    const erase = vi.fn(async () => {
      if (fail) throw new Error('whatsapp-store-busy');
    });
    const result = await runRecordPurge(
      fx.db,
      jobId,
      helperPorts(fx, erase, (run) => scheduled.push(run)),
    );
    expect(result).toMatchObject({ status: 'pending', errorCode: 'helper-cache-retained' });
    expect(scheduled).toHaveLength(1);
    fail = false;
    scheduled[0]!();
    await vi.waitFor(() => expect(recordPurgeStatus(fx.db, jobId)).toMatchObject({ status: 'complete' }));
    expect(erase).toHaveBeenCalledTimes(2);
  });

  it('a failed erase does not rerun a job its files phase then failed: it waits for Retry', async () => {
    const { fx, jobId } = linked();
    const scheduled: Array<() => void> = [];
    let filesFailed = false;
    const p: RecordPurgePorts = {
      ...helperPorts(
        fx,
        async () => {
          throw new Error('whatsapp-store-busy');
        },
        (run) => scheduled.push(run),
      ),
      runPages: async (id, options) => {
        if (!filesFailed) return runRecordPurgePages(fx.db, id, options);
        // The settle step found a failed removal (a file the source's owner could not delete).
        fx.db
          .prepare("UPDATE source_record_purges SET status='failed',error_code='file-cleanup-failed' WHERE id=?")
          .run(id);
        return recordPurgeStatus(fx.db, id)!;
      },
      cleanupFiles: async () => {
        filesFailed = true;
      },
    };
    expect(await runRecordPurge(fx.db, jobId, p)).toMatchObject({
      status: 'failed',
      errorCode: 'file-cleanup-failed',
    });
    expect(scheduled).toHaveLength(0);
  });

  it('does not rerun a job that waits only for the helper store’s release (no erase target)', async () => {
    const { fx, jobId } = linked();
    // A key the helper cannot address (helperCleanup 'at-disconnect'): only Disconnect releases it.
    fx.db
      .prepare(
        'UPDATE source_records SET native_key=? WHERE id=(SELECT record_id FROM source_record_purges WHERE id=?)',
      )
      .run('not-a-whatsapp-key', jobId);
    const scheduled: Array<() => void> = [];
    const erase = vi.fn(async () => {});
    expect(
      await runRecordPurge(
        fx.db,
        jobId,
        helperPorts(fx, erase, (run) => scheduled.push(run)),
      ),
    ).toMatchObject({ status: 'pending', errorCode: 'helper-cache-retained' });
    expect(erase).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(0);
  });

  it('keeps today’s behaviour without the port, and boot replay runs the erase', async () => {
    const { fx, jobId } = linked();
    const scheduled: Array<() => void> = [];
    expect(
      await runRecordPurge(fx.db, jobId, {
        runPages: async (id) => runRecordPurgePages(fx.db, id),
        cleanupFiles: async () => {},
        later: (run) => void scheduled.push(run),
      }),
    ).toMatchObject({ status: 'pending', errorCode: 'helper-cache-retained' });
    // Without the erase port the receipt waits for the store's release: no same-session rerun.
    expect(scheduled).toHaveLength(0);
    const replayed = await replayRecordPurges(
      fx.db,
      helperPorts(fx, async () => {}),
    );
    expect(replayed).toEqual([expect.objectContaining({ jobId, status: 'complete' })]);
  });
});

describe('Delete from Brief after a helper store release', () => {
  it('settles the released account’s waiting purge in the same session', async () => {
    const fx = createRetentionFixture('whatsapp', { now: () => 1_800_000_000_000 });
    try {
      fx.db
        .prepare(
          "INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,link_state,created_at) VALUES('store-1',?,'e1','1@s.whatsapp.net','linked',?)",
        )
        .run(fx.accountId, 1_800_000_000_000);
      const ref = fx.deliver('m-keep', 'kept until release');
      const job = acceptRecordDeletion(fx.db, previewRecordDeletion(fx.db, ref.recordId)!, 1_800_000_000_000);
      const scheduled: Array<() => void> = [];
      const p: RecordPurgePorts = {
        runPages: async (jobId, options) => runRecordPurgePages(fx.db, jobId, options),
        cleanupFiles: async () => {},
        later: (run) => void scheduled.push(run),
      };
      expect(await runRecordPurge(fx.db, job.id, p)).toMatchObject({ errorCode: 'helper-cache-retained' });
      // It waits for the release, not a timer.
      expect(scheduled).toHaveLength(0);
      // Keep released the store (the module's release forgets its row).
      forgetWhatsappStore(fx.db, 'store-1');
      // Another account's scope settles nothing of this one.
      expect(await settleReleasedPurges(fx.db, 'whatsapp', { accountIds: ['other'], allAccounts: false }, p)).toEqual(
        [],
      );
      expect(recordPurgeStatus(fx.db, job.id)).toMatchObject({ status: 'pending' });
      expect(
        await settleReleasedPurges(fx.db, 'whatsapp', { accountIds: [fx.accountId], allAccounts: false }, p),
      ).toEqual([expect.objectContaining({ jobId: job.id, status: 'complete' })]);
    } finally {
      fx.close();
    }
  });
});
