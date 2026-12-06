/**
 * Ask's view of the user's own Contact details (add-contact-management):
 * relationship and groups in the people tools, group and relationship filters
 * on the record tools, shared parties reported as shared, and the groups in
 * brief_context, never a member's name.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord, indexAll } from '../../db/rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../../db/contacts/contactProjection';
import { projectionStatus } from '../../db/source/sourceProjection';
import { addToGroup, createGroup, setGroupLevel } from '../../db/contacts/contactGroups';
import { setChatFavorite } from '../../db/chat/chatLocalState';
import { contactAttentionOf, setDefaultLevels } from '../../db/contacts/contactGroups';
import { setContactAttention, updateContactProfile } from '../../db/contacts/contactProfiles';
import { createContact, setIdentityHolders } from '../../db/contacts/contactShares';
import { listRecordsTool } from './listRecords';
import { countRecordsTool } from './counts';
import { findPeopleTool, getContactTool } from './people';
import { briefContext } from './context';
import { fakeRetrieval, getRecord, toolDeps } from './testing';
import { search } from './search';
import { runRagSearch } from '../../db/rag/search';
import { resolveToolScope } from './scope';
import { getSourceConnection } from '../../db/source/sourceAccounts';
import { publishImportedGroupSnapshot } from '../../db/contacts/contactImportedGroups';
import { listGroups } from '../../db/contacts/contactGroups';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const contactOf = (value: string): string =>
  db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
async function settle(): Promise<void> {
  await indexAll(db);
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}
/** Ana (partner) and Rachel (manager) write mail; Helena and João share a landline that texts. */
async function family(): Promise<{
  ana: string;
  rachel: string;
  helena: string;
  joao: string;
  landline: string;
  closeFamily: string;
}> {
  await stepContactProjection(db, 'US');
  const start = Date.parse('2026-09-21T12:00:00Z');
  for (const [key, sender, name, at] of [
    ['a1', 'ana@example.test', 'Ana Morgan', 0],
    ['a2', 'ana@example.test', 'Ana Morgan', 1],
    ['r1', 'rachel@acme.test', 'Rachel Kim', 2],
  ] as const)
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.timestamp = start + at * 1000;
        p.participants = [{ role: 'sender', kind: 'email', value: sender, name }];
      },
    });
  for (const [key, name] of [
    ['helena', 'Helena Morgan'],
    ['joao', 'João Morgan'],
  ] as const)
    seedRecord(db, 'apple-contacts', key, {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = name;
        p.identifiers = [{ kind: 'phone', label: 'home', value: '(415) 555-0100', normalizedValue: '+14155550100' }];
      },
    });
  const text = seedRecord(db, 'imessage', 't1', {
    edit: (p) => {
      if (p.source !== 'imessage') return;
      const handle = { handle: '+14155550100', kind: 'phone' as const, value: '+14155550100' };
      p.timestamp = start + 3000;
      p.chat = { ...p.chat, identifier: '+14155550100', members: [handle] };
      p.participants = [
        { role: 'sender', self: false, handle },
        { role: 'to', self: true, handle: null },
      ];
    },
  });
  await settle();
  const ana = contactOf('ana@example.test'),
    rachel = contactOf('rachel@acme.test');
  const [helena, joao] = db
    .prepare(
      "SELECT c.id FROM contact_identity_holders h JOIN contacts c ON c.id=h.contact_id WHERE h.identity_value='+14155550100' ORDER BY c.display_name",
    )
    .pluck()
    .all() as string[];
  const closeFamily = createGroup(db, 'Close family', 1).id;
  setGroupLevel(db, closeFamily, 'forward', 1);
  updateContactProfile(db, ana, { relationship: 'Partner' }, 1);
  addToGroup(db, closeFamily, ana, 1);
  updateContactProfile(db, rachel, { relationship: 'Manager' }, 1);
  updateContactProfile(db, helena!, { relationship: 'Mother' }, 1);
  addToGroup(db, closeFamily, helena!, 1);
  updateContactProfile(db, joao!, { relationship: 'Father' }, 1);
  addToGroup(db, closeFamily, joao!, 1);
  setIdentityHolders(db, { kind: 'phone', value: '+14155550100' }, [helena!, joao!], "Parents' home", 1);
  return { ana, rachel, helena: helena!, joao: joao!, landline: text.id, closeFamily };
}

