import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { readAttachmentFacts } from '../../db/source/sourceAttachments';
import type { SourcePayload } from '../../source/contract';
import { listRecordsTool } from './listRecords';
import { toolDeps, getRecord } from './testing';

let directory: string;
let db: Db;
let writer: Db;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'brief-attachment-snapshot-'));
  const path = join(directory, 'brief.db');
  db = open(path);
  writer = open(path);
});

afterEach(() => {
  vi.restoreAllMocks();
  writer.close();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function content(kind: 'image' | 'video', body: string): (payload: SourcePayload) => void {
  return (payload) => {
    if (payload.source !== 'whatsapp') throw new Error('expected WhatsApp fixture');
    payload.title = 'Snapshot';
    payload.body = body;
    payload.attachments = [
      {
        key: 'media',
        mediaType: kind,
        mimeType: kind === 'image' ? 'image/jpeg' : 'video/mp4',
        filename: 'media',
        size: 42,
        caption: null,
        downloadable: true,
        unavailableAt: null,
      },
    ];
  };
}

it.each(['get_record', 'list_records'] as const)(
  '%s freezes text and attachment facts from one revision during a concurrent backfill commit',
  async (tool) => {
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    seedRecord(db, 'whatsapp', 'snapshot', { edit: content('image', 'snapshot-original-body') });
    await indexAll(db);

    const prepare = db.prepare.bind(db);
    let commits = 0;
    vi.spyOn(db, 'prepare').mockImplementation((sql) => {
      // Commit on a different connection after the tool has read its text,
      // immediately before its separate source attachment-facts query.
      if (commits === 0 && sql.includes('SELECT CASE a.media_type')) {
        commits++;
        seedRecord(writer, 'whatsapp', 'snapshot', {
          revision: 2,
          edit: content('video', 'snapshot-replacement-body'),
        });
      }
      return prepare(sql);
    });

    const outcome =
      tool === 'get_record'
        ? await getRecord(toolDeps(db), { id: 'whatsapp:snapshot' })
        : await listRecordsTool(toolDeps(db), { sources: ['whatsapp'], mediaKind: 'image' });

    expect(commits).toBe(1);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.error);
    expect(outcome.sent).toHaveLength(1);
    expect(outcome.sent[0]?.entry).toMatchObject({ sentRevision: 1 });
    expect(outcome.sent[0]?.entry.bodyMd).toContain('snapshot-original-body');
    expect(outcome.sent[0]?.entry.bodyMd).not.toContain('snapshot-replacement-body');
    if (tool === 'get_record') {
      const facts = { coverage: 'complete', attachments: [expect.objectContaining({ kind: 'image' })] };
      expect(outcome.data.attachments).toEqual(facts);
      expect(outcome.sent[0]?.entry.attachmentFacts).toEqual(facts);
    } else {
      const summary = { coverage: 'complete', kinds: ['image'] };
      expect(outcome.data.records).toEqual([expect.objectContaining({ attachments: summary })]);
      expect(outcome.sent[0]?.entry.attachmentSummary).toEqual(summary);
    }
    // The writer really committed; this is not a rollback or blocked write.
    expect(writer.prepare('SELECT revision FROM source_records WHERE id=?').pluck().get('whatsapp:snapshot')).toBe(2);
    expect(readAttachmentFacts(writer, 'whatsapp', 'whatsapp:snapshot').attachments.map((a) => a.kind)).toEqual([
      'video',
    ]);
  },
);
