/**
 * Global Search composition (read-contacts-through-identities): one Contacts
 * result per matched Contact, cards folded into their Contact, and a person
 * leg fused into the engine's records. The engine here is the real lexical
 * leg over the test profile's index.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from './index';
import { indexAll, seedRecord } from './rag/testing';
import { countBySource, runRagSearch } from './rag/search';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';
import { mergeContacts, splitContactIdentity } from './contacts/contactDecisions';
import { setContactKind } from './contacts/contactEntityKind';
import { runContactClustering } from './contacts/contactClustering';
import { searchCurrentSources } from './search';
import type { SourcePayload } from '../source/contract';
import { allDayKey } from '../shared/web/allDayDate';
import type { RagRequest } from '../shared/web/ragSearch';
import type { SearchGroupId } from '../shared/web/searchGroups';

let db: Db;
beforeEach(async () => {
  db = open(':memory:');
  await stepContactProjection(db, 'US');
});
afterEach(() => db.close());

const engine = {
  query: async (r: { query: string; k?: number }) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null),
};
it('refuses a missing explicit Contact scope before querying the index', async () => {
  const query = vi.fn(engine.query);
  await expect(
    searchCurrentSources(db, 'budget', { query }, { contactId: 'missing' }, { region: 'US' }),
  ).rejects.toThrow('Contact is unavailable');
  expect(query).not.toHaveBeenCalled();
});

const search = (text: string, retrieval: Parameters<typeof searchCurrentSources>[2] = engine) =>
  searchCurrentSources(db, text, retrieval, undefined, { region: 'US' });
async function settle(): Promise<void> {
  await indexAll(db);
  for (
    let i = 0;
    i < 40 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}
const at = (ms: number) => (p: SourcePayload) => {
  const any = p as unknown as Record<string, unknown>;
  for (const key of ['timestamp', 'sentAt', 'receivedAt', 'createdAt', 'modifiedAt']) if (key in any) any[key] = ms;
};
const card = (key: string, name: string, ids: { kind: 'email' | 'phone'; value: string }[], organization = '') =>
  seedRecord(db, 'apple-contacts', key, {
    edit: (p) => {
      if (p.source !== 'apple-contacts') return;
      p.displayName = name;
      p.title = name;
      p.fields.organization = organization;
      p.identifiers = ids.map((x) => ({ kind: x.kind, label: 'work', value: x.value, normalizedValue: x.value }));
    },
  });
const mail = (key: string, from: string, name: string | null, body: string, ms: number) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      at(ms)(p);
      p.body = body;
      p.title = key;
      if (p.source === 'gmail')
        p.participants = [{ role: 'sender', kind: 'email', value: from, ...(name ? { name } : {}) }];
    },
  });
const text = (key: string, phone: string, body: string, ms: number) =>
  seedRecord(db, 'imessage', key, {
    edit: (p) => {
      at(ms)(p);
      p.body = body;
      p.title = '';
      if (p.source !== 'imessage') return;
      const handle = { handle: phone, kind: 'phone' as const, value: phone };
      p.chat = { ...p.chat, identifier: phone, members: [handle] };
      p.participants = [
        { role: 'sender', self: false, handle },
        { role: 'to', self: true, handle: null },
      ];
    },
  });
const contactOf = (value: string) =>
  db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;

/** Ana Costa: a card with an email and a phone, iMessages that never name her, and one email that does. */
async function ana(): Promise<string> {
  card(
    'ana',
    'Ana Costa',
    [
      { kind: 'email', value: 'ana@work.com' },
      { kind: 'phone', value: '+14155551234' },
    ],
    'Acme Widgets',
  );
  text('i1', '+14155551234', 'see you at 6', 3000);
  text('i2', '+14155551234', 'running late', 2000);
  mail('lease', 'ana@work.com', 'Ana Costa', 'Thanks, Ana Costa', 1000);
  mail('noise', 'zed@example.test', 'Zed Noise', 'quarterly budget', 500);
  await settle();
  return contactOf('ana@work.com');
}

