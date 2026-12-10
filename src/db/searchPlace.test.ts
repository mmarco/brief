/**
 * Where a search result lives (search-ask-together, basic-search "Where a
 * search result lives"): one case per spec scenario over placeOf, then the
 * same rule through real records, the Contact projection and a split.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { seedRecord } from './rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';
import { mergeContacts } from './contacts/contactDecisions';
import { attachPlaces, firstName, parsePlace, placeOf, rowExcerpt, type PlaceAccount } from './searchPlace';
import { documentText } from './rag/indexer';
import { snippet } from './rag/search';
import { readRetrievalSource } from './source/sourceRetrieval';
import type { SourceRecord } from './source/sourceRecords';
import type { RetrievalIdentifier, RetrievalMetadata } from '../shared/web/sourceRetrieval';
import type { ConversationParty } from '../shared/web/types';
import { DESCRIPTOR_ROW_LABELS } from '../shared/web/sourceDescriptors';
import { activateOutlookMail } from './outlook-mail/outlookMailAccounts';
import { upsertMicrosoftAccount } from './microsoft/microsoftAccounts';
import { microsoftAccountKey } from '../source/accountKeys';
import {
  catalogEntry,
  party as slackParty,
  slackHarness,
  slackMessage,
  slackTs,
  ME as SLACK_ME,
} from './testing/slack';

const party = (
  role: string,
  value: string,
  name: string | null,
  extra: Partial<ConversationParty> = {},
): ConversationParty => ({
  role,
  kind: value.includes('@') ? 'email' : 'phone',
  value,
  self: false,
  resource: false,
  matchCount: 0,
  matchedHere: false,
  name,
  ...extra,
});
const me = (role = 'to'): ConversationParty => party(role, '+15550000000', null, { self: true });
const none = new Set<string>();
const account: PlaceAccount = { accountKey: 'person-7@example.invalid', label: 'iCloud' };
const chat = (
  source: 'imessage' | 'whatsapp',
  direction: 'incoming' | 'outgoing',
  chatName: string,
  kind: 'direct' | 'group' = 'direct',
): RetrievalMetadata =>
  source === 'imessage'
    ? { source, chatKey: 'k', chatName, chatIdentifier: 'id', direction, participants: [] as RetrievalIdentifier[] }
    : {
        source,
        chatKey: 'k',
        chatName,
        chatKind: kind,
        direction,
        deleted: false,
        participants: [] as RetrievalIdentifier[],
      };

const slack = (
  direction: 'incoming' | 'outgoing',
  chatName: string,
  chatKind: 'channel' | 'private' | 'im' | 'mpim',
  threadRole: 'none' | 'parent' | 'reply' = 'none',
): RetrievalMetadata => ({
  source: 'slack',
  record: 'message',
  chatKey: 'k',
  chatName,
  chatKind,
  replyThreadKey: threadRole === 'none' ? null : 't',
  threadRole,
  direction,
  system: false,
  mentionsSelf: false,
  participants: [] as RetrievalIdentifier[],
});
const handle = (
  role: string,
  value: string,
  name: string | null,
  extra: Partial<ConversationParty> = {},
): ConversationParty => party(role, value, name, { kind: 'handle', ...extra });

describe('placeOf for Slack (add-slack-source)', () => {
  // Value: protects=the basic-search Slack bullet: a channel is `#name`, a reply adds "› thread", the member count only when Slack reported it; fails_when=the place drops the thread mark or invents a count; why_new=Slack is a new source; seam=none
  it('names a channel, marks a thread reply, and counts members only when Slack reported them', () => {
    const parties = [handle('sender', 'slack:T:U2', 'Dev Patel')];
    expect(placeOf(slack('incoming', '#design', 'channel'), parties, none, account)).toEqual({
      sender: { self: false, name: 'Dev Patel' },
      where: { kind: 'label', label: '#design' },
      people: null,
    });
    expect(placeOf(slack('incoming', '#design', 'channel', 'reply'), parties, none, account).where).toEqual({
      kind: 'label',
      label: '#design › thread',
    });
    expect(
      placeOf(slack('incoming', '#design', 'private', 'reply'), parties, none, account, { memberCount: 12 }).where,
    ).toEqual({ kind: 'group', name: '#design › thread', firstNames: [], members: 12 });
  });

  it('carries the resolved sender Contact without changing the source name', () => {
    const parties = [handle('sender', 'slack:T:U2', 'Dev Patel', { contactId: 'dev' })];
    expect(placeOf(slack('incoming', '#design', 'channel'), parties, none, account).sender).toEqual({
      self: false,
      name: 'Dev Patel',
      contacts: [{ id: 'dev', displayName: 'Dev Patel' }],
    });
  });

  it('says DM with the other person when the user sent it, and only DM when they did', () => {
    const sent = placeOf(
      slack('outgoing', 'Ana Costa', 'im'),
      [handle('sender', 'slack:T:ME', null, { self: true }), handle('to', 'slack:T:U1', 'Ana Costa')],
      none,
      account,
    );
    expect(sent).toEqual({ sender: { self: true, name: '' }, where: { kind: 'dm', with: 'Ana Costa' }, people: null });
    const received = placeOf(
      slack('incoming', 'Ana Costa', 'im'),
      [handle('sender', 'slack:T:U1', 'Ana Costa'), handle('to', 'slack:T:ME', null, { self: true })],
      none,
      account,
    );
    expect(received).toEqual({
      sender: { self: false, name: 'Ana Costa' },
      where: { kind: 'dm', with: null },
      people: null,
    });
  });

  it('names a group DM by the first names of up to three other members', () => {
    const parties = [
      handle('sender', 'slack:T:U1', 'Ana Costa'),
      handle('to', 'slack:T:ME', null, { self: true }),
      ...['Dev Patel', 'Priya Shah', 'Sam Lee', 'Lee Wong'].map((name, i) => handle('to', `slack:T:U${i + 2}`, name)),
    ];
    expect(placeOf(slack('incoming', 'Ana, Dev, Priya +2', 'mpim'), parties, none, account).where).toEqual({
      kind: 'group',
      name: null,
      firstNames: ['Ana', 'Dev', 'Priya'],
      members: 6,
    });
  });

  it('gives a Slack profile card no place of its own', () => {
    expect(
      placeOf(
        {
          source: 'slack',
          record: 'profile',
          displayName: 'Ana',
          fields: [],
          identifiers: [],
          bot: false,
          deactivated: false,
          external: false,
          self: false,
        },
        [],
        none,
        account,
      ),
    ).toEqual({ sender: null, where: null, people: null });
  });
});

describe('placeOf', () => {
  it('names a named group and counts its members, with the sender leading', () => {
    const parties = [
      party('sender', '+1', 'Dev Patel'),
      me(),
      ...['+2', '+3', '+4', '+5'].map((v) => party('to', v, `P ${v}`)),
    ];
    expect(placeOf(chat('imessage', 'incoming', 'Lisbon Offsite Crew'), parties, none, account)).toEqual({
      sender: { self: false, name: 'Dev Patel' },
      where: { kind: 'group', name: 'Lisbon Offsite Crew', firstNames: ['Dev', 'P', 'P'], members: 6 },
      people: null,
    });
  });

  it('says DM with the other person when the user sent it', () => {
    const place = placeOf(
      chat('whatsapp', 'outgoing', 'Ana Ruiz'),
      [me('sender'), party('to', '+1', 'Ana Ruiz')],
      none,
      account,
    );
    expect(place.sender).toEqual({ self: true, name: '' });
    expect(place.where).toEqual({ kind: 'dm', with: 'Ana Ruiz' });
  });

  it('says only DM when the other person sent it, without repeating their name', () => {
    const place = placeOf(chat('imessage', 'incoming', ''), [party('sender', '+1', 'Ana Ruiz'), me()], none, account);
    expect(place.sender).toEqual({ self: false, name: 'Ana Ruiz' });
    expect(place.where).toEqual({ kind: 'dm', with: null });
  });

  it('names an unnamed group by the first names of up to three other members', () => {
    const parties = [
      party('sender', '+1', 'Ana Ruiz'),
      me(),
      party('to', '+2', 'Dev Patel'),
      party('to', '+3', 'Priya Shah'),
      party('to', '+4', 'Sam Lee'),
      party('to', '+5', 'Lee Wong'),
    ];
    expect(placeOf(chat('imessage', 'incoming', ''), parties, none, account).where).toEqual({
      kind: 'group',
      name: null,
      firstNames: ['Ana', 'Dev', 'Priya'],
      members: 6,
    });
  });

  it('shows a handle whose Contact name is unknown as the handle, never an empty name', () => {
    const place = placeOf(
      chat('imessage', 'incoming', ''),
      [party('sender', '+14155551234', null), me()],
      none,
      account,
    );
    expect(place.sender).toEqual({ self: false, name: '+14155551234' });
  });

  it('keeps the user out of mail people and names the mailbox for Gmail', () => {
    const m: RetrievalMetadata = { source: 'gmail', threadKey: null, labels: [], participants: [] };
    const parties = [
      party('to', 'person-7@example.invalid', null),
      party('sender', 'ana@x.test', 'Ana Ruiz'),
      party('cc', 'dev@x.test', 'Dev Patel'),
    ];
    expect(placeOf(m, parties, new Set(['person-7@example.invalid']), account)).toEqual({
      sender: null,
      where: { kind: 'label', label: 'person-7@example.invalid' },
      people: { names: ['Ana Ruiz', 'Dev Patel'], total: 2 },
    });
  });

  it('names Apple Mail by the account label Settings shows', () => {
    const m: RetrievalMetadata = { source: 'apple-mail', threadKey: null, mailbox: 'INBOX', participants: [] };
    expect(placeOf(m, [party('sender', 'hotel@x.test', 'Sintra Palace')], none, account).where).toEqual({
      kind: 'label',
      label: 'iCloud',
    });
  });

  it('caps people names and counts the rest', () => {
    const m: RetrievalMetadata = { source: 'gmail', threadKey: null, labels: [], participants: [] };
    const parties = Array.from({ length: 8 }, (_, i) => party('to', `p${i}@x.test`, `P${i}`));
    expect(placeOf(m, parties, none, account).people).toEqual({ names: ['P0', 'P1', 'P2', 'P3', 'P4'], total: 8 });
  });

  it('names a calendar and its non-self, non-resource attendees', () => {
    const m = {
      source: 'google-calendar',
      seriesKey: null,
      calendar: 'Work',
      location: null,
      participants: [],
      start: { instant: 1, date: null, timeZone: null },
      end: { instant: 2, date: null, timeZone: null },
      allDay: false,
      cancelled: false,
    } satisfies RetrievalMetadata;
    const parties = [
      party('organizer', 'ana@x.test', 'Ana Ruiz'),
      party('attendee', 'me@x.test', null, { self: true }),
      party('attendee', 'room@x.test', 'Room 4', { resource: true }),
    ];
    expect(placeOf(m, parties, none, account)).toEqual({
      sender: null,
      where: { kind: 'label', label: 'Work' },
      people: { names: ['Ana Ruiz'], total: 1 },
    });
  });

  it('names a Notes folder, or nothing when the note has none', () => {
    expect(
      placeOf({ source: 'apple-notes', folder: 'Work', createdAt: null, modifiedAt: null }, [], none, account).where,
    ).toEqual({ kind: 'label', label: 'Work' });
    expect(
      placeOf({ source: 'apple-notes', folder: null, createdAt: null, modifiedAt: null }, [], none, account).where,
    ).toBeNull();
  });

  it('names the Obsidian vault', () => {
    const m: RetrievalMetadata = {
      source: 'obsidian',
      vault: 'Projects',
      folder: 'Notes',
      noteDate: '2026-09-10',
      dateSource: 'property',
      createdAt: null,
      modifiedAt: null,
      tags: [],
      properties: [],
    };
    expect(placeOf(m, [], none, account)).toEqual({
      sender: null,
      where: { kind: 'label', label: 'Projects' },
      people: null,
    });
  });

  it('places a Drive file in its folder, else Shared with you or My Drive, with owners other than the user', () => {
    const drive = (parentNames: string[], ownerEmails: string[]): RetrievalMetadata => ({
      source: 'google-drive',
      mimeType: 'x',
      description: null,
      ownerNames: ownerEmails.map((e) => e.split('@')[0] ?? e),
      ownerEmails,
      parentNames,
      createdAt: null,
      modifiedAt: null,
      size: null,
    });
    expect(placeOf(drive(['Offsite'], ['dev@x.test']), [], none, account)).toMatchObject({
      where: { label: 'Offsite' },
      people: { names: ['dev'] },
    });
    expect(placeOf(drive([], ['dev@x.test']), [], none, account).where).toEqual({
      kind: 'label',
      label: 'Shared with you',
    });
    expect(placeOf(drive([], ['person-7@example.invalid']), [], none, account)).toEqual({
      sender: null,
      where: { kind: 'label', label: 'My Drive' },
      people: null,
    });
  });

  // Value: protects=a Drive file whose provider omitted an owner's name or email never shows the user as another owner or hides one; fails_when=names and emails are paired by index; why_new=the other Drive case has complete owners; seam=none
  it('names Drive owners by address when the provider lists do not line up', () => {
    const drive: RetrievalMetadata = {
      source: 'google-drive',
      mimeType: 'x',
      description: null,
      ownerNames: ['Priya Shah'],
      ownerEmails: ['person-7@example.invalid', 'priya@x.test'],
      parentNames: [],
      createdAt: null,
      modifiedAt: null,
      size: null,
    };
    expect(placeOf(drive, [], none, account)).toEqual({
      sender: null,
      where: { kind: 'label', label: 'My Drive' },
      people: { names: ['priya@x.test'], total: 1 },
    });
  });

  it('gives a card no place of its own', () => {
    expect(
      placeOf({ source: 'apple-contacts', displayName: 'Ana', fields: [], identifiers: [] }, [], none, account),
    ).toEqual({ sender: null, where: null, people: null });
  });

  // Value: protects=a saved copy's frozen place reads back intact, and a tampered one reads as none; fails_when=a DM, group or people shape stops round-tripping or bad members pass; why_new=chatToolCalls.test covers only a label place; seam=none
  it('reads a saved place back in every shape, and refuses a malformed one', () => {
    const shapes = [
      { sender: { self: true, name: '' }, where: { kind: 'dm', with: 'Ana Ruiz' }, people: null },
      {
        sender: { self: false, name: 'Dev' },
        where: { kind: 'group', name: null, firstNames: ['Ana', 'Dev'], members: 5 },
        people: null,
      },
      { sender: null, where: { kind: 'label', label: 'Work' }, people: { names: ['Ana'], total: 3 } },
      { sender: null, where: null, people: null },
    ];
    for (const shape of shapes) expect(parsePlace(JSON.parse(JSON.stringify(shape)))).toEqual(shape);
    expect(
      parsePlace({ sender: null, where: { kind: 'group', name: 'x', firstNames: [], members: 2.5 }, people: null }),
    ).toBeUndefined();
    expect(parsePlace({ sender: { self: 'yes', name: 'x' }, where: null, people: null })).toBeUndefined();
    expect(parsePlace({ sender: null, where: null, people: { names: [1], total: 1 } })).toBeUndefined();
    expect(parsePlace('place')).toBeUndefined();
  });

  it('takes the first word of a name but keeps an address or number whole', () => {
    expect(firstName('Priya Shah')).toBe('Priya');
    expect(firstName('+14155551234')).toBe('+14155551234');
    expect(firstName('ana@work.com')).toBe('ana@work.com');
  });
});

describe('attachPlaces over real records', () => {
  let db: Db;
  beforeEach(async () => {
    db = open(':memory:');
    await stepContactProjection(db, 'US');
  });
  afterEach(() => db.close());
  async function settle(): Promise<void> {
    for (
      let i = 0;
      i < 40 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
      i++
    )
      await stepContactProjection(db, 'US');
  }
  const card = (key: string, name: string, phone: string) =>
    seedRecord(db, 'apple-contacts', key, {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = name;
        p.title = name;
        p.identifiers = [{ kind: 'phone', label: 'mobile', value: phone, normalizedValue: phone }];
      },
    });
  const hit = (recordId: string, accountId = '') => ({ recordId, accountId });

  it("names a DM's sender by their Contact, and a merge renames the row on the next call", async () => {
    card('ana', 'Ana Costa', '+15555550100');
    const message = seedRecord(db, 'imessage', 'm1');
    const other = seedRecord(db, 'imessage', 'm2', {
      edit: (p) => {
        if (p.source !== 'imessage') return;
        const handle = { handle: '+15555550199', kind: 'phone' as const, value: '+15555550199' };
        p.chatKey = 'chat-2';
        p.chat = { ...p.chat, identifier: handle.value, members: [handle] };
        p.participants = [
          { role: 'sender', self: false, handle },
          { role: 'to', self: true, handle: null },
        ];
      },
    });
    await settle();
    const [first] = attachPlaces(db, [hit(message.id, message.account_id)]);
    expect(first?.place).toMatchObject({
      sender: { self: false, name: 'Ana Costa' },
      where: { kind: 'dm', with: null },
      people: null,
    });
    const contactOf = (value: string) =>
      db
        .prepare("SELECT contact_id FROM contact_identities WHERE identity_value=? AND identity_kind='phone'")
        .pluck()
        .get(value) as string;
    expect(first?.place?.sender?.contacts).toEqual([{ id: contactOf('+15555550100'), displayName: 'Ana Costa' }]);
    expect(attachPlaces(db, [hit(other.id, other.account_id)])[0]?.place?.sender?.name).not.toBe('Ana Costa');
    mergeContacts(db, contactOf('+15555550100'), contactOf('+15555550199'), Date.now());
    expect(attachPlaces(db, [hit(other.id, other.account_id)])[0]?.place?.sender).toMatchObject({
      self: false,
      name: 'Ana Costa',
      contacts: [{ id: contactOf('+15555550100'), displayName: 'Ana Costa' }],
    });
  });

  it('keeps the observed name before the Contact projection reaches a record', () => {
    const message = seedRecord(db, 'whatsapp', 'w1');
    expect(attachPlaces(db, [hit(message.id, message.account_id)])[0]?.place).toEqual({
      sender: { self: false, name: 'Ana' },
      where: { kind: 'dm', with: null },
      people: null,
    });
  });

  it('names the mailbox a Gmail message came through when two are connected', () => {
    seedRecord(db, 'gmail', 'a', { accountKey: 'first@example.test' });
    const second = seedRecord(db, 'gmail', 'b', { accountKey: 'second@example.test' });
    expect(attachPlaces(db, [hit(second.id, second.account_id)])[0]?.place?.where).toEqual({
      kind: 'label',
      label: 'second@example.test',
    });
  });

  // Value: protects=basic-search "Outlook Mail result": line 2 names the mailbox address and the non-self people (a known Contact by name); fails_when=the outlook-mail arm names the account key or lists the user; why_new=new source kind; seam=none
  it('places an Outlook message in its mailbox address, never naming the user among the people', async () => {
    const tenantId = '11111111-1111-1111-1111-111111111111';
    const key = microsoftAccountKey(tenantId, 'me@contoso.com');
    upsertMicrosoftAccount(
      db,
      { key, address: 'me@contoso.com', tenantId, type: 'work', tenantDomain: 'contoso.com' },
      [],
      1,
    );
    const outlook = activateOutlookMail(db, key, 'me@contoso.com', 0);
    // Dev Patel is a known Contact (a current card names him): an observed mail name alone stays a suggestion and the
    // row shows the address instead (improve-attention-rules), for Outlook exactly as for Gmail.
    seedRecord(db, 'apple-contacts', 'dev', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Dev Patel';
        p.title = 'Dev Patel';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'dev@fabrikam.example', normalizedValue: 'dev@fabrikam.example' },
        ];
      },
    });
    const message = seedRecord(db, 'outlook-mail', 'o1', {
      accountId: outlook.id,
      edit: (p) => {
        if (p.source !== 'outlook-mail') return;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'dev@fabrikam.example', name: 'Dev Patel' },
          { role: 'to', kind: 'email', value: 'me@contoso.com', name: 'Me' },
        ];
      },
    });
    await settle();
    const place = attachPlaces(db, [hit(message.id, message.account_id)])[0]?.place;
    expect(place).toMatchObject({
      sender: null,
      where: { kind: 'label', label: 'me@contoso.com' },
      people: { names: ['Dev Patel'], total: 1 },
    });
    const where = place?.where?.kind === 'label' ? place.where.label : null;
    expect(`${DESCRIPTOR_ROW_LABELS['outlook-mail']} › ${where} · ${place?.people?.names.join(', ')}`).toBe(
      'Outlook Mail › me@contoso.com · Dev Patel',
    );
  });

  // Value: protects=a saved Ask copy never shows where a newer revision lives (prior learning ask-async-evidence-currency); fails_when=the revision guard is dropped; why_new=other cases pass no revision; seam=none
  it('gives no place to a hit that names a revision the record has moved past', () => {
    const mail = seedRecord(db, 'gmail', 'rev', { accountKey: 'a@example.test', revision: 2 });
    expect(attachPlaces(db, [{ recordId: mail.id, accountId: mail.account_id, revision: 1 }])[0]?.place).toBeNull();
    expect(attachPlaces(db, [{ recordId: mail.id, accountId: mail.account_id, revision: 2 }])[0]?.place?.where).toEqual(
      { kind: 'label', label: 'a@example.test' },
    );
  });

  it('keeps a hit whose record is gone, with no place', () => {
    const note = seedRecord(db, 'apple-notes', 'n1');
    db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(note.id);
    expect(attachPlaces(db, [hit(note.id, note.account_id), hit('missing')])).toEqual([
      { recordId: note.id, accountId: note.account_id, place: null },
      { recordId: 'missing', accountId: '', place: null },
    ]);
  });

  it('cleans the engine snippet for line 1: no repeated title, no trailing addresses or labels', () => {
    const mail = seedRecord(db, 'gmail', 'x', {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.title = 'Lunch?';
        p.body = 'Ramen on Friday? There is a new place near the office.';
        p.participants = [{ role: 'sender', kind: 'email', value: 'bob@icloud.com', name: 'Bob Chen' }];
      },
    });
    const read = readRetrievalSource(db, mail as SourceRecord)!;
    const engine = snippet(documentText(read));
    expect(engine.startsWith('Lunch?')).toBe(true);
    expect(rowExcerpt(engine, read)).toBe('Ramen on Friday? There is a new place near the office.');
    // A later chunk that starts mid-body is kept as it is.
    expect(rowExcerpt('place near the office.', read)).toBe('place near the office.');
    // Nothing left after cleaning: the start of the body.
    expect(rowExcerpt('Lunch?', read)).toBe('Ramen on Friday? There is a new place near the office.');
    expect(attachPlaces(db, [{ recordId: mail.id, accountId: mail.account_id, snippet: engine }])[0]?.excerpt).toBe(
      'Ramen on Friday? There is a new place near the office.',
    );
  });

  // Value: protects=a note's excerpt reads as prose, not Markdown; fails_when=the snippet's heading, wikilinks or emphasis reach the row; why_new=rowExcerpt only stripped the title; seam=readableMarkdown
  it('reads a Markdown snippet as prose, without the heading that repeats the title', () => {
    const note = seedRecord(db, 'gmail', 'md', {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.title = 'Welcome';
        p.body = '# Welcome\n\nSee [[Projects|my projects]] and **the plan** for [[Q3]].';
        p.participants = [];
      },
    });
    const read = readRetrievalSource(db, note as SourceRecord)!;
    expect(rowExcerpt(snippet(documentText(read)), read)).toBe('See my projects and the plan for Q3.');
  });

  // Value: protects=a snippet cut by the 300-character window leaves no stray syntax; fails_when=an open [[ or ** shows in the row; why_new=new cleanup; seam=none
  it('leaves no stray syntax where the snippet window cut a link or emphasis', () => {
    const read = readRetrievalSource(db, seedRecord(db, 'gmail', 'cut') as SourceRecord)!;
    expect(rowExcerpt('and then see [[Projects|my proj', read)).toBe('and then see my proj');
    expect(rowExcerpt('jects|my projects]] and **the pl', read)).toBe('my projects and the pl');
    expect(rowExcerpt('Projects]] are due', read)).toBe('Projects are due');
  });

  // Value: protects=Obsidian marks are read only in Obsidian snippets; fails_when=another source's `==x==` loses its signs; why_new=preserve-source-formatting 2.1; seam=readableMarkdown
  it('strips highlight marks only from an Obsidian snippet', () => {
    const mail = readRetrievalSource(db, seedRecord(db, 'gmail', 'marks') as SourceRecord)!;
    const note = readRetrievalSource(db, seedRecord(db, 'obsidian', 'marks') as SourceRecord)!;
    expect(rowExcerpt('see you ==soon== then', mail)).toBe('see you ==soon== then');
    expect(rowExcerpt('see you ==soon== then', note)).toBe('see you soon then');
  });

  // Value: protects=an ordinary email snippet is shown as written; fails_when=prose cleanup rewrites plain text; why_new=new cleanup; seam=none
  it('leaves a plain-text email snippet unchanged', () => {
    const read = readRetrievalSource(db, seedRecord(db, 'gmail', 'plain') as SourceRecord)!;
    const plain = 'Thanks! 5 * 3 = 15, a_b_c and bob__smith@icloud.com, 2**8, see you at 7 <3';
    expect(rowExcerpt(plain, read)).toBe(plain);
  });

  // Value: protects=a row matched only by a sender address shows that address, not unrelated body text; fails_when=participant text is always cut and the body substituted; why_new=the excerpt case matches the body; seam=none
  it('keeps the participants as the excerpt when they are where the words matched', () => {
    const mail = seedRecord(db, 'gmail', 'who', {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.title = 'Hello';
        p.body = 'Unrelated body text';
        p.participants = [{ role: 'sender', kind: 'email', value: 'bob@icloud.com', name: 'Bob Chen' }];
      },
    });
    const read = readRetrievalSource(db, mail as SourceRecord)!;
    expect(rowExcerpt('Hello Bob Chen bob@icloud.com', read)).toBe('Bob Chen bob@icloud.com');
  });

  // Value: protects=the basic-search "Slack thread reply" scenario end to end: line 1 leads "Dev Patel", line 2 reads "Slack › #design › thread", with the channel's member count from the catalog; fails_when=the stored channel name, thread role or member count is not read; why_new=Slack is a new source; seam=slack harness
  it('places a Slack thread reply in its channel, with the member count Slack reported', () => {
    const dev = slackParty('U2DEV', 'Dev Patel');
    const h = slackHarness([catalogEntry('C1', 'channel', { name: 'design', memberCount: 9 })], db);
    const parent = slackTs(1_790_000_000);
    h.send([
      slackMessage({
        conversation: 'C1',
        name: '#design',
        ts: parent,
        from: SLACK_ME,
        threadTs: parent,
        replyCount: 1,
      }),
      slackMessage({
        conversation: 'C1',
        name: '#design',
        ts: slackTs(1_790_000_100),
        from: dev,
        threadTs: parent,
        body: 'Looks good',
      }),
    ]);
    const reply = h.record(`message:C1:${slackTs(1_790_000_100)}`);
    const own = h.record(`message:C1:${parent}`);
    expect(attachPlaces(db, [hit(reply.id, reply.account_id)])[0]?.place).toEqual({
      sender: { self: false, name: 'Dev Patel' },
      where: { kind: 'group', name: '#design › thread', firstNames: [], members: 9 },
      people: null,
    });
    expect(attachPlaces(db, [hit(own.id, own.account_id)])[0]?.place).toMatchObject({
      sender: { self: true, name: '' },
      where: { kind: 'group', name: '#design' },
    });
  });

  // Value: protects=a chat message with no text (a photo) reads as its files' names in a search row, never its participants or a raw Slack handle; fails_when=the excerpt falls back to the indexed participants line; why_new=live-run finding on add-slack-source; seam=attachPlaces -> rowExcerpt
  it('shows a message without text as its files, or nothing, never its participants', () => {
    const photo = seedRecord(db, 'slack', 'photo', {
      edit: (p) => {
        if (p.source === 'slack' && p.type === 'message') {
          p.body = '';
          p.bodyStatus = 'source-empty';
          p.attachments = [
            {
              key: 'F1',
              name: 'IMG_0042.jpg',
              title: null,
              mimeType: 'image/jpeg',
              size: 10,
              mode: 'hosted',
              downloadable: true,
              externalUrl: null,
            },
          ];
        }
      },
    });
    const bare = seedRecord(db, 'whatsapp', 'bare', {
      edit: (p) => {
        p.body = '';
        p.bodyStatus = 'source-empty';
      },
    });
    const read = readRetrievalSource(db, photo as SourceRecord)!;
    const engine = snippet(documentText(read));
    const [placed, empty] = attachPlaces(db, [
      { recordId: photo.id, accountId: photo.account_id, snippet: engine },
      {
        recordId: bare.id,
        accountId: bare.account_id,
        snippet: snippet(documentText(readRetrievalSource(db, bare as SourceRecord)!)),
      },
    ]);
    expect(placed?.excerpt).toBe('IMG_0042.jpg');
    expect(empty?.excerpt).toBe('');
    expect(engine).not.toMatch(/slack:T/);
  });

  it('records the main-thread cost of 50 hits (dec-search-place-main)', async () => {
    const hits = Array.from({ length: 50 }, (_, i) => {
      const r = seedRecord(db, i % 2 ? 'gmail' : 'imessage', `load${i}`);
      return hit(r.id, r.account_id);
    });
    await settle();
    const started = performance.now();
    const placed = attachPlaces(db, hits);
    const elapsed = performance.now() - started;
    expect(placed.every((h) => h.place !== null)).toBe(true);
    // A generous bound: it records the cost, it is not a benchmark gate.
    expect(elapsed).toBeLessThan(500);
  });
});
