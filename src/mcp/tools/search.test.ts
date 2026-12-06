import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_SOURCE_STATUS } from '../../shared/web/sourceLifecycle';
import { open, type Db } from '../../db/index';
import { ensureSourceAccount } from '../../db/source/sourceAccounts';
import type { RagHit, RagResult } from '../../shared/web/ragSearch';
import { passesFilters, search, SEARCH_NEEDS_WORDS } from './search';
import { resolveBounds } from './dates';
import { allDayKey } from '../../shared/web/allDayDate';
import { fakeRetrieval, toolDeps } from './testing';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { runRagSearch } from '../../db/rag/search';
import { mergeContacts } from '../../db/contacts/contactDecisions';

let db: Db;
let gmail: string, notes: string;
beforeEach(() => {
  db = open(':memory:');
  gmail = ensureSourceAccount(db, 'gmail', 'me@example.test').id;
  notes = ensureSourceAccount(db, 'apple-notes', 'notes').id;
});
afterEach(() => db.close());

const hit = (id: string, over: Partial<RagHit> = {}): RagHit => ({
  recordId: id,
  accountId: gmail,
  source: 'gmail',
  kind: 'content',
  revision: 3,
  title: `Title ${id}`,
  timestamp: Date.parse('2026-09-20T12:00:00Z'),
  allDay: false,
  context: 'personal',
  bodyStatus: 'ok',
  snippet: `snippet of ${id}`,
  score: 1,
  matchedBy: 'lexical',
  version: null,
  sourceStatus: CURRENT_SOURCE_STATUS,
  ...over,
});
const result = (hits: RagHit[], over: Partial<RagResult> = {}): RagResult => ({
  hits,
  modeRequested: 'hybrid',
  modeUsed: 'hybrid',
  indexing: false,
  ...over,
});