it('applies the selected Contact to keyword counts and contact-only results', async () => {
  const id = await ana();
  mail('scoped', 'ana@work.com', 'Ana Costa', 'quarterly budget', 5000);
  await settle();
  const scoped = {
    query: async (r: RagRequest) => runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope),
  };
  const out = await searchCurrentSources(db, 'budget', scoped, { contactId: id }, { region: 'US' });
  expect(out.sourceHits?.map(({ recordId }) => recordId)).toEqual(['gmail:scoped']);
  expect(countBySource(db, 'budget').counts.gmail).toBe(2);
  expect(countBySource(db, 'budget', undefined, undefined, id).counts.gmail).toBe(1);
  const recent = await searchCurrentSources(db, '', scoped, { contactId: id, group: 'messages' }, { region: 'US' });
  expect(recent.sourceHits?.map(({ recordId }) => recordId)).toEqual(['imessage:i1', 'imessage:i2']);
});

describe('global Search', () => {
  it("returns a person's messages that never name them, and her once in Contacts", async () => {
    const id = await ana();
    const out = await search('ana costa');
    expect(out.contacts.map((c) => c.id)).toEqual([id]);
    expect(out.sourceHits?.map((h) => h.recordId)).toEqual(
      expect.arrayContaining(['imessage:i1', 'imessage:i2', 'gmail:lease']),
    );
    for (const hit of out.sourceHits ?? []) expect(hit.via).toEqual([{ contactId: id, name: 'Ana Costa' }]);
    expect(out.sourceHits?.find((h) => h.recordId === 'imessage:i1')).toMatchObject({ matchedBy: 'person' });
    expect(out.sourceHits?.some((h) => h.kind === 'card')).toBe(false);
  });

  // Value: protects=a record reached through a Contact never answers a quoted phrase it lacks (REV-29); fails_when=the person leg fuses records without checking the phrase; why_new=REV-29; seam=none
  it('phrase filters Contact-expanded records', async () => {
    const id = await ana();
    text('i3', '+14155551234', 'the budget review moved to Friday, see the long notes', 4000);
    await settle();
    const out = await search('"budget review" Ana Costa');
    expect(out.contacts.map((c) => c.id)).toEqual([id]);
    expect(out.sourceHits?.map((h) => h.recordId)).toEqual(['imessage:i3']);
    expect(out.sourceHits?.[0]).toMatchObject({ via: [{ contactId: id, name: 'Ana Costa' }] });
    expect(out.sourceHits?.[0]?.snippet).toContain('budget review');
  });

  // Review finding 6: the phrase binds the Contact leg before its candidate limit.
  it('a phrase record older than the Contact leg pool still comes through the person', async () => {
    const id = await ana();
    text('old', '+14155551234', 'the budget review notes from long ago', 1);
    for (let i = 0; i < 160; i++) text(`new-${i}`, '+14155551234', `newer message ${i}`, 10_000 + i);
    await settle();
    const out = await search('"budget review" Ana Costa');
    expect(out.sourceHits?.find((h) => h.recordId === 'imessage:old')).toMatchObject({
      via: [{ contactId: id, name: 'Ana Costa' }],
    });
  });

  // Value: protects=people still resolve from the unquoted words, or from a phrase alone; fails_when=the resolver gets the phrase words and matches nobody; why_new=REV-29; seam=none
  it('quotes ignored by people resolver', async () => {
    const id = await ana();
    expect((await search('"budget review" Ana Costa')).contacts.map((c) => c.id)).toEqual([id]);
    expect((await search('"Ana Costa"')).contacts.map((c) => c.id)).toEqual([id]);
    // A phrase alone that names her still requires the phrase in her records.
    expect((await search('"Ana Costa"')).sourceHits?.map((h) => h.recordId)).toEqual(['gmail:lease']);
  });

  it('keyword and person agree: the record appears once, above records found one way', async () => {
    await ana();
    const hits = (await search('ana costa')).sourceHits ?? [];
    expect(hits.filter((h) => h.recordId === 'gmail:lease')).toHaveLength(1);
    expect(hits[0]?.recordId).toBe('gmail:lease');
    expect(hits[0]?.matchedBy).toBe('lexical');
  });

  it('finds her by a typed phone number the index never holds in that form', async () => {
    const id = await ana();
    const out = await search('415 555 1234');
    expect(out.contacts).toEqual([expect.objectContaining({ id, matched: { kind: 'phone', value: '+14155551234' } })]);
    expect(out.sourceHits?.map((h) => h.recordId)).toEqual(['imessage:i1', 'imessage:i2', 'gmail:lease']);
  });

  it('lists every Contact of a common first name and adds no person leg', async () => {
    await ana();
    for (const n of ['Lima', 'Souza', 'Reis', 'Melo'])
      mail(`ana-${n}`, `ana.${n.toLowerCase()}@example.test`, `Ana ${n}`, 'hello', 100);
    await settle();
    const out = await search('ana');
    expect(out.contacts.map((c) => c.displayName).sort()).toEqual([
      'Ana Costa',
      'ana.lima@example.test',
      'ana.melo@example.test',
      'ana.reis@example.test',
      'ana.souza@example.test',
    ]);
    expect(out.sourceHits?.some((h) => h.via)).toBe(false);
  });

  it("brings back a service's mail when its full address is typed", async () => {
    for (let i = 0; i < 25; i++) mail(`bank${i}`, 'alerts@mybank.test', 'My Bank', `statement ${i}`, 1000 + i);
    await settle();
    const bank = contactOf('alerts@mybank.test');
    const out = await search('alerts@mybank.test');
    expect(out.contacts).toEqual([
      expect.objectContaining({ id: bank, kind: 'service', matched: { kind: 'email', value: 'alerts@mybank.test' } }),
    ]);
    expect(out.sourceHits).toHaveLength(25);
    // The typed address is also a keyword match now (the phrase rule), so each
    // record is found both ways and comes through the bank.
    for (const hit of out.sourceHits ?? [])
      expect(hit).toMatchObject({ matchedBy: 'lexical', via: [{ contactId: bank, name: 'alerts@mybank.test' }] });
  });

  it("keeps one person's records when more services than the group holds share the name", async () => {
    const zeta = await (async () => {
      text('zt', '+14155550000', 'call me', 5000);
      card('zp', 'Zeta Moreno', [{ kind: 'phone', value: '+14155550000' }]);
      for (let i = 0; i < 9; i++) mail(`zs${i}`, `noreply@zeta${i}.test`, `Zeta Alerts ${i}`, 'alert', 100 + i);
      await settle();
      return contactOf('+14155550000');
    })();
    const out = await search('zeta');
    expect(out.contacts[0]).toMatchObject({ id: zeta, kind: 'person' });
    expect(out.contacts.filter((c) => c.kind === 'service')).toHaveLength(7);
    expect(out.sourceHits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ recordId: 'imessage:zt', via: [{ contactId: zeta, name: 'Zeta Moreno' }] }),
      ]),
    );
  });

  it('lists a service matched by name after the people, without its notifications', async () => {
    for (let i = 0; i < 25; i++) mail(`gh${i}`, 'notifications@github.test', 'GitHub', `pull request ${i}`, 1000 + i);
    mail('person', 'gita@example.test', 'Gita Hubbard', 'hi', 900);
    await settle();
    const out = await search('gi');
    expect(out.contacts.map((c) => [c.displayName, c.kind])).toEqual([
      ['gita@example.test', 'person'],
      ['notifications@github.test', 'service'],
    ]);
    const byName = await search('github');
    expect(byName.contacts.map((c) => c.displayName)).toEqual(['notifications@github.test']);
    expect(byName.sourceHits?.some((h) => h.via)).toBe(false);
  });

  it('folds a card the engine found into its Contact, never a Content row', async () => {
    const id = await ana();
    const out = await search('widgets');
    expect(out.contacts).toEqual([expect.objectContaining({ id, matched: { kind: 'card', value: 'Ana Costa' } })]);
    expect(out.sourceHits).toEqual([]);
  });

  it('keeps an indexed card as a record row until its Contact is projected', async () => {
    card('bea', 'Bea Lopes', [{ kind: 'email', value: 'bea@works.test' }], 'Gizmo Works');
    await indexAll(db);
    const before = await search('gizmo');
    expect(before.contacts).toEqual([]);
    expect(before.sourceHits).toEqual([expect.objectContaining({ recordId: 'apple-contacts:bea', kind: 'card' })]);
    await settle();
    const after = await search('gizmo');
    expect(after.contacts).toEqual([
      expect.objectContaining({ id: contactOf('bea@works.test'), matched: { kind: 'card', value: 'Bea Lopes' } }),
    ]);
    expect(after.sourceHits).toEqual([]);
  });

  it('keeps a card as a record when its Contact does not fit the Contacts group', async () => {
    card('gus', 'Gus Pereira', [{ kind: 'email', value: 'gus@works.test' }], 'Zebra Labs');
    for (let i = 0; i < 8; i++) mail(`z${i}`, `zebra${i}@example.test`, `Zebra Person${i}`, 'hello', 100 + i);
    await settle();
    const out = await searchCurrentSources(db, 'zebra', engine, { perGroupLimit: 8 }, { region: 'US' });
    expect(out.contacts).toHaveLength(8);
    expect(out.contacts.some((c) => c.displayName === 'Gus Pereira')).toBe(false);
    expect(out.sourceHits).toEqual(
      expect.arrayContaining([expect.objectContaining({ recordId: 'apple-contacts:gus', kind: 'card' })]),
    );
  });

  it("lists only the holder of a typed full number, even when another Contact's card still mentions it", async () => {
    const id = await ana();
    const out = await search('+14155551234');
    expect(out.contacts.map((c) => c.id)).toEqual([id]);
    const split = splitContactIdentity(db, id, { kind: 'phone', value: '+14155551234' }, Date.now());
    const after = await search('+14155551234');
    // Ana's card still lists the number and the engine finds the card, but the
    // number now belongs to the split-off Contact alone.
    expect(runRagSearch(db, '+14155551234', 50, 'lexical', null).hits.some((h) => h.kind === 'card')).toBe(true);
    expect(after.contacts.map((c) => c.id)).toEqual([split]);
  });

  it('applies a merge to the person leg at once, and no Contact decision writes the index', async () => {
    const id = await ana();
    mail('home', 'ana.home@example.test', 'A. C.', 'from home', 4000);
    await settle();
    const index = () =>
      db
        .prepare(
          "SELECT (SELECT count(*) FROM rag_documents)||':'||(SELECT count(*) FROM rag_chunks)||':'||(SELECT COALESCE(max(id),0) FROM rag_chunks)",
        )
        .pluck()
        .get();
    const before = index();
    // Its address contains "ana", so the keyword leg finds it, but not as hers.
    expect((await search('ana costa')).sourceHits?.find((h) => h.recordId === 'gmail:home')?.via).toBeUndefined();
    const survivor = mergeContacts(db, id, contactOf('ana.home@example.test'), Date.now());
    expect((await search('ana costa')).sourceHits?.find((h) => h.recordId === 'gmail:home')).toMatchObject({
      via: [{ contactId: survivor, name: 'Ana Costa' }],
    });
    splitContactIdentity(db, survivor, { kind: 'email', value: 'ana.home@example.test' }, Date.now());
    setContactKind(db, survivor, 'service', Date.now());
    runContactClustering(db, Date.now());
    expect(index()).toBe(before);
  });

  it("says where each record lives, for its row's second line (search-ask-together)", async () => {
    const contact = await ana();
    await settle();
    const hits = (await search('running late')).sourceHits ?? [];
    expect(hits.find((h) => h.recordId === 'imessage:i2')?.place).toEqual({
      sender: { self: false, name: 'Ana Costa', contacts: [{ id: contact, displayName: 'Ana Costa' }] },
      where: { kind: 'dm', with: null },
      people: null,
    });
  });

  it('still lists Contacts when the engine is unavailable', async () => {
    const id = await ana();
    for (const retrieval of [undefined, { query: () => Promise.reject(new Error('worker exited')) }]) {
      const out = await searchCurrentSources(db, 'ana@work.com', retrieval, undefined, { region: 'US' });
      expect(out).toEqual({
        contacts: [expect.objectContaining({ id })],
        contentStatus: 'unavailable',
        sourceHits: [],
      });
    }
  });
});