it('find_people lists a group or a relationship, and reports relationship and groups; a shared number matches both holders', async () => {
  const { ana, helena, joao } = await family();
  const members = await findPeopleTool(toolDeps(db), { group: 'close FAMILY' });
  expect(members).toMatchObject({
    ok: true,
    data: {
      people: [
        { name: 'ana@example.test', relationship: 'Partner', groups: ['Close family'] },
        { name: 'Helena Morgan', relationship: 'Mother' },
        { name: 'João Morgan', relationship: 'Father' },
      ],
    },
  });
  expect(await findPeopleTool(toolDeps(db), { relationship: 'manager' })).toMatchObject({
    ok: true,
    data: { people: [{ name: 'rachel@acme.test', relationship: 'Manager' }] },
  });
  expect(await findPeopleTool(toolDeps(db), { relationship: 'sister' })).toMatchObject({
    ok: true,
    data: { people: [], note: expect.stringContaining('No Contact has the relationship') },
  });
  expect(await findPeopleTool(toolDeps(db), { group: 'Board' })).toMatchObject({
    ok: false,
    error: expect.stringContaining('"Close family"'),
  });
  const shared = await findPeopleTool(toolDeps(db), { query: '+1 415 555 0100' });
  expect(
    shared.ok &&
      (shared.data as { people: Array<{ contactId: string; matchedShared?: boolean }> }).people
        .map((p) => [p.contactId, p.matchedShared])
        .sort(),
  ).toEqual(
    [
      [helena, true],
      [joao, true],
    ].sort(),
  );
  expect(await findPeopleTool(toolDeps(db), {})).toMatchObject({ ok: false });
  // get_contact: relationship, groups with level and rank, effective level, shared identities.
  expect(await getContactTool(toolDeps(db), { contactId: helena })).toMatchObject({
    ok: true,
    data: {
      relationship: 'Mother',
      groups: [{ name: 'Close family', level: 'forward', rank: 1 }],
      level: 'forward',
      levelFrom: 'group "Close family"',
      sharedIdentities: [
        {
          kind: 'phone',
          value: '+14155550100',
          label: "Parents' home",
          otherHolders: [{ contactId: joao, name: 'João Morgan' }],
        },
      ],
    },
  });
  expect(await getContactTool(toolDeps(db), { contactId: ana })).toMatchObject({
    ok: true,
    data: { relationship: 'Partner' },
  });
});

it('labels observed-only name matches as unapproved and reports recognition independently of the name', async () => {
  const { ana } = await family();
  const found = await findPeopleTool(toolDeps(db), { query: 'Ana Morgan' });
  expect(found).toMatchObject({
    ok: true,
    data: {
      people: [
        {
          contactId: ana,
          name: 'ana@example.test',
          contactStatus: 'unknown',
          nameKnown: false,
          officialNameSource: 'identifier',
          incomplete: false,
          matchedUnapprovedName: 'Ana Morgan',
          nameSuggestions: [
            {
              name: 'Ana Morgan',
              unapproved: true,
              evidence: expect.arrayContaining([expect.objectContaining({ source: 'gmail' })]),
            },
          ],
        },
      ],
    },
  });
  expect(await getContactTool(toolDeps(db), { contactId: ana })).toMatchObject({
    ok: true,
    data: {
      name: 'ana@example.test',
      contactStatus: 'unknown',
      nameKnown: false,
      officialNameSource: 'identifier',
      nameSuggestions: [{ name: 'Ana Morgan', unapproved: true }],
    },
  });
  const noKeywordHits = fakeRetrieval(() => runRagSearch(db, 'unfindableterm', 8, 'lexical', null));
  expect(await search(toolDeps(db, noKeywordHits), { query: 'Ana Morgan' })).toMatchObject({
    ok: true,
    data: {
      people: [{ contactId: ana, contactStatus: 'unknown', matchedUnapprovedName: 'Ana Morgan' }],
      records: [],
    },
  });
});