describe('search tool', () => {
  describe('needs a word (benchmark-fast-ask-models)', () => {
    it.each(['*', '***', ' ? ! ', '"*"'])(
      'refuses %j without calling the engine or resolving a Contact',
      async (query) => {
        let called = false;
        const out = await search(
          toolDeps(
            db,
            fakeRetrieval(() => {
              called = true;
              return result([hit('x')]);
            }),
          ),
          { query, contactId: 'not-a-contact' },
        );
        expect(out).toEqual({ ok: false, error: SEARCH_NEEDS_WORDS });
        expect(called).toBe(false);
      },
    );

    it.each(['empréstimo Lindomar', '会議', '2025'])('accepts %j and searches', async (query) => {
      let asked = '';
      const out = await search(
        toolDeps(
          db,
          fakeRetrieval((req) => {
            asked = req.query;
            return result([]);
          }),
        ),
        { query },
      );
      expect(out.ok).toBe(true);
      expect(asked).toBe(query);
    });
  });

  it.each([{}, { sources: ['gmail'] as const }])(
    'rechecks worker hits after an account starts deleting (%j)',
    async (scope) => {
      const record = seedRecord(db, 'gmail', 'race', {
        edit: (p) => {
          if (p.source === 'gmail') p.body = 'lisbon';
        },
      });
      await indexAll(db);
      const delayed = runRagSearch(db, 'lisbon', 8, 'lexical', null);
      expect(delayed.hits.map((h) => h.recordId)).toContain(record.id);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
      const out = await search(
        toolDeps(
          db,
          fakeRetrieval(() => delayed),
        ),
        { query: 'lisbon', ...scope, sources: scope.sources ? [...scope.sources] : undefined },
      );
      expect(out.ok && out.data.records).toEqual([]);
      expect(out.ok && out.sent).toEqual([]);
    },
  );

  it.each([{}, { mediaKind: 'image' as const }])(
    'does not combine an old snippet with a newer revision attachment summary (%j)',
    async (scope) => {
      const photo = (revision: number) =>
        seedRecord(db, 'whatsapp', 'race', {
          revision,
          edit: (p) => {
            if (p.source === 'whatsapp') {
              p.body = 'trip';
              p.attachments = [
                {
                  key: 'image',
                  mediaType: 'image',
                  mimeType: 'image/jpeg',
                  filename: 'photo.jpg',
                  size: revision,
                  caption: null,
                  downloadable: true,
                  unavailableAt: null,
                },
              ];
            }
          },
        });
      photo(1);
      await indexAll(db);
      const delayed = runRagSearch(db, 'trip', 8, 'lexical', null);
      expect(delayed.hits).toHaveLength(1);
      photo(2);
      await indexAll(db);
      const out = await search(
        toolDeps(
          db,
          fakeRetrieval(() => delayed),
        ),
        { query: 'trip', ...scope },
      );
      expect(out.ok && out.data.records).toEqual([]);
      expect(out.ok && out.sent).toEqual([]);
    },
  );

  it('rejects out-of-scope scripted worker hits before they can reach a saved snippet', async () => {
    for (const [key, kind] of [
      ['photo', 'image'],
      ['sticker', 'sticker'],
    ] as const)
      seedRecord(db, 'whatsapp', key, {
        edit: (p) => {
          if (p.source !== 'whatsapp') return;
          p.body = 'trip';
          p.attachments = [
            {
              key: 'a',
              mediaType: kind,
              mimeType: 'image/webp',
              filename: null,
              size: 4,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
        },
      });
    await indexAll(db);
    const unscoped = runRagSearch(db, 'trip', 8, 'lexical', null);
    expect(unscoped.hits).toHaveLength(2);
    const out = await search(
      toolDeps(
        db,
        fakeRetrieval(() => unscoped),
      ),
      { query: 'trip', mediaKind: 'image' },
    );
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toEqual(['whatsapp:photo']);
    expect(out.ok && out.sent.map((s) => s.entry.contentId)).toEqual(['whatsapp:photo']);
  });
  it('returns a factual image summary for a media-filtered hit', async () => {
    seedRecord(db, 'whatsapp', 'photo', {
      edit: (p) => {
        if (p.source === 'whatsapp') {
          p.body = 'trip';
          p.attachments = [
            {
              key: 'media',
              mediaType: 'image',
              mimeType: 'image/jpeg',
              filename: null,
              size: 4,
              caption: null,
              downloadable: true,
              unavailableAt: null,
            },
          ];
        }
      },
    });
    await indexAll(db);
    const retrieval = fakeRetrieval((request) =>
      runRagSearch(db, request.query, request.k ?? 8, 'lexical', null, 'model-disabled', false, request.scope),
    );
    const out = await search(toolDeps(db, retrieval), { query: 'trip', mediaKind: 'image' });
    expect(out.ok && out.data.records).toEqual([
      expect.objectContaining({ id: 'whatsapp:photo', attachments: { coverage: 'complete', kinds: ['image'] } }),
    ]);
    expect(retrieval.requests[0]?.scope?.mediaKind).toBe('image');
  });
  it('runs a plain hybrid query for k records and freezes each as a snippet', async () => {
    for (const key of ['a', 'b']) seedRecord(db, 'gmail', key, { accountKey: 'me@example.test', revision: 3 });
    await indexAll(db);
    const retrieval = fakeRetrieval(() =>
      result([
        hit('gmail:a', { matchedBy: 'semantic+lexical' }),
        hit('gmail:b', { context: 'work', matchedBy: 'semantic' }),
      ]),
    );
    const out = await search(toolDeps(db, retrieval), { query: 'Lisbon offsite' });
    expect(retrieval.requests).toEqual([{ query: 'Lisbon offsite', k: 8, mode: 'hybrid' }]);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.data.records).toEqual([
      {
        id: 'gmail:a',
        cite: '{{cite:content:gmail:a}}',
        source: 'gmail',
        account: 'me@example.test',
        title: 'Title gmail:a',
        date: '2026-09-20T08:00:00-04:00',
        context: 'personal',
        bodyStatus: 'ok',
        snippet: 'snippet of gmail:a',
        matchedBy: 'keyword and meaning',
        attachments: { coverage: 'complete', kinds: [] },
      },
      expect.objectContaining({ id: 'gmail:b', context: 'work', matchedBy: 'meaning' }),
    ]);
    expect(out.data).not.toHaveProperty('narrowed');
    expect(out.sent.map((s) => [s.sentAs, s.entry.bodyMd, s.entry.reference, s.entry.sentRevision])).toEqual([
      ['snippet', 'snippet of gmail:a', { kind: 'source', source: 'gmail', accountId: gmail, recordId: 'gmail:a' }, 3],
      ['snippet', 'snippet of gmail:b', { kind: 'source', source: 'gmail', accountId: gmail, recordId: 'gmail:b' }, 3],
    ]);
  });

  it('passes a canonical scope to the engine before its candidate limit', async () => {
    const monday = Date.parse('2026-09-21T04:00:00Z');
    seedRecord(db, 'gmail', 'new', {
      revision: 3,
      edit: (p) => {
        if (p.source === 'gmail') p.timestamp = monday + 10;
      },
    });
    await indexAll(db);
    const retrieval = fakeRetrieval(() =>
      result([
        hit('old', { timestamp: monday - 1 }),
        hit('note', { source: 'apple-notes', accountId: notes, timestamp: monday + 5 }),
        hit('gmail:new', { timestamp: monday + 10 }),
        hit('undated', { timestamp: null }),
      ]),
    );
    const out = await search(toolDeps(db, retrieval), {
      query: 'q',
      k: 2,
      sources: ['gmail', 'apple-mail'],
      from: '2026-09-21',
    });
    expect(retrieval.requests[0]).toEqual({
      query: 'q',
      k: 2,
      mode: 'hybrid',
      scope: {
        sources: ['apple-mail', 'gmail'],
        from: monday,
        allDayFrom: expect.any(Number),
      },
    });
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toEqual(['gmail:new']);
    expect(out.ok && out.data).not.toHaveProperty('narrowed');
  });

  it('runs the 2026-10-03 placeholder call without a Contact scope and says what it ignored', async () => {
    const retrieval = fakeRetrieval(() => result([hit('gmail:a')]));
    const out = await search(toolDeps(db, retrieval), {
      query: 'tour lifecycle',
      contactId: 'none',
      role: 'any',
      from: '2026-09-10',
    });
    expect(out.ok).toBe(true);
    expect(retrieval.requests[0]?.scope).not.toHaveProperty('contactId');
    expect(retrieval.requests[0]?.scope).not.toHaveProperty('role');
    expect(out.ok && out.data['ignored']).toEqual(['contactId', 'role']);
    expect(out.ok && out.data['scope']).not.toHaveProperty('contactId');
  });

  it("scopes to a thread, names each record's thread, and refuses an unknown thread (broaden-ask-tools)", async () => {
    const record = seedRecord(db, 'gmail', 'in', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.threadId = 'the-thread';
          p.body = 'dinner';
        }
      },
    });
    await indexAll(db);
    const threadId = db
      .prepare("SELECT thread_key FROM rag_documents WHERE record_id='gmail:in'")
      .pluck()
      .get() as string;
    const retrieval = fakeRetrieval(() =>
      result([hit('gmail:in', { revision: record.revision, accountId: record.account_id })]),
    );
    const out = await search(toolDeps(db, retrieval), { query: 'dinner', threadId });
    expect(retrieval.requests[0]?.scope).toEqual({ threadKey: threadId });
    expect(out.ok && (out.data.records as { id: string; threadId?: string }[])).toEqual([
      expect.objectContaining({ id: 'gmail:in', threadId }),
    ]);
    expect(await search(toolDeps(db, retrieval), { query: 'dinner', threadId: 't:ffffffffffffffff' })).toEqual({
      ok: false,
      error: expect.stringMatching(/^threadId: no such thread/),
    });
  });

  it("with people: false returns the engine's records only: no people, no person leg, cards as records (broaden-ask-tools)", async () => {
    await stepContactProjection(db, 'US');
    seedRecord(db, 'apple-contacts', 'chase', {
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = 'Chase Bank';
          p.title = 'Chase Bank';
          p.identifiers = [
            { kind: 'email', label: 'work', value: 'alerts@chase.test', normalizedValue: 'alerts@chase.test' },
          ];
        }
      },
    });
    const fromChase = seedRecord(db, 'gmail', 'from-chase', {
      edit: (p) => {
        if (p.source === 'gmail') {
          p.participants = [{ role: 'sender', kind: 'email', value: 'alerts@chase.test' }];
          p.body = 'your statement';
        }
      },
    });
    await indexAll(db);
    for (
      let i = 0;
      i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
    const card = db.prepare("SELECT account_id,revision FROM source_records WHERE id='apple-contacts:chase'").get() as {
      account_id: string;
      revision: number;
    };
    const retrieval = fakeRetrieval(() =>
      result([
        hit('apple-contacts:chase', {
          source: 'apple-contacts',
          kind: 'card',
          accountId: card.account_id,
          revision: card.revision,
        }),
      ]),
    );
    const withPeople = await search(toolDeps(db, retrieval), { query: 'chase' });
    expect(withPeople.ok && withPeople.data['people']).toEqual([expect.objectContaining({ name: 'Chase Bank' })]);
    expect(withPeople.ok && (withPeople.data.records as { id: string }[]).map((r) => r.id)).toContain(fromChase.id);
    const topic = await search(toolDeps(db, retrieval), { query: 'chase', people: false });
    expect(topic.ok && topic.data).not.toHaveProperty('people');
    expect(
      topic.ok && (topic.data.records as { id: string; matchedBy: string }[]).map((r) => [r.id, r.matchedBy]),
    ).toEqual([['apple-contacts:chase', 'keyword']]);
  });

  it('refuses missing or unknown Contacts and normalizes equivalent date forms', async () => {
    const retrieval = fakeRetrieval(() => result([]));
    const deps = toolDeps(db, retrieval);
    expect(await search(deps, { query: 'invoice', role: 'sender' })).toEqual({
      ok: false,
      error: 'role: needs a contactId, group or relationship; omit role to include every party',
    });
    expect(await search(deps, { query: 'invoice', contactId: 'unknown' })).toEqual({
      ok: false,
      error: expect.stringContaining('contactId'),
    });
    const first = await search(deps, { query: 'invoice', from: '2026-09-21' });
    const second = await search(deps, { query: 'invoice', from: '2026-09-21T04:00:00Z' });
    expect(first.ok && second.ok).toBe(true);
    expect(retrieval.requests[0]?.scope).toEqual(retrieval.requests[1]?.scope);
  });

  it('passes through the keyword-only warning and the indexing flag', async () => {
    const out = await search(
      toolDeps(
        db,
        fakeRetrieval(() => result([], { modeUsed: 'lexical', warning: 'model-disabled', indexing: true })),
      ),
      { query: 'q' },
    );
    expect(out.ok && out.data).toMatchObject({
      records: [],
      note: expect.stringContaining('keyword matches only'),
      indexing: true,
      incomplete: expect.any(String),
    });
  });

  it('reports search unavailable without the worker or when the worker fails', async () => {
    expect(await search(toolDeps(db), { query: 'q' })).toEqual({
      ok: false,
      error: expect.stringContaining('unavailable'),
    });
    const broken = fakeRetrieval(() => {
      throw Error('worker exited');
    });
    expect(await search(toolDeps(db, broken), { query: 'q' })).toEqual({
      ok: false,
      error: expect.stringContaining('unavailable'),
    });
  });

  it('refuses a bad date before searching', async () => {
    const retrieval = fakeRetrieval(() => result([]));
    expect(await search(toolDeps(db, retrieval), { query: 'q', from: 'last week' })).toEqual({
      ok: false,
      error: expect.stringContaining('from:'),
    });
    expect(retrieval.requests).toEqual([]);
  });

  it('filters by source and half-open dates', () => {
    const b = { from: 5, to: 6, allDayFrom: 0, allDayTo: 1 };
    expect(passesFilters({ source: 'gmail', timestamp: 5, allDay: false }, { sources: ['imessage'] })).toBe(false);
    expect(passesFilters({ source: 'gmail', timestamp: 5, allDay: false }, b)).toBe(true);
    expect(passesFilters({ source: 'gmail', timestamp: 6, allDay: false }, b)).toBe(false);
    expect(passesFilters({ source: 'gmail', timestamp: null, allDay: false }, {})).toBe(true);
    expect(passesFilters({ source: 'gmail', timestamp: null, allDay: false }, { from: 1, allDayFrom: 0 })).toBe(false);
    // A bound without its all-day twin is a caller error, never a silent miss.
    expect(() => passesFilters({ source: 'gmail', timestamp: 5, allDay: false }, { from: 5 })).toThrow(
      'record-bounds-unpaired',
    );
  });

  it("matches an all-day record by its start date in the Mac's zone (America/New_York)", () => {
    const zone = 'America/New_York';
    const bounds = (from: string, to: string) => {
      const b = resolveBounds({ from, to }, zone);
      if ('error' in b) throw Error(b.error);
      return b;
    };
    const oct3 = { source: 'apple-calendar' as const, timestamp: allDayKey('2026-10-03'), allDay: true };
    expect(passesFilters(oct3, bounds('2026-10-03', '2026-10-04'))).toBe(true);
    expect(passesFilters(oct3, bounds('2026-10-02', '2026-10-03'))).toBe(false);
    // Start date only: a multi-day event starting on the 3rd is not in the 4th.
    expect(passesFilters(oct3, bounds('2026-10-04', '2026-10-05'))).toBe(false);
    // A timed record at the same UTC instant (8 pm on the 2nd in New York) stays on the 2nd.
    const evening = { source: 'gmail' as const, timestamp: allDayKey('2026-10-03'), allDay: false };
    expect(passesFilters(evening, bounds('2026-10-02', '2026-10-03'))).toBe(true);
    expect(passesFilters(evening, bounds('2026-10-03', '2026-10-04'))).toBe(false);
  });
});

