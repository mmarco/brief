import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CURRENT_SOURCE_STATUS } from '../../shared/web/sourceLifecycle';
import { open, type Db } from '../../db/index';
import { indexAll, seedRecord } from '../../db/rag/testing';
import { stepContactProjection } from '../../db/contacts/contactProjection';
import { mergeContacts } from '../../db/contacts/contactDecisions';
import { listRecordsTool } from './listRecords';
import { findPeopleTool, getContactTool } from './people';
import { calendarRange } from './calendarRange';
import { listThreadsTool } from './threads';
import { countRecordsTool } from './counts';
import { countRecords } from '../../db/recordCounts';
import { fakeRetrieval, getRecord, toolDeps } from './testing';
import { search } from './search';
import type { RagHit } from '../../shared/web/ragSearch';
import { activateOutlookMail } from '../../db/outlook-mail/outlookMailAccounts';
import { upsertMicrosoftAccount } from '../../db/microsoft/microsoftAccounts';
import { microsoftAccountKey } from '../../source/accountKeys';
import type { SourcePayload } from '../../source/contract';
import { allDayKey } from '../../shared/web/allDayDate';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
const at = (ms: number) => (p: SourcePayload) => {
  const any = p as unknown as Record<string, unknown>;
  for (const k of ['timestamp', 'sentAt', 'receivedAt', 'createdAt', 'modifiedAt']) if (k in any) any[k] = ms;
};

async function anaWithMail(): Promise<string> {
  await stepContactProjection(db, 'US');
  const email = 'ana@example.test';
  seedRecord(db, 'apple-contacts', 'ana', {
    edit: (p) => {
      if (p.source !== 'apple-contacts') return;
      p.displayName = 'Ana Costa';
      p.title = 'Ana Costa';
      p.identifiers = [
        { kind: 'email', label: 'work', value: email, normalizedValue: email },
        { kind: 'phone', label: 'mobile', value: '(508) 555-1234', normalizedValue: '+15085551234' },
      ];
    },
  });
  seedRecord(db, 'gmail', 'from-ana', {
    edit: (p) => {
      at(Date.parse('2026-09-18T15:00:00Z'))(p);
      if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: email }];
    },
  });
  seedRecord(db, 'gmail', 'old', {
    edit: (p) => {
      at(Date.parse('2026-08-01T15:00:00Z'))(p);
      if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: email }];
    },
  });
  await indexAll(db);
  for (let i = 0; i < 20; i++) await stepContactProjection(db, 'US');
  return (db.prepare('SELECT contact_id FROM contact_source_cards').get() as { contact_id: string }).contact_id;
}