it('uses a qualified imported Contact Group and rejects an ambiguous bare name', async () => {
  const { helena, landline } = await family();
  const account = db
    .prepare("SELECT id,account_key FROM source_accounts WHERE source='apple-contacts' LIMIT 1")
    .get() as { id: string; account_key: string };
  db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(account.id);
  const generation = String(getSourceConnection(db, account.id).generation);
  expect(
    publishImportedGroupSnapshot(db, {
      source: 'apple-contacts',
      accountId: account.id,
      accountKey: account.account_key,
      generation,
      complete: true,
      groups: [
        {
          nativeGroupId: 'family-native',
          name: 'Close family',
          nativeMemberCardKeys: ['helena'],
          memberTotal: 1,
          membersComplete: true,
          isFavorite: false,
        },
      ],
    }),
  ).toBe(true);
  const imported = listGroups(db).groups.find((group) => group.origin === 'imported')!;
  expect(imported.scopeName).toBeTruthy();
  expect(await findPeopleTool(toolDeps(db), { group: 'Close family' })).toMatchObject({
    ok: false,
    error: expect.stringContaining(imported.scopeName!),
  });
  expect(await findPeopleTool(toolDeps(db), { group: '#design' })).toMatchObject({
    ok: false,
    error: expect.stringContaining('no group named "#design"'),
  });
  const ambiguous = await findPeopleTool(toolDeps(db), { group: 'Close family' });
  const localChoice = ambiguous.ok ? '' : /"(Brief \/ Close family \[local:[^\]]+\])"/.exec(ambiguous.error)?.[1];
  expect(localChoice).toBeTruthy();
  expect(await findPeopleTool(toolDeps(db), { group: localChoice! })).toMatchObject({
    ok: true,
    data: { people: expect.arrayContaining([expect.objectContaining({ contactId: helena })]) },
  });
  expect(await listRecordsTool(toolDeps(db), { group: localChoice! })).toMatchObject({
    ok: true,
    data: { scope: { group: localChoice! } },
  });
  const firstLocalPage = await listRecordsTool(toolDeps(db), { group: localChoice!, limit: 1 });
  const localCursor = firstLocalPage.ok ? (firstLocalPage.data as { nextCursor: string | null }).nextCursor : null;
  expect(localCursor).toBeTruthy();
  expect(await listRecordsTool(toolDeps(db), { cursor: localCursor!, group: localChoice! })).toMatchObject({
    ok: true,
    data: { scope: { group: localChoice! } },
  });
  expect(await findPeopleTool(toolDeps(db), { group: imported.scopeName! })).toMatchObject({
    ok: true,
    data: { people: [{ contactId: helena }] },
  });
  const scoped = await listRecordsTool(toolDeps(db), { group: imported.scopeName! });
  expect(scoped).toMatchObject({ ok: true, data: { scope: { group: imported.scopeName! } } });
  expect(scoped.ok && (scoped.data as { records: Array<{ id: string }> }).records.map((row) => row.id)).toEqual([
    landline,
  ]);
  const context = await briefContext(toolDeps(db));
  expect(context.ok && (context.data as { groups: unknown[] }).groups).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ scopeName: imported.scopeName, origin: 'imported', readOnly: true }),
      expect.objectContaining({ scopeName: localChoice, origin: 'local', readOnly: false }),
    ]),
  );
});

