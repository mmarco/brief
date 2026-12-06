import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../../db/index';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { SourceIngestion } from '../../index/sourceIngestion';
import {
  beginSourceOperation,
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
} from '../../db/source/sourceAccounts';
import { outlookMailRepository } from '../../db/outlook-mail/outlookMail';
import { outlookMailFileJob } from '../../db/outlook-mail/outlookMailFiles';
import type { OutlookMailAttachment, OutlookMailPayload } from '../../source/payloads/outlook-mail';
import {
  OutlookGraphError,
  OutlookTokenExpiredError,
  type OutlookMailGraph,
} from '../../connectors/outlook-mail/graph-client';
import { cleanupOutlookMailFiles, downloadOutlookMailFiles, verifiedOutlookMailFile } from './outlookMailFileStore';

const file = (attachmentId: string, filename: string, size: number | null): OutlookMailAttachment => ({
  attachmentId,
  kind: 'file',
  filename,
  mimeType: 'application/pdf',
  size,
  isInline: false,
  contentId: null,
  link: null,
});
const item: OutlookMailAttachment = {
  attachmentId: 'att-item',
  kind: 'item',
  filename: 'Forwarded note',
  mimeType: 'message/rfc822',
  size: 999,
  isInline: false,
  contentId: null,
  link: null,
};
const reference: OutlookMailAttachment = {
  attachmentId: 'att-link',
  kind: 'reference',
  filename: 'Plan',
  mimeType: 'application/octet-stream',
  size: null,
  isInline: false,
  contentId: null,
  link: 'https://contoso.sharepoint.com/plan',
};

interface Fixture {
  dir: string;
  db: Db;
  root: string;
  account: string;
  generation: number;
}
let current: Fixture | null = null;
afterEach(() => {
  current?.db.close();
  if (current) rmSync(current.dir, { recursive: true, force: true });
  current = null;
});

/** One Outlook account holding the given messages (key, timestamp and attachments each). */
function setup(messages: Array<{ key: string; timestamp?: number; attachments: OutlookMailAttachment[] }>): Fixture {
  const dir = mkdtempSync(join(tmpdir(), 'brief-outlook-files-')),
    db = open(join(dir, 'db')),
    root = join(dir, 'files');
  const account = ensureSourceAccount(db, 'outlook-mail', 'fixture');
  setSourceEnabled(db, account.id, true);
  const op = beginSourceOperation(db, account.id, 'outlook-mail-v1');
  const payloads = messages.map(({ key, timestamp, attachments }): OutlookMailPayload => {
    const base = fixturePayload(key, 'outlook-mail');
    if (base.source !== 'outlook-mail') throw new Error('fixture-source');
    return {
      ...base,
      ...(timestamp === undefined ? {} : { timestamp, sentAt: timestamp, receivedAt: timestamp }),
      attachments,
    };
  });
  new SourceIngestion(
    db,
    { 'outlook-mail': outlookMailRepository },
    { limits: { records: 100, bytes: 1_000_000 } },
  ).accept(
    {
      contractVersion: 1,
      source: 'outlook-mail',
      accountId: account.id,
      streamId: 'outlook-mail-v1',
      ingestionOperationId: op.ingestion_operation_id!,
      generation: op.generation,
      batchId: 'page-0',
      sequence: 0,
      checkpoint: null,
      type: 'batch',
      terminal: true,
      mutations: payloads.map((payload) => ({ type: 'upsert' as const, payload })),
    },
    'available',
  );
  current = { dir, db, root, account: account.id, generation: getSourceConnection(db, account.id).generation };
  return current;
}
const jobId = (db: Db, key: string): string =>
  (db.prepare('SELECT id FROM outlook_mail_attachments WHERE attachment_key=?').get(key) as { id: string }).id;
const row = (db: Db, id: string) =>
  db
    .prepare(
      'SELECT state,error_code,temp_path,relative_path FROM outlook_mail_attachment_downloads WHERE attachment_id=?',
    )
    .get(id);