describe('list_records tool', () => {
  it("lists a Contact's email in a week, newest first, frozen as snippets", async () => {
    const ana = await anaWithMail();
    const out = await listRecordsTool(toolDeps(db), {
      sources: ['gmail', 'apple-mail'],
      contactId: ana,
      role: 'sender',
      from: '2026-09-14',
      to: '2026-09-21',
    });
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toEqual(['gmail:from-ana']);
    expect(out.ok && out.data).toMatchObject({ nextCursor: null });
    expect(out.ok && out.sent.map((s) => s.sentAs)).toEqual(['snippet']);
  });

  it('refuses an unknown Contact and follows a Contact merged away mid-conversation', async () => {
    const ana = await anaWithMail();
    expect(await listRecordsTool(toolDeps(db), { contactId: 'nobody' })).toEqual({
      ok: false,
      error: expect.stringContaining('contactId'),
    });
    seedRecord(db, 'gmail', 'from-home', {
      edit: (p) => {
        at(Date.parse('2026-09-19T15:00:00Z'))(p);
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: 'ana.home@example.test' }];
      },
    });
    await indexAll(db);
    for (let i = 0; i < 20; i++) await stepContactProjection(db, 'US');
    const home = (
      db.prepare("SELECT contact_id FROM contact_identities WHERE identity_value='ana.home@example.test'").get() as {
        contact_id: string;
      }
    ).contact_id;
    const survivor = mergeContacts(db, ana, home, Date.now());
    const gone = survivor === ana ? home : ana;
    const out = await listRecordsTool(toolDeps(db), { contactId: gone });
    expect(out.ok && (out.data.records as { id: string }[]).map((r) => r.id)).toEqual([
      'gmail:from-home',
      'gmail:from-ana',
      'gmail:old',
    ]);
  });

  it('pages with a cursor and refuses a cursor it did not issue, a role without a Contact and a bad date', async () => {
    for (let i = 1; i <= 3; i++) seedRecord(db, 'apple-notes', `n${i}`, { edit: at(i * 1000) });
    await indexAll(db);
    const first = await listRecordsTool(toolDeps(db), { limit: 2 });
    const cursor = first.ok ? (first.data.nextCursor as string) : '';
    const second = await listRecordsTool(toolDeps(db), { limit: 2, cursor });
    expect(second.ok && (second.data.records as { id: string }[]).map((r) => r.id)).toEqual(['apple-notes:n1']);
    expect(await listRecordsTool(toolDeps(db), { cursor: 'forged' })).toEqual({
      ok: false,
      error: expect.stringContaining('cursor'),
    });
    expect(await listRecordsTool(toolDeps(db), { role: 'sender' })).toEqual({
      ok: false,
      error: expect.stringContaining('contactId'),
    });
    expect(await listRecordsTool(toolDeps(db), { from: 'monday' })).toEqual({
      ok: false,
      error: expect.stringContaining('from:'),
    });
  });
});

describe('search tool: Outlook Mail (add-microsoft-outlook-mail)', () => {
  // Value: protects=brief-mcp-tools "Outlook Mail records in the tools" and "Deleted Items not returned"; fails_when=search returns another source or an unheld Outlook message, the account is labelled by its key, get_record loses the Folder line, or count_records counts the unheld message; why_new=new source kind; seam=fake retrieval worker (the engine's ranking is not under test)
  it('returns only held Outlook records with their address and folder, and counts nothing unheld', async () => {
    const tenantId = '11111111-1111-1111-1111-111111111111';
    const key = microsoftAccountKey(tenantId, 'me@contoso.com');
    upsertMicrosoftAccount(
      db,
      { key, address: 'me@contoso.com', tenantId, type: 'work', tenantDomain: 'contoso.com', homeAccountId: 'home' },
      [],
      1,
    );
    const outlook = activateOutlookMail(db, key, 'me@contoso.com', 0);
    const when = at(Date.parse('2026-09-20T12:00:00Z'));
    const held = seedRecord(db, 'outlook-mail', 'held', {
      accountId: outlook.id,
      folder: { id: 'f-archive', role: 'archive', name: 'Archive', held: true },
      edit: when,
    });
    const deleted = seedRecord(db, 'outlook-mail', 'deleted', {
      accountId: outlook.id,
      folder: { id: 'f-deleted', role: 'deleteditems', name: 'Deleted Items', held: false },
      edit: when,
    });
    const gmail = seedRecord(db, 'gmail', 'mail', { edit: when });
    await indexAll(db);
    const hit = (record: typeof held): RagHit => ({
      recordId: record.id,
      accountId: record.account_id,
      source: record.kind,
      kind: 'content',
      revision: record.revision,
      title: 'Budget review',
      timestamp: Date.parse('2026-09-20T12:00:00Z'),
      allDay: false,
      context: 'work',
      bodyStatus: 'ok',
      snippet: 'Budget review',
      score: 1,
      matchedBy: 'lexical',
      version: null,
      sourceStatus: CURRENT_SOURCE_STATUS,
    });
    const retrieval = fakeRetrieval(() => ({
      hits: [hit(gmail), hit(deleted), hit(held)],
      modeRequested: 'hybrid',
      modeUsed: 'hybrid',
      indexing: false,
    }));
    const deps = toolDeps(db, retrieval);
    const out = await search(deps, { query: 'budget review', sources: ['outlook-mail'], people: false });
    expect(retrieval.requests[0]?.scope).toMatchObject({ sources: ['outlook-mail'] });
    expect(out.ok && (out.data.records as { id: string; source: string; account: string }[])).toEqual([
      expect.objectContaining({ id: held.id, source: 'outlook-mail', account: 'me@contoso.com' }),
    ]);
    const read = await getRecord(deps, { id: held.id });
    expect(read.ok && read.data.metadata).toEqual(expect.arrayContaining(['Folder: Archive']));
    expect(await getRecord(deps, { id: deleted.id })).toMatchObject({ ok: false });
    expect(await countRecordsTool(deps, { groupBy: 'source', sources: ['outlook-mail'] })).toMatchObject({
      ok: true,
      data: { total: 1 },
    });
  });
});