it('list_records and count_records narrow by group or relationship, count a shared record once, and say when nobody matches', async () => {
  const { landline } = await family();
  const listed = await listRecordsTool(toolDeps(db), { group: 'Close family' });
  expect(listed.ok).toBe(true);
  const records = (listed.ok ? listed.data : {}) as {
    records: Array<{ id: string; sharedParties?: unknown }>;
    scope: unknown;
  };
  expect(records.records.map((r) => r.id).sort()).toEqual(['gmail:a1', 'gmail:a2', landline].sort());
  expect(records.records.find((r) => r.id === landline)!.sharedParties).toEqual([
    {
      role: 'sender',
      value: '+14155550100',
      shared: {
        label: "Parents' home",
        holders: [
          { contactId: expect.any(String), name: 'Helena Morgan' },
          { contactId: expect.any(String), name: 'João Morgan' },
        ],
      },
    },
  ]);
  expect(records.scope).toMatchObject({ group: 'Close family', role: 'any' });
  expect(await countRecordsTool(toolDeps(db), { groupBy: 'source', relationship: 'manager' })).toMatchObject({
    ok: true,
    data: { total: 1, groups: [{ source: 'gmail', count: 1 }] },
  });
  expect(await listRecordsTool(toolDeps(db), { relationship: 'sister' })).toMatchObject({
    ok: true,
    data: { records: [], peopleNote: expect.stringContaining('No Contact has the relationship "sister"') },
  });
  const empty = createGroup(db, 'Book club', 1);
  expect(await listRecordsTool(toolDeps(db), { group: empty.name })).toMatchObject({
    ok: true,
    data: { records: [], peopleNote: expect.stringContaining('has no members') },
  });
  expect(await listRecordsTool(toolDeps(db), { group: 'Board' })).toEqual({
    ok: false,
    error: expect.stringMatching(/no group named "Board".*"Close family"/),
  });
  // A placeholder is not a filter.
  expect(await listRecordsTool(toolDeps(db), { group: 'none', limit: 1 })).toMatchObject({
    ok: true,
    data: { ignored: ['group'] },
  });
  // A role applies to the group's party.
  const sent = await listRecordsTool(toolDeps(db), { group: 'Close family', role: 'recipient' });
  expect(sent.ok && (sent.data as { records: unknown[] }).records).toEqual([]);
});

// Value: protects=search narrows ranked hits to a group's or relationship's records before ranking; fails_when=the people scope stops reaching the engine or the hit recheck; why_new=list_records and count_records cover the filters, search did not; seam=none
it('search narrows by group or relationship before ranking, and an unknown group fails naming the groups', async () => {
  const { landline } = await family();
  // A stranger writes the same words, so only the scope keeps them out.
  seedRecord(db, 'gmail', 's1', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.participants = [{ role: 'sender', kind: 'email', value: 'stranger@else.test', name: 'Some One' }];
    },
  });
  await settle();
  const retrieval = fakeRetrieval((request) =>
    runRagSearch(db, request.query, request.k ?? 8, 'lexical', null, 'model-disabled', false, request.scope),
  );
  const ids = async (args: { group?: string; relationship?: string }): Promise<string[]> => {
    const out = await search(toolDeps(db, retrieval), { query: 'hello world', people: false, ...args });
    return out.ok ? (out.data as { records: Array<{ id: string }> }).records.map((r) => r.id).sort() : [];
  };
  expect(await ids({})).toContain('gmail:s1');
  // The landline's text reaches the group through Helena and João, who share it.
  expect(await ids({ group: 'close family' })).toEqual(['gmail:a1', 'gmail:a2', landline].sort());
  expect(await ids({ relationship: 'Manager' })).toEqual(['gmail:r1']);
  expect(retrieval.requests.at(-1)?.scope).toMatchObject({ relationship: 'manager' });
  expect(await search(toolDeps(db, retrieval), { query: 'hello', group: 'Board' })).toEqual({
    ok: false,
    error: expect.stringContaining('"Close family"'),
  });
});

// Value: protects=find_people with a name and a group finds the member however many others share the name; fails_when=the resolver keeps its first 50 matches before narrowing to the group; why_new=the find_people test above has fewer than 50 matches; seam=none
it('find_people with a name and a group finds the member even when more than 50 others share the name', async () => {
  await stepContactProjection(db, 'US');
  for (let i = 0; i < 55; i++) createContact(db, { name: `Ana Aa${String(i).padStart(2, '0')}` }, 1);
  const member = createContact(db, { name: 'Ana Zz' }, 1);
  const book = createGroup(db, 'Book club', 1);
  addToGroup(db, book.id, member, 1);
  const found = await findPeopleTool(toolDeps(db), { query: 'ana', group: 'Book club' });
  expect(found).toMatchObject({ ok: true, data: { people: [{ contactId: member, name: 'Ana Zz' }] } });
});