describe('search tool: all-day records (fix-all-day-calendar-dates)', () => {
  let db: Db;
  beforeEach(() => {
    db = open(':memory:');
  });
  afterEach(() => db.close());
  it('returns an all-day event on its own date, and not on the day before, in America/New_York', async () => {
    seedRecord(db, 'apple-calendar', 'holiday', {
      edit: (p) => {
        if (p.source !== 'apple-calendar') return;
        Object.assign(p, {
          title: 'Founders day',
          allDay: true,
          floating: false,
          timestamp: allDayKey('2026-10-03'),
          start: { instant: null, date: '2026-10-03', timeZone: null },
          end: { instant: null, date: '2026-10-06', timeZone: null },
        });
      },
    });
    await indexAll(db);
    const deps = toolDeps(
      db,
      fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null)),
    );
    const ids = async (from: string, to: string) => {
      const out = await search(deps, { query: 'founders', from, to });
      if (!out.ok) throw Error(out.error);
      return (out.data as { records: Array<{ id: string }> }).records.map((r) => r.id);
    };
    expect(await ids('2026-10-03', '2026-10-04')).toEqual(['apple-calendar:holiday']);
    // The snippet a saved answer freezes keeps the flag, so its copy shows the date alone.
    const out = await search(deps, { query: 'founders', from: '2026-10-03', to: '2026-10-04' });
    expect(out.ok && out.sent.map((s) => [s.sentAs, s.entry.allDay, s.entry.timestamp])).toEqual([
      ['snippet', true, allDayKey('2026-10-03')],
    ]);
    expect(out.ok && (out.data.records as Array<{ date: string; allDay?: true }>)[0]).toMatchObject({
      date: '2026-10-03',
      allDay: true,
    });
    expect(await ids('2026-10-02', '2026-10-03')).toEqual([]);
    expect(await ids('2026-10-04', '2026-10-05')).toEqual([]);
  });

  // Value: protects=Ask's search applies Search's quoted-phrase rule and says so (REV-29, user decision 2026-10-23); fails_when=the tool drops the phrase or hides that it was required; why_new=REV-29; seam=none
  it('search returns required phrases', async () => {
    const note = (key: string, body: string) =>
      seedRecord(db, 'apple-notes', key, {
        edit: (p) => {
          p.title = key;
          p.body = body;
        },
      });
    note('exact', 'the budget review is on Friday');
    note('apart', 'a budget for the review');
    await indexAll(db);
    const deps = toolDeps(
      db,
      fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null)),
    );
    const quoted = await search(deps, { query: '"budget review"', people: false });
    if (!quoted.ok) throw Error(quoted.error);
    expect((quoted.data as { records: Array<{ id: string }> }).records.map((r) => r.id)).toEqual(['apple-notes:exact']);
    expect(quoted.data.phrases).toEqual(['budget review']);
    const broad = await search(deps, { query: 'budget review', people: false });
    if (!broad.ok) throw Error(broad.error);
    expect((broad.data as { records: unknown[] }).records).toHaveLength(2);
    expect(broad.data.phrases).toBeUndefined();
  });
});