describe('source tabs (add-search-source-filters)', () => {
  const requests: RagRequest[] = [];
  const scoped = {
    query: async (r: RagRequest) => {
      requests.push(r);
      return runRagSearch(db, r.query, r.k ?? 8, 'lexical', null, undefined, false, r.scope);
    },
  };
  const inGroup = (text: string, group: SearchGroupId | undefined) =>
    searchCurrentSources(db, text, scoped, group ? { group } : undefined, { region: 'US' });
  beforeEach(() => {
    requests.length = 0;
  });

  it('finds iMessages under Messages that 50 unscoped Gmail hits outranked', async () => {
    for (let i = 0; i < 60; i++) mail(`m${i}`, `s${i}@example.test`, null, 'budget budget budget budget', 10_000 + i);
    for (let i = 0; i < 3; i++)
      text(
        `t${i}`,
        `+1415555000${i}`,
        `a long message that mentions the budget once among ${'many other words '.repeat(40)}`,
        5000 + i,
      );
    await settle();
    const all = await inGroup('budget', undefined);
    expect(all.sourceHits?.some((h) => h.source === 'imessage')).toBe(false);
    const messages = await inGroup('budget', 'messages');
    expect(messages.sourceHits?.map((h) => h.recordId).sort()).toEqual(['imessage:t0', 'imessage:t1', 'imessage:t2']);
    expect(requests.at(-1)?.scope).toEqual({ sources: ['imessage', 'whatsapp', 'slack', 'teams'] });
  });

  it("drops Ana's emails from her person leg under Messages", async () => {
    await ana();
    const out = await inGroup('ana costa', 'messages');
    const ids = out.sourceHits?.map((h) => h.recordId) ?? [];
    expect(ids).toEqual(expect.arrayContaining(['imessage:i1', 'imessage:i2']));
    expect(ids.some((id) => id.startsWith('gmail:'))).toBe(false);
  });

  it('keeps All exactly the unscoped search', async () => {
    await ana();
    const before = await inGroup('ana costa', undefined);
    const all = await inGroup('ana costa', 'all');
    expect(all).toEqual(before);
    expect(requests.every((r) => r.scope === undefined && !('scope' in r))).toBe(true);
  });
});

describe('all-day occurrences in global Search', () => {
  it('marks an all-day record so the row shows its date, not an instant', async () => {
    seedRecord(db, 'apple-calendar', 'holiday', {
      edit: (p) => {
        if (p.source !== 'apple-calendar') return;
        p.title = 'Founders day';
        p.allDay = true;
        p.floating = false;
        p.start = { instant: null, date: '2026-10-03', timeZone: null };
        p.end = { instant: null, date: '2026-10-04', timeZone: null };
        p.timestamp = allDayKey('2026-10-03');
      },
    });
    seedRecord(db, 'gmail', 'mail', {
      edit: (p) => {
        p.title = 'Founders dinner';
      },
    });
    await settle();
    const hits = (await search('founders')).sourceHits ?? [];
    expect(Object.fromEntries(hits.map((h) => [h.recordId, [h.allDay, h.timestamp]]))).toEqual({
      'apple-calendar:holiday': [true, allDayKey('2026-10-03')],
      'gmail:mail': [false, expect.any(Number)],
    });
  });
});