it('a cursor binds the group: another group on the continuation is refused', async () => {
  await family();
  const first = await listRecordsTool(toolDeps(db), { group: 'Close family', limit: 1 });
  const cursor = first.ok ? (first.data as { nextCursor: string }).nextCursor : '';
  expect(cursor).toBeTruthy();
  expect(await listRecordsTool(toolDeps(db), { cursor })).toMatchObject({ ok: true });
  expect(await listRecordsTool(toolDeps(db), { cursor, group: 'close family' })).toMatchObject({ ok: true });
  expect(await listRecordsTool(toolDeps(db), { cursor, group: 'Work VIPs' })).toEqual({
    ok: false,
    error: expect.stringContaining('filters differ'),
  });
  // The resolved scope carries the canonical group name and a lower-cased relationship.
  expect(resolveToolScope(db, { group: ' close family ', relationship: ' Manager ' }, 'UTC')).toMatchObject({
    group: 'Close family',
    relationship: 'manager',
    role: 'any',
  });
});

it('get_record reports a shared sender as shared, and a verified Contact by the name the user gave it', async () => {
  const { landline, ana } = await family();
  updateContactProfile(db, ana, { name: 'Ana M.' }, 2);
  expect(await getRecord(toolDeps(db), { id: landline })).toMatchObject({
    ok: true,
    data: {
      participants: [
        {
          role: 'sender',
          value: '+14155550100',
          shared: { label: "Parents' home", holders: [{ name: 'Helena Morgan' }, { name: 'João Morgan' }] },
        },
        { role: 'to', self: true },
      ],
    },
  });
  expect(await getRecord(toolDeps(db), { id: 'gmail:a1' })).toMatchObject({
    ok: true,
    data: {
      participants: [{ role: 'sender', value: 'ana@example.test', contact: { contactId: ana, name: 'Ana M.' } }],
    },
  });
});

it('brief_context lists the groups with level and member count, and names no member', async () => {
  await family();
  const context = await briefContext(toolDeps(db));
  expect(context).toMatchObject({
    ok: true,
    data: {
      groups: [{ name: 'Close family', level: 'forward', members: 3 }],
      levels: { everyoneElse: 'usual', services: 'quiet' },
    },
  });
  expect(JSON.stringify(context.ok ? context.data : {})).not.toMatch(/Ana Morgan|Helena|João/);
});

// Preferences describe the Contact without changing eligible evidence or saved tool snapshots.
it('reports an explicit Never Favorite from the UI resolver and keeps records and previous results intact', async () => {
  const { ana } = await family();
  setChatFavorite(db, { kind: 'contact', contactId: ana }, true, 2);
  const previous = await getContactTool(toolDeps(db), { contactId: ana });
  expect(previous).toMatchObject({
    ok: true,
    data: { attention: { level: 'never', explicit: false, source: { kind: 'unknown' } }, level: 'quiet' },
  });
  setContactAttention(db, ana, 'never', 3);
  const current = await getContactTool(toolDeps(db), { contactId: ana });
  expect(current).toMatchObject({ ok: true, data: { level: 'quiet', levelFrom: 'Set directly' } });
  // Ask's attention shape is exactly level, explicit and source: no field added for the Inbox Why panel reaches it.
  const { level, explicit, source } = contactAttentionOf(db, [ana]).get(ana)!;
  expect((current as unknown as { data: { attention: unknown } }).data.attention).toEqual({ level, explicit, source });
  expect((previous as unknown as { data: { attention: unknown } }).data.attention).toEqual({
    level: 'never',
    explicit: false,
    source: { kind: 'unknown' },
  });
  expect(await listRecordsTool(toolDeps(db), { contactId: ana })).toMatchObject({
    ok: true,
    data: { records: [{ id: 'gmail:a2' }, { id: 'gmail:a1' }] },
  });
  expect(previous).toMatchObject({ ok: true, data: { attention: { level: 'never', source: { kind: 'unknown' } } } });
  setDefaultLevels(db, { favorites: 'usual' }, 4);
  const context = await briefContext(toolDeps(db));
  expect(context).toMatchObject({
    ok: true,
    data: {
      attentionDefaults: { favorites: 'priorities', everyoneElse: 'priorities', services: 'never' },
      groups: [{ attention: 'always' }],
    },
  });
  expect(JSON.stringify(context)).not.toContain('Ana Morgan');
});