describe('search tool: people (match-identifiers-in-search)', () => {
  async function ana(): Promise<{ contactId: string; retrieval: ReturnType<typeof fakeRetrieval> }> {
    await stepContactProjection(db, 'US');
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Ana Costa';
        p.title = 'Ana Costa';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'ana@work.com', normalizedValue: 'ana@work.com' },
          { kind: 'phone', label: 'mobile', value: '(415) 555-1234', normalizedValue: '+14155551234' },
        ];
      },
    });
    seedRecord(db, 'imessage', 'text', {
      edit: (p) => {
        p.body = 'see you at 6';
        p.title = '';
        if (p.source !== 'imessage') return;
        const handle = { handle: '+14155551234', kind: 'phone' as const, value: '+14155551234' };
        p.chat = { ...p.chat, identifier: '+14155551234', members: [handle] };
        p.participants = [
          { role: 'sender', self: false, handle },
          { role: 'to', self: true, handle: null },
        ];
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
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana@work.com'")
      .pluck()
      .get() as string;
    return {
      contactId,
      retrieval: fakeRetrieval((request) => runRagSearch(db, request.query, request.k ?? 8, 'lexical', null)),
    };
  }

  it('lists a person once by address and includes their records that never name them', async () => {
    const { contactId, retrieval } = await ana();
    const out = await search(toolDeps(db, retrieval), { query: 'ana@work.com' });
    expect(out.ok && out.data.people).toMatchObject([
      { contactId, name: 'Ana Costa', kind: 'person', matched: { kind: 'email', value: 'ana@work.com' } },
    ]);
    const records = out.ok ? (out.data.records as { id: string; matchedBy: string; people?: unknown }[]) : [];
    expect(records).toEqual([
      expect.objectContaining({
        id: 'imessage:text',
        matchedBy: 'through a person',
        people: [{ contactId, name: 'Ana Costa' }],
      }),
    ]);
    expect(out.ok && out.sent.map((s) => [s.sentAs, s.entry.contentId])).toEqual([['snippet', 'imessage:text']]);
  });

  it('applies an explicit Contact and role before retrieval and person fusion', async () => {
    const { contactId } = await ana();
    const retrieval = fakeRetrieval((request) =>
      runRagSearch(db, request.query, request.k ?? 8, 'lexical', null, 'model-disabled', false, request.scope),
    );
    const sender = await search(toolDeps(db, retrieval), {
      query: 'see',
      contactId,
      role: 'sender',
      sources: ['imessage'],
    });
    expect(sender.ok && (sender.data.records as { id: string }[]).map((r) => r.id)).toEqual(['imessage:text']);
    expect(retrieval.requests[0]?.scope).toMatchObject({ contactId, role: 'sender', sources: ['imessage'] });
    const recipient = await search(toolDeps(db, retrieval), {
      query: 'see',
      contactId,
      role: 'recipient',
      sources: ['imessage'],
    });
    expect(recipient.ok && recipient.data.records).toEqual([]);
    expect(recipient.ok && recipient.data).toMatchObject({
      coverage: 'currently-indexed',
      emptyNote: expect.stringContaining('No currently indexed match'),
    });
  });

  it('resolves a merged-away explicit Contact before searching', async () => {
    const { contactId } = await ana();
    seedRecord(db, 'gmail', 'from-other', {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: 'other@example.test' }];
      },
    });
    await indexAll(db);
    for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
    const other = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='other@example.test'")
      .pluck()
      .get() as string;
    const survivor = mergeContacts(db, contactId, other, Date.parse('2026-09-22T00:00:00Z'));
    const gone = survivor === contactId ? other : contactId;
    const retrieval = fakeRetrieval((request) =>
      runRagSearch(db, request.query, request.k ?? 8, 'lexical', null, 'model-disabled', false, request.scope),
    );
    const out = await search(toolDeps(db, retrieval), { query: 'Hello', contactId: gone, role: 'sender' });
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toContain('gmail:from-other');
    expect(retrieval.requests[0]?.scope?.contactId).toBe(survivor);
  });

  it('applies sources before the fused page is cut, so person records never displace matches', async () => {
    await ana();
    for (let i = 0; i < 50; i++) seedRecord(db, 'gmail', `m${i}`, { revision: 3 });
    for (let i = 0; i < 60; i++)
      seedRecord(db, 'imessage', `t${i}`, {
        edit: (p) => {
          p.body = `note ${i}`;
          p.title = '';
          if (p.source !== 'imessage') return;
          const handle = { handle: '+14155551234', kind: 'phone' as const, value: '+14155551234' };
          p.chat = { ...p.chat, identifier: '+14155551234', members: [handle] };
          p.participants = [
            { role: 'sender', self: false, handle },
            { role: 'to', self: true, handle: null },
          ];
        },
      });
    await indexAll(db);
    for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
    const engine = fakeRetrieval(() => result(Array.from({ length: 50 }, (_, i) => hit(`gmail:m${i}`))));
    const out = await search(toolDeps(db, engine), { query: 'ana costa', k: 50, sources: ['gmail'] });
    expect(out.ok && (out.data.records as unknown[]).length).toBe(50);
  });

  it("narrows a person's records before taking the newest, so older matches in the asked source are found", async () => {
    const { contactId } = await ana();
    const base = Date.parse('2026-09-01T00:00:00Z');
    for (let i = 0; i < 160; i++)
      seedRecord(db, 'gmail', `g${i}`, {
        edit: (p) => {
          p.body = `update ${i}`;
          p.title = `update ${i}`;
          if ('timestamp' in p) (p as { timestamp: number }).timestamp = base + i * 60_000;
          if (p.source === 'gmail')
            p.participants = [{ role: 'sender', kind: 'email', value: 'ana@work.com', name: 'Ana Costa' }];
        },
      });
    await indexAll(db);
    for (let i = 0; i < 30 && contactProjectionStatus(db).pending > 0; i++) await stepContactProjection(db, 'US');
    const out = await search(
      toolDeps(
        db,
        fakeRetrieval(() => result([])),
      ),
      { query: 'ana@work.com', sources: ['imessage'] },
    );
    expect(out.ok && (out.data.records as { id: string; people?: unknown }[])).toEqual([
      expect.objectContaining({ id: 'imessage:text', people: [{ contactId, name: 'Ana Costa' }] }),
    ]);
  });

  it('folds a card into its person unless card sources are asked for', async () => {
    const { contactId, retrieval } = await ana();
    const plain = await search(toolDeps(db, retrieval), { query: 'costa' });
    expect(plain.ok && plain.data.people).toEqual([expect.objectContaining({ contactId, name: 'Ana Costa' })]);
    expect(plain.ok && (plain.data.records as { source: string }[]).some((r) => r.source === 'apple-contacts')).toBe(
      false,
    );
    const cards = await search(toolDeps(db, retrieval), { query: 'costa', sources: ['apple-contacts'] });
    expect(cards.ok && (cards.data.records as { id: string }[]).map((r) => r.id)).toEqual(['apple-contacts:ana']);
  });
});
