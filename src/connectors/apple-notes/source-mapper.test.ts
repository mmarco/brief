import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { mapSourceNote } from './source-mapper';
import type { SourceNoteRow } from './source-reader';

const base: SourceNoteRow = {
  rowId: 100,
  accountKey: 'account-a',
  noteKey: 'key/a',
  folderKey: 'folder-a',
  folderName: 'Inbox',
  folderParentKey: null,
  title: 'Title',
  snippet: 'Preview only',
  createdAt: null,
  modifiedAt: null,
  pinned: true,
  deleted: false,
  noteData: null,
  cryptoIv: null,
};
const wire = (field: number, data: Buffer): Buffer => Buffer.concat([Buffer.from([field * 8 + 2, data.length]), data]);
const body = (text: string): Buffer => gzipSync(wire(2, wire(3, wire(2, Buffer.from(text)))));

describe('Apple Notes source mapper', () => {
  it('keeps missing dates null and treats downloaded snippets as previews only', () => {
    const result = mapSourceNote(base, 'epoch');
    expect(result.type).toBe('upsert');
    if (result.type !== 'upsert') return;
    expect(result.payload).toMatchObject({
      nativeKey: 'key/a',
      accountKey: 'account-a',
      storeEpoch: 'epoch',
      folderKey: 'folder-a',
      timestamp: null,
      body: '',
      preview: 'Preview only',
      bodyStatus: 'not-downloaded',
      pinned: true,
    });
  });

  it.each([
    { data: Buffer.alloc(0), iv: null, snippet: '', status: 'source-empty', text: '' },
    { data: body(''), iv: null, snippet: 'Table text', status: 'partial', text: '' },
    { data: body('Hello\nworld'), iv: null, snippet: 'Preview only', status: 'ok', text: 'Hello\nworld' },
    { data: body('A\uFFFCB'), iv: null, snippet: 'Preview only', status: 'partial', text: 'AB' },
    { data: Buffer.from('bad'), iv: null, snippet: 'Preview only', status: 'failed', text: '' },
    { data: Buffer.from('cipher'), iv: Buffer.from([1]), snippet: 'Preview only', status: 'encrypted', text: '' },
  ])('preserves $status with body separate from preview', ({ data, iv, snippet, status, text }) => {
    const result = mapSourceNote({ ...base, noteData: data, cryptoIv: iv, snippet }, 'epoch');
    expect(result.type).toBe('upsert');
    if (result.type !== 'upsert') return;
    expect(result.payload.bodyStatus).toBe(status);
    expect(result.payload.body).toBe(text);
    expect(result.payload.preview).toBe(snippet);
  });

  it('emits only explicit source deletion', () => {
    expect(mapSourceNote({ ...base, deleted: true }, 'epoch')).toEqual({ type: 'delete', nativeKey: 'key/a' });
  });
});
