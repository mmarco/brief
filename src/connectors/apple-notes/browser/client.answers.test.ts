/**
 * The iCloud Notes client against changed CloudKit answers, with no browser: the iCloud session is a stub that gives
 * each `changes/zone` call the answer of the test. A changed answer stops the account with `BrowserNeedsUpdateError`;
 * it never reads as notes with no title or body.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { IcloudContext, IcloudSession } from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { buildNoteData } from './__fixtures__/noteBody';
import { createIcloudNotesBrowserClient } from './client';

const ME = 'ada@icloud.example';
const stub = vi.hoisted(() => ({ records: [] as unknown[] }));

vi.mock('../../../shared/node/browser-session/icloud', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../shared/node/browser-session/icloud')>()),
  createIcloudSession: (): IcloudSession => ({
    open: async () => ({ address: ME, dataProtection: false }) as IcloudContext,
    reset: () => undefined,
    call: async () => ({
      status: 200,
      json: { zones: [{ syncToken: 'tok-1', moreComing: false, records: stub.records }] },
      text: null,
    }),
    asset: async () => Buffer.alloc(0),
    bytes: async () => null,
  }),
}));

const b64 = (value: string | Buffer): string => Buffer.from(value).toString('base64');
const client = () =>
  createIcloudNotesBrowserClient({} as Page, {
    origins: {} as ProviderOriginSet,
    pacer: {} as Pacer,
    signal: new AbortController().signal,
    account: ME,
  });
const note = (fields: Record<string, unknown> | undefined) => ({
  recordName: 'note-1',
  recordType: 'Note',
  deleted: false,
  ...(fields ? { fields } : {}),
});
const meta = {
  Folder: { type: 'REFERENCE', value: { recordName: 'DefaultFolder-CloudKit', action: 'VALIDATE' } },
  ModificationDate: { type: 'TIMESTAMP', value: 1_700_000_000_000 },
  Deleted: { type: 'INT64', value: 0 },
};

describe('iCloud Notes client: changed answers', () => {
  // Value: protects=a held note keeps its title and body when 1 Note record changes form, and the page still commits;
  // fails_when=a Note with no fields, renamed content fields or another field type reads as a note with no title or
  // body, or stops the whole Apple Account; why_new=make-source-imports-resilient 14.2;
  // seam=createIcloudNotesBrowserClient.changes
  it('gives a Note with no content field or a content field of another type as an unreadable note', async () => {
    for (const fields of [
      undefined,
      meta,
      { ...meta, TitleText: { type: 'STRING', value: 'First' }, TextData: { type: 'BYTES', value: b64('x') } },
      { ...meta, TitleEncrypted: { type: 'STRING', value: 'First' } },
      { ...meta, TextDataEncrypted: { value: b64(buildNoteData('Body')) } },
    ]) {
      stub.records = [note(fields)];
      const page = await client().changes(null);
      expect('changes' in page && page.changes).toEqual([
        { kind: 'unreadable', key: 'note-1', code: 'apple-notes-note-unreadable' },
      ]);
    }
    // The real forms still read: a note with a body only, and a locked note.
    stub.records = [note({ ...meta, TextDataEncrypted: { type: 'ENCRYPTED_BYTES', value: b64(buildNoteData('B')) } })];
    const page = await client().changes(null);
    expect('changes' in page && page.changes[0]).toMatchObject({ kind: 'note', title: null, locked: false });
    stub.records = [note({ ...meta, CryptoInitializationVector: { type: 'BYTES', value: b64('iv') } })];
    const locked = await client().changes(null);
    expect('changes' in locked && locked.changes[0]).toMatchObject({ kind: 'note', locked: true, body: null });
  });

  // Value: protects=no record is skipped while the page token moves past it; fails_when=a live record with no
  // recordType or with a per-record error reads as another type and is never read again; why_new=second review pass
  // 2026-12-07, make-source-imports-resilient 14.2; seam=createIcloudNotesBrowserClient.changes
  it('gives a live record with no recordType, an error or another form as unreadable, and keeps a named other type', async () => {
    stub.records = [
      { recordName: 'note-1', deleted: false, fields: meta },
      { recordName: 'note-2', serverErrorCode: 'BAD_REQUEST' },
      { recordName: 'note-3', recordType: 'Note', fields: 'changed' },
      { recordType: 'Note', fields: 'changed' },
      { recordName: 'att-1', recordType: 'Attachment', deleted: false, fields: {} },
      { recordName: 'gone-1', deleted: true },
    ];
    const page = await client().changes(null);
    const code = 'apple-notes-note-unreadable';
    expect('changes' in page && page.changes).toEqual([
      { kind: 'unreadable', key: 'note-1', code },
      { kind: 'unreadable', key: 'note-2', code },
      { kind: 'other', key: 'att-1' },
      { kind: 'removed', key: 'gone-1' },
      // A record of another form is checked on its own; one with no name has no key, and a digest of its raw form.
      { kind: 'unreadable', key: 'note-3', code },
      { kind: 'unreadable', key: null, code, digest: expect.stringMatching(/^[0-9a-f]{16}$/) },
    ]);
  });

  // Value: protects=a changed zone answer or folder still stops the account and stores nothing; fails_when=the frame
  // of the zone answer or a folder of another form reads as unreadable notes; why_new=make-source-imports-resilient
  // 14.2; seam=createIcloudNotesBrowserClient.changes
  it('stops with needs-update for a zone answer of another form and for a folder of another form', async () => {
    stub.records = 'changed' as unknown as unknown[];
    await expect(client().changes(null)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    stub.records = [
      { recordName: 'folder-1', recordType: 'Folder', fields: { TitleEncrypted: { type: 'STRING', value: 'x' } } },
    ];
    await expect(client().changes(null)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });
});
