import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
import type { OutlookMailReadBase } from '../../connectors/outlook-mail/source-client';
import { OutlookGraphError } from '../../connectors/outlook-mail/types';
import { BrowserNeedsUpdateError } from '../../shared/node/browser-session/errors';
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

type Download = OutlookMailReadBase['downloadAttachment'];
/** A fake download that writes `size(attachmentId)` bytes exclusively, with mode 0600. */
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
  it('keeps a source name that resembles the preview label distinct from generated text', async () => {
    const f = setup([{ key: 'm1', attachments: [{ ...item, filename: 'Outlook preview - note.txt' }] }]);
    const id = jobId(f.db, 'att-item');
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      writer(() => 12),
      pass(),
    );
    const path = await verifiedOutlookMailFile(f.db, f.root, id);
    expect(basename(path!)).not.toMatch(/^Outlook preview - .*\.txt$/);
  });
  it('names a text preview separately and keeps the original attachment metadata', async () => {
    const f = setup([{ key: 'm1', attachments: [item] }]);
    const id = jobId(f.db, 'att-item');
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      {
        async downloadAttachment(_m, _id, _kind, path) {
          writeFileSync(path, 'Preview', { flag: 'wx', mode: 0o600 });
          return { preview: true, bytes: 7 };
        },
      },
      pass(),
    );
    expect(outlookMailFileJob(f.db, id)).toMatchObject({
      state: 'downloaded',
      filename: item.filename,
      mime_type: item.mimeType,
    });
    expect(basename((await verifiedOutlookMailFile(f.db, f.root, id))!)).toBe('Outlook preview - Forwarded note.txt');
  });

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

  it('keeps queued files pending when the browser session is lost', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    const lost = new Error('reconnect-needed');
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
            throw lost;
          },
        },
        pass(),
      ),
    ).rejects.toBe(lost);
    expect(calls).toHaveLength(1);
    for (const key of ['att-a', 'att-b'])
      expect(row(f.db, jobId(f.db, key))).toMatchObject({ state: 'pending', error_code: null });
  });

  it('leaves an attached message without MIME for manual retry after its first failure', async () => {
    const f = setup([{ key: 'm1', attachments: [item] }]);
    const calls: string[] = [];
    const downloadAttachment = async () => {
      calls.push('missing');
      throw Object.assign(new Error('missing'), { code: 'outlook-mail-attachment-missing-bytes' });
    };
    for (let i = 0; i < 2; i++) {
      await downloadOutlookMailFiles(f.db, f.root, f.account, f.generation, { downloadAttachment }, pass());
      f.db.prepare('UPDATE outlook_mail_attachment_downloads SET updated_at=1').run();
    }
    expect(calls).toHaveLength(1);
  });

  it('keeps a malformed high-attempt item from blocking a later valid file', async () => {
    const f = setup([{ key: 'm1', attachments: [item, file('att-good', 'good.pdf', 8)] }]);
    const bad = jobId(f.db, 'att-item');
    f.db.prepare('UPDATE outlook_mail_attachment_downloads SET attempts=310 WHERE attachment_id=?').run(bad);
    const calls: string[] = [];
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      {
        async downloadAttachment(_m, id, _kind, path) {
          calls.push(id);
          if (id === 'att-item')
            throw Object.assign(new Error('item shape'), { code: 'outlook-mail-attachment-missing-bytes' });
          writeFileSync(path, Buffer.alloc(8), { flag: 'wx', mode: 0o600 });
          return 8;
        },
      },
      pass(),
    );
    expect(calls).toHaveLength(2);
    expect(calls).toContain('att-item');
    expect(calls).toContain('att-good');
    expect(row(f.db, bad)).toMatchObject({ state: 'failed', error_code: 'outlook-mail-attachment-missing-bytes' });
    expect(outlookMailFileJob(f.db, jobId(f.db, 'att-good'))?.state).toBe('downloaded');
  });

  it('does not treat one changed attachment shape as a lost session', async () => {
    const f = setup([{ key: 'm1', attachments: [item, file('att-good', 'good.pdf', 8)] }]);
    const calls: string[] = [];
    await downloadOutlookMailFiles(
      f.db,
      f.root,
      f.account,
      f.generation,
      {
        async downloadAttachment(_m, id, _kind, path) {
          calls.push(id);
          if (id === 'att-item') throw new BrowserNeedsUpdateError('outlook.GetAttachment');
          writeFileSync(path, Buffer.alloc(8), { flag: 'wx', mode: 0o600 });
          return 8;
        },
      },
      pass(),
    );
    expect(calls).toHaveLength(2);
    expect(calls).toContain('att-item');
    expect(calls).toContain('att-good');
    expect(outlookMailFileJob(f.db, jobId(f.db, 'att-item'))?.state).toBe('failed');
    expect(outlookMailFileJob(f.db, jobId(f.db, 'att-good'))?.state).toBe('downloaded');
  });

  it('stops the pass on a provider cooldown without failing later items', async () => {
    const f = setup([{ key: 'm1', attachments: [file('att-a', 'a.pdf', 8), file('att-b', 'b.pdf', 8)] }]);
    const calls: string[] = [];
    const delayed = new OutlookGraphError('outlook-mail-rate-limited', 429, null);
    await expect(
      downloadOutlookMailFiles(
        f.db,
        f.root,
        f.account,
        f.generation,
        {
          async downloadAttachment(_m, id) {
            calls.push(id);
            throw delayed;
          },
        },
        pass(),
      ),
    ).rejects.toBe(delayed);
    expect(calls).toHaveLength(1);
    expect([row(f.db, jobId(f.db, 'att-a')), row(f.db, jobId(f.db, 'att-b'))]).toContainEqual(
      expect.objectContaining({ state: 'pending' }),
    );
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
