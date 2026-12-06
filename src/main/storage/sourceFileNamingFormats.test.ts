import { expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { open } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { imessageFileJobs } from './imessageFileStore';
import { whatsappFileJobs } from './whatsappFileStore';
import { publishSourceFiles, type SourceFileJobs, type SourceFileJob } from './sourceFileStore';
const jpeg = Buffer.from([255, 216, 255, 224, 0, 16, 74, 70, 73, 70]);
const ico = Buffer.alloc(22);
ico.writeUInt16LE(1, 2);
ico.writeUInt16LE(1, 4);
ico.writeUInt32LE(100, 14);
ico.writeUInt32LE(22, 18);
const cases = [
  {
    source: 'imessage',
    filename: 'image.pluginPayloadAttachment',
    mime: null,
    media: null,
    bytes: jpeg,
    expected: 'image.jpg',
  },
  {
    source: 'imessage',
    filename: 'image.pluginPayloadAttachment',
    mime: null,
    media: null,
    bytes: ico,
    expected: 'image.ico',
  },
  {
    source: 'imessage',
    filename: 'unknown.pluginPayloadAttachment',
    mime: null,
    media: null,
    bytes: Buffer.from('unknown'),
    expected: 'unknown.pluginPayloadAttachment',
  },
  {
    source: 'imessage',
    filename: 'Video.MOV',
    mime: 'image/png',
    media: null,
    bytes: Buffer.from('ordinary video'),
    expected: 'Video.MOV',
  },
  { source: 'whatsapp', filename: null, mime: 'image/jpeg', media: 'image', bytes: jpeg, expected: 'Photo.jpg' },
  {
    source: 'whatsapp',
    filename: null,
    mime: 'video/mp4',
    media: 'video',
    bytes: Buffer.from('video bytes'),
    expected: 'Video.mp4',
  },
  {
    source: 'whatsapp',
    filename: null,
    mime: 'image/webp',
    media: 'sticker',
    bytes: Buffer.from('sticker bytes'),
    expected: 'Sticker.webp',
  },
] as const;
it.each(cases)('publishes $source $expected without changing source metadata or bytes', async (c) => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-naming-format-')),
    db = open(join(dir, 'db'));
  try {
    const record = seedRecord(db, c.source, 'format', {
      edit: (p) => {
        if (p.source === 'imessage')
          p.attachments = [
            {
              key: '1',
              filename: c.filename ?? '',
              transferName: c.filename ?? '',
              mimeType: c.mime,
              uti: 'dyn.generic',
              size: c.bytes.length,
              sticker: false,
              originalPath: null,
              missing: false,
            },
          ];
        if (p.source === 'whatsapp')
          p.attachments = [
            {
              key: '1',
              filename: c.filename,
              mimeType: c.mime,
              mediaType: c.media!,
              size: c.bytes.length,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
      },
    });
    const table = c.source + '_attachments',
      id = (db.prepare(`SELECT id FROM ${table} WHERE record_id=?`).get(record.id) as { id: string }).id;
    const metadata = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
    const jobs: SourceFileJobs<SourceFileJob> = c.source === 'imessage' ? imessageFileJobs(db) : whatsappFileJobs(db);
    if (c.source === 'whatsapp')
      db.prepare('UPDATE whatsapp_attachment_downloads SET requested_at=1 WHERE attachment_id=?').run(id);
    setSourceEnabled(db, record.account_id, true);
    const root = join(dir, 'files');
    await publishSourceFiles(
      db,
      jobs,
      root,
      record.account_id,
      getSourceConnection(db, record.account_id).generation,
      new AbortController().signal,
      {
        cancelledCode: 'cancelled',
        failedCode: 'failed',
        maxJobs: 1,
        acquire: async (_job, path) => {
          writeFileSync(path, c.bytes, { flag: 'wx' });
        },
      },
    );
    const row = jobs.local(id)!;
    expect(row.state).toBe(jobs.readyState);
    expect(basename(row.relative_path!)).toBe(c.expected);
    expect(readFileSync(join(root, row.relative_path!))).toEqual(c.bytes);
    expect(db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id)).toEqual(metadata);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