const cleanupRows = (db: Db) => db.prepare('SELECT count(*) n FROM outlook_mail_file_cleanup').get();

type Download = OutlookMailGraph['downloadAttachment'];
/** A fake Graph download that writes `size(attachmentId)` bytes the way graph-client does (exclusive, 0600). */
function writer(size: (attachmentId: string) => number, calls: string[] = []): { downloadAttachment: Download } {
  return {
    async downloadAttachment(_messageId, attachmentId, _kind, path) {
      calls.push(attachmentId);
      const n = size(attachmentId);
      writeFileSync(path, Buffer.alloc(n, 7), { flag: 'wx', mode: 0o600 });
      return n;
    },
  };
}
const pass = (): AbortSignal => new AbortController().signal;

describe('downloadOutlookMailFiles', () => {
  it('publishes a file under the account folder with a readable name', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 8)] }]);
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 8),
      pass(),
    );
    const id = jobId(f.db, 'att-file');
    expect(outlookMailFileJob(f.db, id)).toMatchObject({ state: 'downloaded', byte_count: 8 });
    const path = await verifiedOutlookMailFile(f.db, f.root, id);
    expect(path).not.toBeNull();
    expect(basename(path!)).toBe('deck.pdf');
    expect(dirname(path!)).toBe(join(f.root, f.account));
    expect(existsSync(path!)).toBe(true);
  });

  // Graph's attachment `size` is the stored attachment, overhead included: on a real outlook.com mailbox it read
  // 240 bytes more than the content `$value` returned (2026-11-01 probe). Content may be smaller, never larger.
  it('downloads a file whose content is smaller than its declared size, as Graph reports it', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 1240)] }]);
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 1000),
      pass(),
    );
    expect(outlookMailFileJob(f.db, jobId(f.db, 'att-file'))).toMatchObject({ state: 'downloaded', byte_count: 1000 });
  });

  it('fails a file whose content is larger than its declared size, but never checks an attached item', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 10), item] }]);
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 1234),
      pass(),
    );
    expect(row(f.db, jobId(f.db, 'att-file'))).toMatchObject({
      state: 'failed',
      error_code: 'attachment-size-mismatch',
    });
    expect(outlookMailFileJob(f.db, jobId(f.db, 'att-item'))?.state).toBe('downloaded');
  });

  it('returns a transfer the pass cancelled to pending, leaving no partial bytes', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 8)] }]);
    const abort = new AbortController();
    let partial = '';
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, _a, _k, path, signal) {
            partial = path;
            writeFileSync(path, 'partial', { flag: 'wx', mode: 0o600 });
            abort.abort();
            await new Promise<void>((_resolve, reject) => {
              if (signal.aborted) reject(signal.reason);
              else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
            });
            return 0;
          },
        },
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(row(f.db, jobId(f.db, 'att-file'))).toEqual({
      state: 'pending',
      error_code: null,
      temp_path: null,
      relative_path: null,
    });
    expect(existsSync(partial)).toBe(false);
  });

  it('stops the pass on an expired token and leaves the job pending, not failed, with no orphan', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    const expired = new OutlookTokenExpiredError();
    const calls: string[] = [];
    let partial = '';
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, attachmentId, _k, path) {
            calls.push(attachmentId);
            partial = path;
            writeFileSync(path, 'partial', { flag: 'wx', mode: 0o600 });
            throw expired;
          },
        },
        pass(),
      ),
    ).rejects.toBe(expired);
    expect(calls).toHaveLength(1);
    for (const key of ['att-a', 'att-b'])
      expect(row(f.db, jobId(f.db, key))).toEqual({
        state: 'pending',
        error_code: null,
        temp_path: null,
        relative_path: null,
      });
    expect(existsSync(partial)).toBe(false);
    expect(readdirSync(join(f.root, f.account))).toEqual([]);
    expect(cleanupRows(f.db)).toEqual({ n: 0 });
  });

  it('stops the pass on any error coded as an expired token, releasing the job to pending', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    // Not the client's class: an error that crossed a boundary keeps only its code.
    const expired = Object.assign(new Error('expired'), { code: 'outlook-mail-token-expired' });
    const calls: string[] = [];
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, attachmentId) {
            calls.push(attachmentId);
            throw expired;
          },
        },
        pass(),
      ),
    ).rejects.toBe(expired);
    expect(calls).toHaveLength(1);
    for (const key of ['att-a', 'att-b'])
      expect(row(f.db, jobId(f.db, key))).toMatchObject({ state: 'pending', error_code: null });
  });

  it('stops the pass on a rejected credential, recording that job as failed', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    const rejected = new OutlookGraphError('outlook-mail-credential-rejected', 401, null);
    const calls: string[] = [];
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, attachmentId) {
            calls.push(attachmentId);
            throw rejected;
          },
        },
        pass(),
      ),
    ).rejects.toBe(rejected);
    expect(calls).toHaveLength(1);
    const [first, second] = calls[0] === 'att-a' ? ['att-a', 'att-b'] : ['att-b', 'att-a'];
    expect(row(f.db, jobId(f.db, first!))).toMatchObject({
      state: 'failed',
      error_code: 'outlook-mail-credential-rejected',
    });
    expect(row(f.db, jobId(f.db, second!))).toMatchObject({ state: 'pending' });
  });

  it('stops the pass on a token Graph rejected before expiry, returning the job to the queue (R1-I1)', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    const rejected = new OutlookGraphError('outlook-mail-token-rejected', 401, null);
    const calls: string[] = [];
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, attachmentId) {
            calls.push(attachmentId);
            throw rejected;
          },
        },
        pass(),
      ),
    ).rejects.toBe(rejected);
    expect(calls).toHaveLength(1);
    // The token says nothing about the file: both jobs wait for a pass with a renewed token.
    for (const key of ['att-a', 'att-b'])
      expect(row(f.db, jobId(f.db, key))).toMatchObject({ state: 'pending', error_code: null });
  });

  it('never requests a cloud link', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 8), reference] }]);
    const calls: string[] = [];
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 8, calls),
      pass(),
    );
    expect(calls).toEqual(['att-file']);
    expect(row(f.db, jobId(f.db, 'att-link'))).toMatchObject({ state: 'missing', error_code: 'outlook-cloud-link' });
  });

  it('keeps two same-minute report.pdf copies under distinct names', async () => {
    const minute = Date.UTC(2026, 9, 14, 9, 30);
    const f = setup([
      { key: 'm1', timestamp: minute + 1_000, attachments: [file('att-1', 'report.pdf', 8)] },
      { key: 'm2', timestamp: minute + 20_000, attachments: [file('att-2', 'report.pdf', 8)] },
    ]);
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 8),
      pass(),
    );
    const paths = await Promise.all(
      ['att-1', 'att-2'].map((k) => verifiedOutlookMailFile(f.db, f.root, jobId(f.db, k))),
    );
    expect(paths.every((p) => p !== null && existsSync(p))).toBe(true);
    expect(new Set(paths).size).toBe(2);
  });

  it('removes a published copy once the repository removed its message', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-file', 'deck.pdf', 8)] }]);
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 8),
      pass(),
    );
    const path = (await verifiedOutlookMailFile(f.db, f.root, jobId(f.db, 'att-file')))!;
    const record = f.db.prepare('SELECT * FROM source_records').get() as Parameters<
      typeof outlookMailRepository.remove
    >[1];
    f.db.transaction(() => outlookMailRepository.remove(f.db, record))();
    await cleanupOutlookMailFiles(f.db, f.root, f.account);
    expect(existsSync(path)).toBe(false);
    expect(cleanupRows(f.db)).toEqual({ n: 0 });
  });
});
