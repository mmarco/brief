import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord, indexAll } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { listRecordsTool } from './listRecords';
import { toolDeps } from './testing';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('freezes a Slack profile snippet as a card before Contact projection', async () => {
  seedRecord(db, 'slack', 'ada-profile', {
    edit: (payload) => {
      if (payload.source !== 'slack') return;
      Object.assign(payload, {
        type: 'profile',
        nativeKey: 'profile:ada',
        teamId: 'T1',
        userId: 'ada',
        handle: 'slack:T1:ada',
        realName: 'Ada',
        displayName: 'Ada',
        jobTitle: null,
        email: null,
        phone: null,
        bot: false,
        deactivated: false,
        external: false,
        self: false,
        context: 'work',
        title: 'Ada',
        timestamp: 1,
        body: 'Ada profile',
        bodyFormat: 'text',
        bodyStatus: 'ok',
      });
    },
  });
  await indexAll(db);
  const result = await listRecordsTool(toolDeps(db), { sources: ['slack', 'apple-contacts'], limit: 10 });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.sent).toHaveLength(1);
  expect(result.sent[0]?.entry.metadataLines).toEqual(['Slack profile: Ada']);
  expect(result.sent[0]?.sentAs).toBe('snippet');
});

it('keeps Contact, sender, date, source and image scope when continuing with only a cursor', async () => {
  await stepContactProjection(db, 'US');
  const start = Date.parse('2026-09-21T12:00:00Z');
  for (let i = 0; i < 55; i++)
    seedRecord(db, 'whatsapp', `photo-${i}`, {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.timestamp = start + i * 1000;
          p.body = `photo ${i}`;
          p.attachments = [
            {
              key: 'media',
              mediaType: 'image',
              mimeType: 'image/jpeg',
              filename: null,
              size: 10,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
        }
      },
    });
  seedRecord(db, 'whatsapp', 'sticker', {
    edit: (p) => {
      if (p.source === 'whatsapp') {
        p.timestamp = start + 56_000;
        p.attachments = [
          {
            key: 'media',
            mediaType: 'sticker',
            mimeType: 'image/webp',
            filename: null,
            size: 10,
            caption: null,
            downloadable: true,
            unavailableAt: null,
          },
        ];
      }
    },
  });
  seedRecord(db, 'gmail', 'elsewhere', {
    edit: (p) => {
      p.timestamp = start;
    },
  });
  // All are images, so losing a retained Contact, role or date predicate
  // exposes a decoy even if the media/source predicates still work.
  for (const key of ['other-contact', 'recipient', 'before-from', 'after-to'])
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.timestamp =
          key === 'before-from'
            ? Date.parse('2026-08-31T23:59:59Z')
            : key === 'after-to'
              ? Date.parse('2026-10-02T00:00:00Z')
              : start + 10_500;
        p.attachments = [
          {
            key: 'media',
            mediaType: 'image',
            mimeType: 'image/jpeg',
            filename: null,
            size: 10,
            caption: null,
            downloadable: true,
            unavailableAt: null,
          },
        ];
        if (key === 'other-contact')
          p.participants = p.participants.map((party) =>
            party.self
              ? party
              : {
                  ...party,
                  party: {
                    ...party.party,
                    jid: '14155552777@s.whatsapp.net',
                    value: '+14155552777',
                    name: 'Other Person',
                  },
                },
          );
        if (key === 'recipient')
          p.participants = p.participants.map((party) => (party.self ? party : { ...party, role: 'to' }));
      },
    });
  await indexAll(db);
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  const contactId = db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='+14155552671'")
    .pluck()
    .get() as string;
  const deps = toolDeps(db);
  const first = await listRecordsTool(deps, {
    sources: ['whatsapp'],
    from: '2026-09-01',
    to: '2026-10-01',
    contactId,
    role: 'sender',
    mediaKind: 'image',
    limit: 25,
  });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const rows = first.data.records as { id: string; attachments: { kinds: string[] } }[];
  expect(rows).toHaveLength(25);
  expect(rows.every((r) => r.id.startsWith('whatsapp:photo-') && r.attachments.kinds.includes('image'))).toBe(true);
  const cursor = first.data.nextCursor as string;
  const second = await listRecordsTool(deps, { cursor, limit: 30 });
  expect(second.ok).toBe(true);
  if (!second.ok) return;
  const more = second.data.records as { id: string }[];
  expect(more).toHaveLength(30);
  expect(more.every((r) => r.id.startsWith('whatsapp:photo-'))).toBe(true);
  expect(new Set([...rows, ...more].map((r) => r.id)).size).toBe(55);
  expect(second.data.nextCursor).toBeNull();
  expect(second.data.scope).toEqual(first.data.scope);
  expect(await listRecordsTool(deps, { cursor, mediaKind: 'video' })).toEqual({
    ok: false,
    error: expect.stringContaining('filters differ'),
  });
  expect(await listRecordsTool(deps, { cursor: '100|whatsapp:photo-0' })).toEqual({
    ok: false,
    error: expect.stringContaining('older version'),
  });
});