describe('list_records tool: all-day records', () => {
  it("lists an all-day occurrence on its date, marked all-day, in the Mac's zone", async () => {
    seedRecord(db, 'google-calendar', 'holiday', {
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
    await indexAll(db);
    const on = async (from: string, to: string) => {
      const out = await listRecordsTool(toolDeps(db), { from, to });
      if (!out.ok) throw Error(out.error);
      return out.data.records as Array<{ id: string; date: string; allDay?: true }>;
    };
    expect(await on('2026-10-03', '2026-10-04')).toEqual([
      expect.objectContaining({ id: 'google-calendar:holiday', date: '2026-10-03', allDay: true }),
    ]);
    expect(await on('2026-10-02', '2026-10-03')).toEqual([]);
  });
});

describe('get_contact: an all-day last interaction', () => {
  it("reports its date alone, not a time in the Mac's zone", async () => {
    await stepContactProjection(db, 'US');
    // The fixture occurrence's organizer is a@example.test; the test clock is 2026-09-22 in New York.
    seedRecord(db, 'google-calendar', 'offsite', {
      edit: (p) => {
        if (p.source !== 'google-calendar') return;
        Object.assign(p, {
          allDay: true,
          timestamp: allDayKey('2026-09-19'),
          start: { instant: null, date: '2026-09-19', timeZone: null },
          end: { instant: null, date: '2026-09-20', timeZone: null },
        });
      },
    });
    await indexAll(db);
    for (let i = 0; i < 20; i++) await stepContactProjection(db, 'US');
    const contactId = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
      .pluck()
      .get() as string;
    const out = await getContactTool(toolDeps(db), { contactId });
    expect(out.ok && out.data.lastInteraction).toBe('2026-09-19');
  });
});

describe('people tools', () => {
  it('finds a Contact by name and phone, then reads its card, freezing the card whole', async () => {
    const ana = await anaWithMail();
    const byName = await findPeopleTool(toolDeps(db), { query: 'ana' });
    expect(byName.ok && byName.data.people).toMatchObject([
      {
        contactId: ana,
        name: 'Ana Costa',
        kind: 'person',
        sources: ['apple-contacts', 'gmail'],
        identifierCount: 2,
        contactStatus: 'known',
        nameKnown: true,
        officialNameSource: 'profile',
      },
    ]);
    const byPhone = await findPeopleTool(toolDeps(db), { query: '508-555-1234' });
    expect(byPhone.ok && byPhone.data.people).toEqual([
      expect.objectContaining({ contactId: ana, matched: { kind: 'phone', value: '+15085551234' } }),
    ]);
    // Partial name: "Cos" only begins her surname, and she is returned once.
    const partial = await findPeopleTool(toolDeps(db), { query: 'Ana Cos' });
    expect(partial.ok && partial.data.people).toEqual([expect.objectContaining({ contactId: ana, name: 'Ana Costa' })]);
    expect(partial.ok && (partial.data.people as object[])[0]).not.toHaveProperty('matched');

    const card = await getContactTool(toolDeps(db), { contactId: ana });
    expect(card.ok && card.data).toMatchObject({
      contactId: ana,
      name: 'Ana Costa',
      emails: ['ana@example.test'],
      lastInteraction: '2026-09-18T11:00:00-04:00',
    });
    expect(card.ok && (card.data.phones as string[]).length).toBe(1);
    expect(card.ok && card.sent.map((s) => [s.sentAs, s.entry.contentId])).toEqual([['whole', 'apple-contacts:ana']]);
  });

  it('keeps two cardless addresses separate despite the same observed sender name', async () => {
    await stepContactProjection(db, 'US');
    seedRecord(db, 'gmail', 'from-bob', {
      edit: (p) => {
        at(Date.parse('2026-09-18T15:00:00Z'))(p);
        if (p.source === 'gmail')
          p.participants = [{ role: 'sender', kind: 'email', value: 'bob@work.test', name: 'Bob Smith' }];
      },
    });
    seedRecord(db, 'gmail', 'to-bob', {
      edit: (p) => {
        at(Date.parse('2026-09-19T15:00:00Z'))(p);
        if (p.source === 'gmail')
          p.participants = [{ role: 'sender', kind: 'email', value: 'bob@home.test', name: 'Bob Smith' }];
      },
    });
    await indexAll(db);
    for (let i = 0; i < 20; i++) await stepContactProjection(db, 'US');

    const byName = await findPeopleTool(toolDeps(db), { query: 'Bob Smith' });
    const people = byName.ok
      ? (byName.data.people as { contactId: string; kind: string; identifierCount: number }[])
      : [];
    expect(people).toHaveLength(2);
    expect(people).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'bob@home.test',
          kind: 'person',
          identifierCount: 1,
          contactStatus: 'unknown',
          matchedUnapprovedName: 'Bob Smith',
        }),
        expect.objectContaining({
          name: 'bob@work.test',
          kind: 'person',
          identifierCount: 1,
          contactStatus: 'unknown',
          matchedUnapprovedName: 'Bob Smith',
        }),
      ]),
    );
    const byAddress = await findPeopleTool(toolDeps(db), { query: 'bob@home.test' });
    const homeId = people.find((person) => (person as { name?: string }).name === 'bob@home.test')!.contactId;
    expect(byAddress.ok && (byAddress.data.people as { contactId: string }[])[0]?.contactId).toBe(homeId);

    // A source label is a suggestion, not evidence that these addresses share a Contact.
    const contact = await getContactTool(toolDeps(db), { contactId: homeId });
    expect(contact.ok && contact.data).toMatchObject({
      name: 'bob@home.test',
      kind: 'person',
      cards: [],
      nameSuggestions: [expect.objectContaining({ name: 'Bob Smith', unapproved: true })],
    });
    expect(contact.ok && (contact.data.emails as string[])).toEqual(['bob@home.test']);
    expect(contact.ok && contact.data.lastInteraction).toBeTruthy();
  });

  it('says when Contacts are not connected, and refuses an unknown or legacy Contact', async () => {
    expect(await findPeopleTool(toolDeps(db), { query: 'Ana' })).toMatchObject({
      ok: true,
      data: { people: [], note: expect.stringContaining('No Contacts source is connected') },
    });
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy Person',1,1)",
    ).run();
    for (const contactId of ['legacy', 'nope'])
      expect(await getContactTool(toolDeps(db), { contactId })).toEqual({
        ok: false,
        error: expect.stringContaining('not found'),
      });
  });
});

