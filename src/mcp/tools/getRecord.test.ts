import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { putSourceRecord } from '../../db/source/sourceRecords';
import { getRecords } from './getRecord';
import { getRecord, toolDeps } from './testing';
import { allDayKey } from '../../shared/web/allDayDate';
import { activateGoogleDrive } from '../../db/google/googleDriveAccounts';
import { getCurrentSourceVersion } from '../../db/source/sourceVersions';
import { resolveDriveHit } from '../../main/google/googleDriveResolveHit';
import { readDriveFile } from '../../main/google/googleDriveReadFile';
import type { DriveFile } from '../../connectors/google-drive/source-client';
import type { GoogleDriveLiveClient } from '../../connectors/google-drive/live-client';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

// Value: protects=Ask receives Drive metadata with an explicit bodyless status and no fetched file text; fails_when=Drive preview or description is mislabeled as imported body content; why_new=existing whole-record tests cover mail and notes bodies but no Drive record; seam=none
it('returns a Drive file as metadata only, with no imported body or preview', async () => {
  seedRecord(db, 'google-drive', 'plan', {
    edit: (p) => {
      if (p.source !== 'google-drive') return;
      p.title = 'Quarterly plan';
      p.description = 'Planning notes';
      p.body = '';
      p.bodyStatus = 'not-downloaded';
      p.webViewLink = 'https://drive.google.com/file/d/plan/view';
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'google-drive:plan' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.data).toMatchObject({
    id: 'google-drive:plan',
    source: 'google-drive',
    title: 'Quarterly plan',
    bodyStatus: 'not-downloaded',
    text: '',
    note: expect.stringContaining('body was not imported'),
  });
  expect(out.sent[0]).toMatchObject({ sentAs: 'whole', entry: { bodyMd: '', bodyStatus: 'not-downloaded' } });
  expect(out.data).not.toHaveProperty('previewOnly');
});

it('returns an HTML email whole as sanitized Markdown with participants and roles, frozen whole', async () => {
  const long = 'Paragraph of the offsite plan. '.repeat(1500); // ~45 KB
  seedRecord(db, 'gmail', 'html', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.bodyFormat = 'html';
      p.body = `<html><body><h1>Offsite</h1><p>${long}</p><script>alert(1)</script></body></html>`;
      p.participants = [
        { role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana' },
        { role: 'to', kind: 'email', value: 'me@example.test' },
      ];
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'gmail:html' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const text = out.data.text as string;
  expect(text).toContain('Offsite');
  expect(text.length).toBeGreaterThan(40_000);
  expect(text).not.toMatch(/<\/?(html|body|p|script)\b/);
  expect(text).not.toContain('alert(1)');
  expect(out.data).toMatchObject({
    id: 'gmail:html',
    cite: '{{cite:content:gmail:html}}',
    source: 'gmail',
    bodyStatus: 'ok',
  });
  expect(out.data.participants).toEqual([
    { role: 'sender', name: 'Ana', value: 'ana@example.test' },
    { role: 'to', name: null, value: 'me@example.test' },
  ]);
  expect(out.sent).toHaveLength(1);
  expect(out.sent[0]).toMatchObject({
    sentAs: 'whole',
    entry: { contentId: 'gmail:html', bodyMd: text, sentRevision: 1, bodyFormat: 'html' },
  });
  // The format is for the saved copy's reader. The model does not receive it.
  expect(JSON.stringify(out.data)).not.toContain('bodyFormat');
});

it('sends only safe image attachment facts, with availability separate from body status', async () => {
  seedRecord(db, 'gmail', 'image', {
    edit: (p) => {
      if (p.source === 'gmail')
        p.attachments = [
          {
            partKey: '1',
            attachmentId: 'private-provider-id',
            filename: '/hidden/photo.jpg',
            mimeType: 'image/jpeg',
            disposition: 'attachment',
            contentId: null,
            size: 123,
            bodyFormat: null,
            charset: null,
            inlineData: null,
          },
        ];
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'gmail:image' });
  expect(out.ok && out.data).toMatchObject({
    bodyStatus: 'ok',
    attachments: {
      coverage: 'complete',
      attachments: [
        {
          kind: 'image',
          filename: 'photo.jpg',
          mimeType: 'image/jpeg',
          declaredSize: 123,
          availability: 'not-downloaded',
        },
      ],
    },
  });
  expect(out.ok && out.sent[0]?.entry.attachmentFacts).toEqual(out.ok && out.data.attachments);
  expect(JSON.stringify(out)).not.toContain('private-provider-id');
  expect(JSON.stringify(out)).not.toContain('/hidden/');
});

it('sends Outlook Mail attachment descriptors like Gmail, a cloud link as unavailable other with no link', async () => {
  seedRecord(db, 'outlook-mail', 'files', {
    edit: (p) => {
      if (p.source === 'outlook-mail')
        p.attachments = [
          {
            attachmentId: 'private-graph-id',
            kind: 'file',
            filename: '/hidden/photo.jpg',
            mimeType: 'image/jpeg',
            size: 123,
            isInline: false,
            contentId: null,
            link: null,
          },
          {
            attachmentId: 'private-link-id',
            kind: 'reference',
            filename: 'Plan.docx',
            mimeType: 'application/octet-stream',
            size: null,
            isInline: false,
            contentId: null,
            link: 'https://contoso.sharepoint.com/private-plan',
          },
        ];
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'outlook-mail:files' });
  expect(out.ok && out.data).toMatchObject({
    source: 'outlook-mail',
    bodyStatus: 'ok',
    attachments: {
      coverage: 'complete',
      attachments: [
        {
          kind: 'image',
          filename: 'photo.jpg',
          mimeType: 'image/jpeg',
          declaredSize: 123,
          availability: 'not-downloaded',
        },
        {
          kind: 'other',
          filename: 'Plan.docx',
          mimeType: null,
          declaredSize: null,
          availability: 'unavailable',
        },
      ],
    },
  });
  expect(out.ok && out.sent[0]?.entry.attachmentFacts).toEqual(out.ok && out.data.attachments);
  expect(JSON.stringify(out)).not.toContain('private-');
  expect(JSON.stringify(out)).not.toContain('/hidden/');
});

it('sends the preview labelled as one when the body was never downloaded', async () => {
  seedRecord(db, 'apple-notes', 'p', {
    edit: (p) => {
      p.body = '';
      p.bodyStatus = 'not-downloaded';
      p.preview = 'Only the preview';
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'apple-notes:p' });
  expect(out.ok && out.data).toMatchObject({
    bodyStatus: 'not-downloaded',
    previewOnly: true,
    text: 'Only the preview',
    note: expect.stringContaining('not-downloaded'),
  });
  expect(out.ok && out.sent[0]?.entry).toMatchObject({ bodyStatus: 'not-downloaded', bodyMd: 'Only the preview' });
  // The preview is not the stored body, so the saved copy records no body format (final review, finding 5).
  expect(out.ok && out.sent[0]?.entry).not.toHaveProperty('bodyFormat');
});

it('reports a removed record, an unknown id and a record whose account is deleting as not found', async () => {
  const removed = seedRecord(db, 'apple-notes', 'gone');
  putSourceRecord(db, { ...removed, revision: 2, state: 'deleted' });
  const deleting = seedRecord(db, 'gmail', 'deleting');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(deleting.account_id);
  for (const id of ['apple-notes:gone', 'gmail:deleting', 'nope']) {
    expect(await getRecord(toolDeps(db), { id }), id).toEqual({
      ok: false,
      error: expect.stringContaining('not found'),
    });
  }
});

it('returns a WhatsApp message with its chat and parties, and refuses a deleted one by known ID', async () => {
  seedRecord(db, 'whatsapp', 'w1', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.body = 'see you at the station';
    },
  });
  const out = await getRecord(toolDeps(db), { id: 'whatsapp:w1' });
  expect(out.ok && out.data).toMatchObject({
    source: 'whatsapp',
    text: 'see you at the station',
    participants: [
      { role: 'sender', name: 'Ana', value: '+14155552671' },
      { role: 'to', name: null, value: '+14155552699' },
    ],
  });
  expect(out.ok && out.sent[0]?.entry.metadataLines).toEqual([
    'WhatsApp chat: Ana',
    'Direction: incoming',
    'sender: Ana <+14155552671>',
    'to: +14155552699 (self)',
  ]);
  seedRecord(db, 'whatsapp', 'w2', {
    edit: (p) => {
      if (p.source !== 'whatsapp') return;
      Object.assign(p, { body: '', bodyStatus: 'source-empty', deleted: { at: 5, reason: 'sender-deleted' } });
    },
  });
  const gone = await getRecord(toolDeps(db), { id: 'whatsapp:w2' });
  expect(gone).toEqual({ ok: false, error: expect.stringContaining('not found') });
});

it("gives an all-day occurrence its date, not a time in the Mac's zone, and a timed record its local time", async () => {
  seedRecord(db, 'apple-calendar', 'holiday', {
    edit: (p) => {
      if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') return;
      Object.assign(p, {
        title: 'Founders day',
        allDay: true,
        timestamp: allDayKey('2026-10-03'),
        start: { instant: null, date: '2026-10-03', timeZone: null },
        end: { instant: null, date: '2026-10-04', timeZone: null },
      });
      if (p.source === 'apple-calendar') p.floating = false;
    },
  });
  seedRecord(db, 'gmail', 'mail', {
    edit: (p) => {
      p.timestamp = allDayKey('2026-10-03');
    },
  });
  const allDay = await getRecord(toolDeps(db), { id: 'apple-calendar:holiday' });
  expect(allDay.ok && allDay.data).toMatchObject({ date: '2026-10-03', allDay: true });
  const timed = await getRecord(toolDeps(db), { id: 'gmail:mail' });
  // The same UTC midnight is 8 pm the evening before in New York for a timed record.
  expect(timed.ok && timed.data).toMatchObject({ date: '2026-10-02T20:00:00-04:00' });
  expect(timed.ok && 'allDay' in timed.data).toBe(false);
});

it('returns an Obsidian note with its vault, folder, date, typed properties and resolved links', async () => {
  const budget = seedRecord(db, 'obsidian', 'Budget');
  const plan = seedRecord(db, 'obsidian', 'Plan', {
    edit: (p) => {
      if (p.source !== 'obsidian') return;
      p.body =
        '---\ndue: 2026-10-01\npriority: 2\ndone: false\nrelated: ["[[Budget]]"]\n---\nSee [[Budget]] and [[Missing]] and ![[d.png]].';
      p.properties = [
        { name: 'due', type: 'date', value: '2026-10-01' },
        { name: 'priority', type: 'number', value: 2 },
        { name: 'done', type: 'boolean', value: false },
        { name: 'related', type: 'list', value: ['[[Budget]]'] },
      ];
      p.links = [
        { target: 'Budget', subpath: null, display: null, embed: false, origin: 'property' },
        { target: 'Budget', subpath: null, display: null, embed: false, origin: 'body' },
        { target: 'Missing', subpath: null, display: null, embed: false, origin: 'body' },
        { target: 'd.png', subpath: null, display: null, embed: true, origin: 'body' },
      ];
    },
  });
  const { bindObsidianVault, resolveObsidianLinks } = await import('../../db/obsidian/obsidian');
  bindObsidianVault(db, plan.account_id, { path: '/Users/me/Vault', device: '1', inode: '2', name: 'Vault' }, 1);
  resolveObsidianLinks(db, plan.account_id, { all: true });
  const out = await getRecord(toolDeps(db), { id: plan.id });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.data).toMatchObject({
    source: 'obsidian',
    participants: [],
    allDay: true,
    obsidian: {
      vault: 'Vault',
      folder: 'Notes',
      noteDate: '2026-09-01',
      dateSource: 'property',
      properties: [
        { name: 'due', type: 'date' },
        { name: 'priority', type: 'number', value: 2 },
        { name: 'done', type: 'boolean', value: false },
        { name: 'related', type: 'list' },
      ],
      links: [
        {
          target: 'Budget',
          origin: 'property',
          resolution: 'resolved',
          note: { recordId: budget.id, title: 'Budget' },
        },
        { target: 'Budget', origin: 'body', resolution: 'resolved', note: { recordId: budget.id } },
        { target: 'Missing', resolution: 'unresolved', note: null },
        { target: 'd.png', embed: true, resolution: 'unresolved', note: null },
      ],
    },
  });
  expect(JSON.stringify(out)).not.toContain('/Users/me');
  expect((await getRecord(toolDeps(db), { id: budget.id })).ok).toBe(true);
});

describe('get_record reads a batch (broaden-ask-tools)', () => {
  it('returns several records whole in the order given, once each, frozen whole', async () => {
    const long = 'Paragraph of the offsite plan. '.repeat(1400); // ~42 KB
    for (const key of ['a', 'b', 'c', 'd', 'e'])
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          p.body = key === 'c' ? long : `body ${key}`;
        },
      });
    const out = await getRecords(toolDeps(db), {
      ids: ['gmail:e', 'gmail:a', 'gmail:c', 'gmail:b', 'gmail:d', 'gmail:a'],
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const records = out.data.records as { id: string; text: string }[];
    expect(records.map((r) => r.id)).toEqual(['gmail:e', 'gmail:a', 'gmail:c', 'gmail:b', 'gmail:d']);
    expect(records[2]!.text).toContain(long.trim());
    expect(out.sent.map((s) => [s.entry.contentId, s.sentAs])).toEqual(records.map((r) => [r.id, 'whole']));
    expect(out.data).not.toHaveProperty('notFound');
    // One thread identifier only: the opaque threadId the scope filters take, never the provider's key.
    expect(records[0]).not.toHaveProperty('thread');
  });

  it('returns the found records and lists a removed one as not found', async () => {
    seedRecord(db, 'gmail', 'a');
    seedRecord(db, 'gmail', 'b');
    const out = await getRecords(toolDeps(db), { ids: ['gmail:a', 'gmail:gone', 'gmail:b'] });
    expect(out).toMatchObject({
      ok: true,
      data: { notFound: ['gmail:gone'], notFoundNote: expect.stringContaining('not found') },
    });
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toEqual(['gmail:a', 'gmail:b']);
  });

  it('is an error only when no id is found, and refuses more than 20 ids before reading', async () => {
    expect(await getRecords(toolDeps(db), { ids: ['gmail:gone'] })).toEqual({
      ok: false,
      error: expect.stringContaining('not found'),
    });
    expect(await getRecords(toolDeps(db), { ids: ['gmail:x', 'gmail:y'] })).toEqual({
      ok: false,
      error: expect.stringContaining('None of these records'),
    });
    expect(await getRecords(toolDeps(db), { ids: Array.from({ length: 21 }, (_, i) => `gmail:${i}`) })).toEqual({
      ok: false,
      error: 'ids: pass 1 to 20 record ids',
    });
  });
});

// complete-uat-ws05-search-drive D6 (REV-17/18): read_files reads the current text of the Drive records asked for, and
// the citation binds to the version that read stored.
describe('get_record read_files', () => {
  const NOW = 1_800_000_000_000;
  const docFile = (over: Partial<DriveFile> = {}): DriveFile => ({
    id: 'doc-1',
    name: 'Review',
    mimeType: 'application/vnd.google-apps.document',
    version: '7',
    ...over,
  });
  const fake = {
    getFile: async () => docFile(),
    exportText: async () => ({ text: 'The zephyr review is on Friday.', truncated: false }),
    downloadText: async () => ({ text: '', truncated: false }),
  };
  async function driveRecord(): Promise<string> {
    const account = activateGoogleDrive(db, 'a@example.com');
    const id = await resolveDriveHit(
      db,
      account.id,
      'doc-1',
      () => fake as unknown as GoogleDriveLiveClient,
      new AbortController().signal,
    );
    return id!;
  }
  const withReads = (calls: string[]) => ({
    ...toolDeps(db),
    readDriveFile: async (recordId: string, signal?: AbortSignal) => {
      calls.push(recordId);
      return readDriveFile(
        db,
        recordId,
        () => fake as unknown as GoogleDriveLiveClient,
        signal ?? new AbortController().signal,
        () => NOW,
      );
    },
  });

  it('read_files reads drive ids only; the result names the outcome and Google Drive', async () => {
    const drive = await driveRecord();
    seedRecord(db, 'gmail', 'mail');
    const calls: string[] = [];
    const out = await getRecords(withReads(calls), { ids: [drive, 'gmail:mail'], read_files: true });
    expect(calls).toEqual([drive]);
    if (!out.ok) throw Error(out.error);
    const [file, mail] = out.data.records as Array<Record<string, unknown>>;
    expect(file).toMatchObject({
      text: 'The zephyr review is on Friday.',
      bodyStatus: 'ok',
      driveRead: { outcome: 'complete', from: 'Google Drive' },
    });
    expect(mail).not.toHaveProperty('driveRead');
  });

  it('without read_files nothing fetched', async () => {
    const drive = await driveRecord();
    const calls: string[] = [];
    const out = await getRecords(withReads(calls), { ids: [drive] });
    expect(calls).toEqual([]);
    if (!out.ok) throw Error(out.error);
    expect((out.data.records as Array<Record<string, unknown>>)[0]).toMatchObject({
      text: '',
      bodyStatus: 'not-downloaded',
    });
  });

  it('citation binds to the read version', async () => {
    const drive = await driveRecord();
    const out = await getRecords(withReads([]), { ids: [drive], read_files: true });
    if (!out.ok) throw Error(out.error);
    expect(out.sent[0]).toMatchObject({
      sentAs: 'whole',
      version: getCurrentSourceVersion(db, drive),
      entry: { bodyMd: 'The zephyr review is on Friday.' },
    });
  });

  it('access-lost id not found, and nothing is fetched', async () => {
    const drive = await driveRecord();
    db.prepare(
      `INSERT INTO source_record_lifecycle(record_id,source,state,epoch,deletion_reason,purge_state,updated_at)
       VALUES(?,'google-drive','access-lost',1,'drive-access-lost','none',1)
       ON CONFLICT(record_id) DO UPDATE SET state='access-lost'`,
    ).run(drive);
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(drive);
    const calls: string[] = [];
    const out = await getRecords(withReads(calls), { ids: [drive], read_files: true });
    expect(out.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