it('continues a cursor when the call repeats absent filters as null or placeholders (broaden-ask-tools)', async () => {
  for (let i = 0; i < 5; i++)
    seedRecord(db, 'gmail', `m-${i}`, {
      edit: (p) => {
        p.timestamp = Date.parse('2026-09-21T12:00:00Z') + i * 1000;
      },
    });
  await indexAll(db);
  const deps = toolDeps(db);
  const first = await listRecordsTool(deps, { sources: ['gmail'], limit: 2 });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const cursor = first.data.nextCursor as string;
  // What the server hands the tool once null members are dropped, plus placeholders.
  const second = await listRecordsTool(deps, { cursor, contactId: 'none', role: 'any', limit: 2 });
  expect(second.ok).toBe(true);
  if (!second.ok) return;
  expect(second.data.records as { id: string }[]).toHaveLength(2);
  expect(second.data.scope).toEqual(first.data.scope);
  expect(second.data.ignored).toEqual(['contactId', 'role']);
});

it('lists one thread by threadId, carries the thread on each record, and refuses an unknown or pre-change cursor (broaden-ask-tools)', async () => {
  for (let i = 0; i < 3; i++)
    seedRecord(db, 'gmail', `in-${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'the-thread';
          p.timestamp = Date.parse('2026-09-21T12:00:00Z') + i;
        }
      },
    });
  seedRecord(db, 'gmail', 'out', {
    edit: (p) => {
      if (p.source === 'gmail') p.threadId = 'other';
    },
  });
  await indexAll(db);
  const deps = toolDeps(db);
  const threadId = db
    .prepare("SELECT thread_key FROM rag_documents WHERE record_id='gmail:in-0'")
    .pluck()
    .get() as string;
  const first = await listRecordsTool(deps, { threadId, limit: 2 });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const rows = first.data.records as { id: string; threadId?: string }[];
  expect(rows.map((r) => r.id)).toEqual(['gmail:in-2', 'gmail:in-1']);
  expect(rows.every((r) => r.threadId === threadId)).toBe(true);
  expect(first.data.scope).toEqual({ threadKey: threadId });
  const second = await listRecordsTool(deps, { cursor: first.data.nextCursor as string, threadId });
  expect(second.ok && (second.data.records as { id: string }[]).map((r) => r.id)).toEqual(['gmail:in-0']);
  expect(
    await listRecordsTool(deps, { cursor: first.data.nextCursor as string, threadId: 't:0000000000000000' }),
  ).toEqual({ ok: false, error: expect.stringContaining('filters differ') });
  expect(await listRecordsTool(deps, { threadId: 't:0000000000000000' })).toEqual({
    ok: false,
    error: expect.stringMatching(/^threadId: no such thread.*list_threads/),
  });
  expect(await listRecordsTool(deps, { threadId: 'none', sources: ['gmail'] })).toMatchObject({
    ok: true,
    data: { ignored: ['threadId'] },
  });
  // A version 1 cursor (before threads) is refused with the restart instruction.
  const { createHash } = await import('node:crypto');
  const body = Buffer.from(JSON.stringify({ v: 1, t: 1, i: 'gmail:in-0', s: {} })).toString('base64url');
  const v1 = `br1.${body}.${createHash('sha256').update(body).digest('base64url').slice(0, 22)}`;
  expect(await listRecordsTool(deps, { cursor: v1 })).toEqual({
    ok: false,
    error: expect.stringContaining('start again without one'),
  });
});

it('reads a thread whole page by page, keeping whole across the cursor (broaden-ask-tools)', async () => {
  const long = 'The whole agenda, line by line. '.repeat(500);
  for (let i = 0; i < 3; i++)
    seedRecord(db, 'gmail', `w-${i}`, {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'agenda';
          p.body = `${i}: ${long}`;
          p.timestamp = Date.parse('2026-09-21T12:00:00Z') + i;
        }
      },
    });
  await indexAll(db);
  const deps = toolDeps(db);
  const threadId = db
    .prepare("SELECT thread_key FROM rag_documents WHERE record_id='gmail:w-0'")
    .pluck()
    .get() as string;
  const first = await listRecordsTool(deps, { threadId, whole: true, limit: 2 });
  expect(first.ok).toBe(true);
  if (!first.ok) return;
  const rows = first.data.records as { id: string; text: string }[];
  expect(rows.map((r) => r.id)).toEqual(['gmail:w-2', 'gmail:w-1']);
  expect(rows[0]!.text).toContain(long.trim());
  expect(first.sent.map((s) => s.sentAs)).toEqual(['whole', 'whole']);
  const second = await listRecordsTool(deps, { cursor: first.data.nextCursor as string });
  expect(second.ok && (second.data.records as { id: string; text: string }[])).toEqual([
    expect.objectContaining({ id: 'gmail:w-0', text: expect.stringContaining(long.trim()) }),
  ]);
  expect(await listRecordsTool(deps, { cursor: first.data.nextCursor as string, whole: false })).toEqual({
    ok: false,
    error: expect.stringContaining('whole differs'),
  });
  const snippets = await listRecordsTool(deps, { threadId, limit: 1 });
  expect(snippets.ok && snippets.sent.map((s) => s.sentAs)).toEqual(['snippet']);
});

it('filters Outlook Mail by mediaKind on its file attachments, a cloud link matching neither image nor document', async () => {
  const outlook = (key: string, kind: 'file' | 'reference', filename: string, mimeType: string) =>
    seedRecord(db, 'outlook-mail', key, {
      edit: (p) => {
        if (p.source === 'outlook-mail')
          p.attachments = [
            {
              attachmentId: key,
              kind,
              filename,
              mimeType,
              size: kind === 'file' ? 10 : null,
              isInline: false,
              contentId: null,
              link: kind === 'reference' ? 'https://contoso.sharepoint.com/plan' : null,
            },
          ];
      },
    });
  outlook('photo', 'file', 'photo.jpg', 'image/jpeg');
  outlook('pdf', 'file', 'report.pdf', 'application/pdf');
  outlook('link', 'reference', 'Plan.docx', 'application/octet-stream');
  await indexAll(db);
  const ids = async (mediaKind: 'image' | 'document') => {
    const out = await listRecordsTool(toolDeps(db), { sources: ['outlook-mail'], mediaKind });
    expect(out.ok).toBe(true);
    return out.ok ? (out.data.records as { id: string; attachments: { kinds: string[] } }[]) : [];
  };
  expect(await ids('image')).toEqual([
    expect.objectContaining({ id: 'outlook-mail:photo', attachments: { coverage: 'complete', kinds: ['image'] } }),
  ]);
  expect(await ids('document')).toEqual([
    expect.objectContaining({ id: 'outlook-mail:pdf', attachments: { coverage: 'complete', kinds: ['document'] } }),
  ]);
});