describe('calendar_range tool', () => {
  it("lists a day's occurrences with organizer, attendees and marks, and refuses a range over 366 days", async () => {
    const zone = 'America/New_York';
    const g = seedRecord(db, 'google-calendar', 'standup', {
      edit: (p) => {
        if (p.source !== 'google-calendar') return;
        p.title = 'Standup';
        p.start = { instant: Date.parse('2026-09-24T13:00:00Z'), date: null, timeZone: zone };
        p.end = { instant: Date.parse('2026-09-24T13:15:00Z'), date: null, timeZone: zone };
        p.timestamp = p.start.instant!;
      },
    });
    const out = await calendarRange(toolDeps(db), { from: '2026-09-24', to: '2026-09-25' });
    expect(out.ok && out.data.events).toEqual([
      expect.objectContaining({
        id: g.id,
        title: 'Standup',
        start: '2026-09-24T09:00:00-04:00',
        end: '2026-09-24T09:15:00-04:00',
        allDay: false,
      }),
    ]);
    expect(out.ok && out.sent.map((s) => s.sentAs)).toEqual(['snippet']);
    // The snippet holds the event's fields, not its stored body, so the copy names no body format.
    expect(out.ok && out.sent[0]?.entry).not.toHaveProperty('bodyFormat');
    expect(await calendarRange(toolDeps(db), { from: '2026-01-01', to: '2028-01-01' })).toEqual({
      ok: false,
      error: expect.stringContaining('366'),
    });
    expect(await calendarRange(toolDeps(db), { from: '2026-01-01', to: '2027-01-02' })).toMatchObject({ ok: true });
  });
});

