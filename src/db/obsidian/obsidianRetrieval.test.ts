/**
 * What Search and Ask read from an Obsidian note (add-obsidian-source 7.1):
 * labelled metadata without an absolute path, no comments, and the note date
 * as an all-day date for `from`/`to`, whatever the Mac's zone.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { indexAll, seedRecord } from '../rag/testing';
import { getSourceRecord } from '../source/sourceRecords';
import { readRetrievalSource } from '../source/sourceRetrieval';
import { bindObsidianVault } from './obsidian';
import { documentText } from '../rag/indexer';
import { runRagSearch } from '../rag/search';
import { allDayKey } from '../../shared/web/allDayDate';
import { search } from '../../mcp/tools/search';
import { listRecordsTool } from '../../mcp/tools/listRecords';
import { fakeRetrieval, TEST_NOW } from '../../mcp/tools/testing';
import type { ToolDeps } from '../../mcp/tools/types';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

function seedNote() {
  const record = seedRecord(db, 'obsidian', 'budget', {
    edit: (p) => {
      if (p.source !== 'obsidian') return;
      p.body =
        '---\nDate: 2019-12-10\nstatus: approved\ntags: [finance]\n---\n# Budget zebrafinch\n\nVisible %%secret reminder%% text';
      p.properties = [
        { name: 'Date', type: 'date', value: '2019-12-10' },
        { name: 'status', type: 'text', value: 'approved' },
        { name: 'tags', type: 'list', value: ['finance'] },
      ];
      p.tags = [{ tag: 'finance', origin: 'property' }];
      p.noteDate = '2019-12-10';
      p.dateSource = 'property';
      p.timestamp = allDayKey('2019-12-10');
      p.modifiedAt = Date.parse('2026-09-01T12:00:00Z');
    },
  });
  bindObsidianVault(
    db,
    record.account_id,
    { path: '/Users/me/Documents/Vault', device: '1', inode: '2', name: 'Vault' },
    1,
  );
  return record;
}

describe('Obsidian retrieval', () => {
  it('reads labelled metadata and the Content text: no comments, no absolute path', async () => {
    const record = seedNote();
    const read = readRetrievalSource(db, getSourceRecord(db, record.id)!)!;
    expect(read.metadata).toMatchObject({
      source: 'obsidian',
      vault: 'Vault',
      folder: 'Notes',
      noteDate: '2019-12-10',
      dateSource: 'property',
      tags: ['finance'],
      properties: [
        { name: 'Date', value: '2019-12-10' },
        { name: 'status', value: 'approved' },
        { name: 'tags', value: 'finance' },
      ],
    });
    const text = documentText(read);
    expect(text).toContain('#finance');
    expect(text).toContain('status: approved');
    expect(text).toContain('zebrafinch');
    expect(text).not.toContain('secret reminder');
    expect(text).not.toContain('/Users/me');
    expect(text).not.toContain('---');
    await indexAll(db);
    expect(db.prepare('SELECT all_day FROM rag_documents WHERE record_id=?').pluck().get(record.id)).toBe(1);
    expect(runRagSearch(db, 'secret reminder', 8, 'lexical', null).hits).toEqual([]);
  });

  it.each(['Pacific/Kiritimati', 'America/Los_Angeles'])(
    'a date-bounded search and listing include a note by its property date (%s)',
    async (zone) => {
      const record = seedNote();
      await indexAll(db);
      const deps: ToolDeps = {
        db,
        retrieval: () => fakeRetrieval(() => runRagSearch(db, 'zebrafinch', 8, 'lexical', null)),
        now: () => TEST_NOW,
        zone,
        region: 'US',
      };
      const inside = await search(deps, { query: 'zebrafinch', from: '2019-12-01', to: '2020-01-01' });
      expect(inside.ok && JSON.stringify(inside.data)).toContain(record.id);
      const outside = await search(deps, { query: 'zebrafinch', from: '2026-08-01', to: '2026-10-01' });
      expect(outside.ok && JSON.stringify(outside.data)).not.toContain(record.id);
      const listed = await listRecordsTool(deps, { sources: ['obsidian'], from: '2019-12-10', to: '2019-12-11' });
      expect(listed.ok && JSON.stringify(listed.data)).toContain(record.id);
      const notListed = await listRecordsTool(deps, { sources: ['obsidian'], from: '2019-12-11', to: '2019-12-12' });
      expect(notListed.ok && JSON.stringify(notListed.data)).not.toContain(record.id);
    },
  );
});