describe('list_threads and count_records (broaden-ask-tools)', () => {
  const chat = (key: string, ms: number, jid = '120363000000000009@g.us', name = 'Soccer Saturdays') =>
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.chatKey = jid;
        p.nativeKey = JSON.stringify([jid, key]);
        at(ms)(p);
        const bob = { jid: '14155550002@s.whatsapp.net', kind: 'phone' as const, value: '+14155550002', name: 'Bob' };
        p.chat = { kind: 'group', name, members: [p.chat.members[0]!, bob] };
        p.participants = [...p.participants, { role: 'to', self: false, party: bob }];
      },
    });

  it('finds a group chat, reads its threadId into list_records and count_records, and pages by cursor', async () => {
    for (let i = 0; i < 3; i++) chat(`s${i}`, Date.parse('2026-09-20T10:00:00Z') + i * 60_000);
    chat('other', Date.parse('2026-09-19T10:00:00Z'), '120363000000000010@g.us', 'Book club');
    await indexAll(db);
    const deps = toolDeps(db);
    const found = await listThreadsTool(deps, { query: 'soccer' });
    expect(found.ok).toBe(true);
    if (!found.ok) return;
    const [thread] = found.data.threads as {
      threadId: string;
      name: string;
      kind: string;
      members: number;
      records: number;
      newest: string;
    }[];
    expect(thread).toMatchObject({
      name: 'Soccer Saturdays',
      kind: 'group',
      members: 3,
      records: 3,
      newest: '2026-09-20T06:02:00-04:00',
    });
    const listed = await listRecordsTool(deps, { threadId: thread!.threadId });
    expect(listed.ok && (listed.data.records as unknown[])).toHaveLength(3);
    const counted = await countRecordsTool(deps, { groupBy: 'day', threadId: thread!.threadId });
    expect(counted).toMatchObject({
      ok: true,
      data: { total: 3, groups: [{ day: '2026-09-20', count: 3 }], groupsNotShown: 0 },
    });
    expect(await countRecordsTool(deps, { groupBy: 'thread' })).toMatchObject({
      ok: true,
      data: {
        total: 4,
        groups: [
          { threadId: thread!.threadId, name: 'Soccer Saturdays', kind: 'group', count: 3 },
          { name: 'Book club', count: 1 },
        ],
      },
    });
    const first = await listThreadsTool(deps, { limit: 1 });
    expect(first.ok && (first.data.threads as unknown[])).toHaveLength(1);
    const cursor = first.ok ? (first.data.nextCursor as string) : '';
    const second = await listThreadsTool(deps, { cursor });
    expect(second.ok && (second.data.threads as { name: string }[]).map((t) => t.name)).toEqual(['Book club']);
    expect(await listThreadsTool(deps, { cursor, query: 'book' })).toEqual({
      ok: false,
      error: expect.stringContaining('filters differ'),
    });
    expect(await listThreadsTool(deps, { cursor: 'nope' })).toEqual({
      ok: false,
      error: expect.stringContaining('start again without one'),
    });
  });

  // Value: protects=list_threads and count_records flag results as incomplete while indexing; fails_when=the indexing note is dropped from either result; why_new=only search and list_records pinned it; seam=none
  it('say their threads and counts may be incomplete while records are still being indexed', async () => {
    chat('s0', Date.parse('2026-09-20T10:00:00Z'));
    await indexAll(db);
    const deps = toolDeps(db);
    expect(await listThreadsTool(deps, {})).toMatchObject({ ok: true, data: { coverage: 'currently-indexed' } });
    expect(
      (await countRecordsTool(deps, { groupBy: 'source' })).ok &&
        ((await countRecordsTool(deps, { groupBy: 'source' })) as { data: Record<string, unknown> }).data,
    ).not.toHaveProperty('indexing');
    // A record queued for the index, as after migration 054's re-enumeration.
    db.prepare('UPDATE rag_account_state SET enumerated=0').run();
    expect(await listThreadsTool(deps, {})).toMatchObject({
      ok: true,
      data: { indexing: true, incomplete: expect.stringContaining('incomplete') },
    });
    expect(await countRecordsTool(deps, { groupBy: 'source' })).toMatchObject({
      ok: true,
      data: { indexing: true, incomplete: expect.stringContaining('lower') },
    });
  });

  // Value: protects=a count read while indexing is flagged even if indexing ends during the read; fails_when=indexing is checked only after the reader returns; why_new=the indexing test does not race the reader; seam=none
  it('flags a count as possibly incomplete when indexing ended while the reader counted', async () => {
    chat('s0', Date.parse('2026-09-20T10:00:00Z'));
    await indexAll(db);
    db.prepare('UPDATE rag_account_state SET enumerated=0').run();
    const deps = {
      ...toolDeps(db),
      scopeReader: () => ({
        countRecords: async (...args: Parameters<typeof countRecords> extends [unknown, ...infer A] ? A : never) => {
          const out = countRecords(db, ...args);
          db.prepare('UPDATE rag_account_state SET enumerated=1').run(); // the replay finishes meanwhile
          return out;
        },
        listThreads: async () => ({ threads: [], next: null }),
      }),
    };
    expect(await countRecordsTool(deps, { groupBy: 'source' })).toMatchObject({ ok: true, data: { indexing: true } });
  });

  // Value: protects=list_threads pages continue past a thread dated before 1970; fails_when=the cursor decoder rejects negative times again; why_new=paging tests use 2026 dates only; seam=none
  it('continues a thread listing past threads dated before 1970', async () => {
    for (const [key, when] of [
      ['old-a', Date.parse('1969-07-20T12:00:00Z')],
      ['old-b', Date.parse('1965-01-01T12:00:00Z')],
    ] as const)
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.threadId = key;
            at(when)(p);
          }
        },
      });
    await indexAll(db);
    const deps = toolDeps(db);
    const first = await listThreadsTool(deps, { limit: 1 });
    expect(first.ok && first.data.nextCursor).toBeTruthy();
    const second = await listThreadsTool(deps, { cursor: first.ok ? (first.data.nextCursor as string) : '' });
    expect(second).toMatchObject({ ok: true, data: { threads: [{ records: 1 }], nextCursor: null } });
  });

  it('counts by contact with a placeholder Contact ignored, and refuses an unknown one', async () => {
    const contactId = await anaWithMail();
    const deps = toolDeps(db);
    const out = await countRecordsTool(deps, {
      groupBy: 'contact',
      sources: ['gmail'],
      contactId: 'none',
      role: 'any',
    });
    expect(out).toMatchObject({
      ok: true,
      data: {
        total: 2,
        groups: [{ contactId, name: 'Ana Costa', kind: 'person', count: 2 }],
        ignored: ['contactId', 'role'],
      },
    });
    expect(await countRecordsTool(deps, { groupBy: 'month', contactId: 'c-unknown' })).toEqual({
      ok: false,
      error: expect.stringContaining('Omit contactId to count every record'),
    });
  });
});
