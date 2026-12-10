/**
 * Content names people by their Contact (canonical-contact-display): list
 * rows and details over real records, the Contact projection and a merge.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { mergeContacts, splitContactIdentity } from './contactDecisions';
import { inspectContent, listInspectedContent } from '../source/sourceInspection';
import {
  chatLabel,
  contactByIdentity,
  contactsOfRecord,
  mailRowPerson,
  mailSenderLabel,
  rowPerson,
  type RecordContacts,
  type RecordParty,
} from './recordContacts';
import {
  contactName,
  type AppleCalendarDetail,
  type GmailDetail,
  type GoogleCalendarDetail,
  type ImessageDetail,
  type WhatsappDetail,
} from '../../shared/web/sourceInspection';

describe('Content names parties by their Contact', () => {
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
  const contactOf = (value: string) =>
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
  const label = (source: 'imessage' | 'whatsapp', accountId: string, id: string) =>
    listInspectedContent(db, { source, accountId, limit: 50 }).rows.find((r) => r.id === id)?.label;

  it('names a mail row by its sender: a card-backed Contact by name, anyone else by address', async () => {
    seedRecord(db, 'apple-contacts', 'bob', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Bob Chen';
        p.title = 'Bob Chen';
        p.identifiers = [{ kind: 'email', label: 'home', value: 'bob@icloud.com', normalizedValue: 'bob@icloud.com' }];
      },
    });
    const from = (value: string, name: string) =>
      seedRecord(db, 'gmail', value, {
        edit: (p) => {
          if (p.source !== 'gmail') return;
          p.participants = [{ role: 'sender', kind: 'email', value, name }];
        },
      });
    const bob = from('bob@icloud.com', 'Bobby'),
      stranger = from('bob@evil.example', 'Bob Chen');
    await settle();
    const rows = listInspectedContent(db, { source: 'gmail', accountId: bob.account_id, limit: 50 }).rows;
    expect(rows.find((r) => r.id === bob.id)?.from).toBe('Bob Chen');
    expect(rows.find((r) => r.id === stranger.id)?.from).toBe('bob@evil.example');
  });

  it('labels a one-to-one iMessage row and its detail by the Contact, never the raw handle, and a merge renames them', async () => {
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
    // Before the projection reaches a record, the source's own label stays.
    expect(label('imessage', message.account_id, message.id)).toBe('+15555550100');
    await settle();
    expect(label('imessage', message.account_id, message.id)).toBe('Ana Costa');

    const detail = inspectContent(db, message.id) as ImessageDetail;
    const ana = { id: contactOf('+15555550100'), name: 'Ana Costa', verified: true };
    expect(detail.participants[0]?.contact).toEqual(ana);
    expect(detail.participants[1]).toMatchObject({ self: true, contact: null });
    expect(detail.chat?.contact).toEqual(ana);

    // A Contact with no known name links but keeps the handle as its text.
    expect(label('imessage', other.account_id, other.id)).toBe('+15555550199');
    expect((inspectContent(db, other.id) as ImessageDetail).participants[0]?.contact).toEqual({
      id: contactOf('+15555550199'),
      name: null,
      verified: false,
    });
    mergeContacts(db, contactOf('+15555550100'), contactOf('+15555550199'), Date.now());
    expect(label('imessage', other.account_id, other.id)).toBe('Ana Costa');
  });

  it('prefers the Contact over the name WhatsApp shows for a direct chat', async () => {
    card('ana', 'Ana Ruiz', '+14155552671');
    const message = seedRecord(db, 'whatsapp', 'w1');
    expect(label('whatsapp', message.account_id, message.id)).toBe('Ana');
    await settle();
    expect(label('whatsapp', message.account_id, message.id)).toBe('Ana Ruiz');
    const detail = inspectContent(db, message.id) as WhatsappDetail;
    expect(detail.chat.contact).toEqual({ id: contactOf('+14155552671'), name: 'Ana Ruiz', verified: true });
    expect(detail.participants.map((p) => p.contact?.name ?? null)).toEqual(['Ana Ruiz', null]);
  });

  // Value: protects=calendar attendees resolve to their Contact, Apple's mailto: address included; fails_when=the candidate list drops the stripped address; why_new=no calendar reader was covered; seam=none
  it('names calendar attendees by their Contact, including an Apple address stored with mailto:', async () => {
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Ana Costa';
        p.title = 'Ana Costa';
        p.identifiers = [{ kind: 'email', label: 'work', value: 'a@example.test', normalizedValue: 'a@example.test' }];
      },
    });
    const google = seedRecord(db, 'google-calendar', 'e1');
    const apple = seedRecord(db, 'apple-calendar', 'e2');
    await settle();
    const ana = { id: contactOf('a@example.test'), name: 'Ana Costa', verified: true };
    expect((inspectContent(db, google.id) as GoogleCalendarDetail).participants[0]?.contact).toEqual(ana);
    expect((inspectContent(db, apple.id) as AppleCalendarDetail).participants[0]?.contact).toEqual(ana);
  });

  // Value: protects=record parties are joined to holders on every read, so a split moves the split identity's party and only it; fails_when=recordContacts keeps a stale Contact for a moved identity; why_new=only a merge was covered (D8); seam=none
  it('record parties follow a split', async () => {
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Ana Costa';
        p.title = 'Ana Costa';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' },
          { kind: 'email', label: 'home', value: 'ana@home.test', normalizedValue: 'ana@home.test' },
        ];
      },
    });
    const message = seedRecord(db, 'gmail', 'm1', {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'ana@home.test', name: 'Ana' },
          { role: 'to', kind: 'email', value: 'ana@work.test', name: 'Ana Costa' },
        ];
      },
    });
    await settle();
    const partyContacts = () =>
      new Map(contactsOfRecord(db, message.id).parties.map((p) => [p.value, p.contact?.id ?? null]));
    const ana = contactOf('ana@work.test');
    expect(contactOf('ana@home.test')).toBe(ana);
    expect(partyContacts()).toEqual(
      new Map([
        ['ana@home.test', ana],
        ['ana@work.test', ana],
      ]),
    );

    splitContactIdentity(db, ana, { kind: 'email', value: 'ana@home.test' }, Date.now());
    // Resolve the holders by reading: the split address went to a new Contact.
    const home = contactOf('ana@home.test');
    expect(home).toBeTruthy();
    expect(home).not.toBe(ana);
    expect(contactOf('ana@work.test')).toBe(ana);
    expect(partyContacts()).toEqual(
      new Map([
        ['ana@home.test', home],
        ['ana@work.test', ana],
      ]),
    );
    // The card still names the Contact that kept its id, and the detail agrees.
    const detail = inspectContent(db, message.id) as GmailDetail;
    expect(detail.participants.map((p) => [p.address, p.contact?.id ?? null])).toEqual([
      ['ana@home.test', home],
      ['ana@work.test', ana],
    ]);
    expect(detail.participants.find((p) => p.address === 'ana@work.test')?.contact).toEqual({
      id: ana,
      name: 'Ana Costa',
      verified: true,
    });
  });

  // Value: protects=a WhatsApp reply and reaction name their sender by Contact; fails_when=quoted or reaction lookups stop resolving; why_new=only parties and chat were covered; seam=none
  it("names a WhatsApp quote's sender and a reaction's sender by their Contact", async () => {
    card('ana', 'Ana Ruiz', '+14155552671');
    seedRecord(db, 'whatsapp', 'w1');
    const reply = seedRecord(db, 'whatsapp', 'w2', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.quotedMessageId = 'w1';
        p.reactions = [
          {
            emoji: '👍',
            self: false,
            sender: { jid: '14155552671@s.whatsapp.net', kind: 'phone', value: '+14155552671', name: 'Ana' },
            createdAt: 1,
          },
        ];
      },
    });
    await settle();
    const detail = inspectContent(db, reply.id) as WhatsappDetail;
    const ana = { id: contactOf('+14155552671'), name: 'Ana Ruiz', verified: true };
    expect(detail.quoted?.senderContact).toEqual(ana);
    expect(detail.reactions[0]?.contact).toEqual(ana);
  });

  // Value: protects=a reply to the user's own message says Me, never their number; fails_when=the quoted sender falls back to the self party's value; why_new=Me was covered for parties only; seam=none
  // Value: protects=a reaction from someone the message no longer lists still names their Contact; fails_when=the identity fallback is removed; why_new=reactions were tested from listed parties only; seam=none
  it('names a reaction sender the message does not list, through their identity', async () => {
    card('ben', 'Ben Ito', '+14155550188');
    seedRecord(db, 'whatsapp', 'w0', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.participants = [
          {
            role: 'sender',
            self: false,
            party: { jid: '14155550188@s.whatsapp.net', kind: 'phone', value: '+14155550188', name: 'Ben' },
          },
          {
            role: 'to',
            self: true,
            party: { jid: '14155552699@s.whatsapp.net', kind: 'phone', value: '+14155552699', name: null },
          },
        ];
      },
    });
    const message = seedRecord(db, 'whatsapp', 'w9', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.reactions = [
          {
            emoji: '❤️',
            self: false,
            sender: { jid: '14155550188@s.whatsapp.net', kind: 'phone', value: '+14155550188', name: 'Ben' },
            createdAt: 1,
          },
        ];
      },
    });
    await settle();
    expect((inspectContent(db, message.id) as WhatsappDetail).reactions[0]?.contact).toEqual({
      id: contactOf('+14155550188'),
      name: 'Ben Ito',
      verified: true,
    });
  });

  it("says Me when the quoted message is the user's own", () => {
    seedRecord(db, 'whatsapp', 'w1', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        p.direction = 'outgoing';
        p.participants = [
          {
            role: 'sender',
            self: true,
            party: { jid: '14155552699@s.whatsapp.net', kind: 'phone', value: '+14155552699', name: null },
          },
          {
            role: 'to',
            self: false,
            party: { jid: '14155552671@s.whatsapp.net', kind: 'phone', value: '+14155552671', name: 'Ana' },
          },
        ];
      },
    });
    const reply = seedRecord(db, 'whatsapp', 'w2', {
      edit: (p) => {
        if (p.source === 'whatsapp') p.quotedMessageId = 'w1';
      },
    });
    expect((inspectContent(db, reply.id) as WhatsappDetail).quoted).toMatchObject({
      sender: 'Me',
      senderContact: null,
    });
  });

  // Value: protects=an address a card no longer holds stops being verified; fails_when=a stale stored card name counts as evidence; why_new=verification was tested only with current cards; seam=none
  it('stops verifying an address once its card no longer holds it', async () => {
    card('ana', 'Ana Costa', '+15555550100');
    const message = seedRecord(db, 'imessage', 'm1');
    await settle();
    expect((inspectContent(db, message.id) as ImessageDetail).participants[0]?.contact?.verified).toBe(true);
    card('ana', 'Ana Costa', '+15555550111');
    await settle();
    expect((inspectContent(db, message.id) as ImessageDetail).participants[0]?.contact?.verified).toBe(false);
  });

  it("names a mail party by the Contact holding its address, and leaves the user's own address alone", async () => {
    const mail = seedRecord(db, 'gmail', 'g1', {
      edit: (p) => {
        if (p.source !== 'gmail') return;
        p.participants = [
          { role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Costa' },
          { role: 'to', kind: 'email', value: 'b@example.test' },
        ];
      },
    });
    await settle();
    const detail = inspectContent(db, mail.id) as GmailDetail;
    expect(detail.participants.map((p) => p.contact?.name ?? null)).toEqual([null, null]);
    // The sender wrote that name; nothing the user holds confirms it.
    expect(detail.participants[0]?.contact?.verified).toBe(false);
    expect(detail.participants[1]?.contact?.id).toBe(contactOf('b@example.test'));
  });

  // Value: protects=a sender using a known person's name is never shown by that name alone; fails_when=a same-name attachment counts as verified; why_new=no spoof case existed; seam=none
  it("keeps a sender using a known person's name on a separate Contact", async () => {
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = 'Ana Costa';
        p.title = 'Ana Costa';
        p.identifiers = [
          { kind: 'email', label: 'work', value: 'ana@example.test', normalizedValue: 'ana@example.test' },
        ];
      },
    });
    const real = seedRecord(db, 'gmail', 'real', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.participants = [{ role: 'sender', kind: 'email', value: 'ana@example.test', name: 'Ana Costa' }];
      },
    });
    const spoof = seedRecord(db, 'gmail', 'spoof', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.participants = [{ role: 'sender', kind: 'email', value: 'evil@example.test', name: 'Ana Costa' }];
      },
    });
    await settle();
    const anaId = contactOf('ana@example.test');
    expect((inspectContent(db, real.id) as GmailDetail).participants[0]?.contact).toEqual({
      id: anaId,
      name: 'Ana Costa',
      verified: true,
    });
    const forged = (inspectContent(db, spoof.id) as GmailDetail).participants[0]?.contact;
    expect(forged?.id).not.toBe(anaId);
    expect(forged?.id).toBe(contactOf('evil@example.test'));
    expect(forged?.name).toBeNull();
    expect(forged?.verified).toBe(false);
    expect(contactName(forged)).toBeNull();
  });

  const emailCard = (key: string, name: string, address: string, revision = 1) =>
    seedRecord(db, 'apple-contacts', key, {
      revision,
      edit: (p) => {
        if (p.source !== 'apple-contacts') return;
        p.displayName = name;
        p.title = name;
        p.identifiers = address ? [{ kind: 'email', label: 'work', value: address, normalizedValue: address }] : [];
      },
    });
  const mailFrom = (key: string, address: string, name: string) =>
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: address, name }];
      },
    });
  const sender = (id: string) => (inspectContent(db, id) as GmailDetail).participants[0]?.contact;

  // Value: protects=a nameless card never lends its verification to a name the sender wrote; fails_when=verification ignores where the Contact's name came from; why_new=every verified case had a named card; seam=none
  it('never shows a sender-written name on a nameless card that holds the address', async () => {
    emailCard('blank', '', 'bank@example.test');
    const mail = mailFrom('g1', 'bank@example.test', 'Your Bank Security');
    await settle();
    const contact = sender(mail.id);
    expect(contact?.id).toBe(contactOf('bank@example.test'));
    expect(contact?.name).toBeNull();
    expect(contactName(contact)).toBeNull();
    // Naming the card is what lets the Contact stand in for the address.
    emailCard('blank', 'Bank Desk', 'bank@example.test', 2);
    await settle();
    expect(contactName(sender(mail.id))).toBe('Bank Desk');
  });

  // Value: protects=a user merge ties identities but does not vouch for a name only senders wrote; fails_when=user-merge alone verifies a record-sourced name; why_new=merge was tested only into a card-named Contact; seam=none
  it('does not show a sender-written name because the user merged two Contacts without a card', async () => {
    const a = mailFrom('g1', 'a@example.test', 'Ana Costa');
    const b = mailFrom('g2', 'b@example.test', 'Ana C');
    await settle();
    mergeContacts(db, contactOf('a@example.test'), contactOf('b@example.test'), Date.now());
    expect(sender(a.id)?.id).toBe(sender(b.id)?.id);
    expect(contactName(sender(a.id))).toBeNull();
    expect(contactName(sender(b.id))).toBeNull();
  });

  // Value: protects=a card whose account is being deleted stops verifying its addresses at once; fails_when=card evidence skips source eligibility; why_new=only a projected card change was covered; seam=none
  it('stops verifying an address while its card account is being deleted', async () => {
    const ana = emailCard('ana', 'Ana Costa', 'ana@example.test');
    const mail = mailFrom('g1', 'ana@example.test', 'Ana Costa');
    await settle();
    expect(contactName(sender(mail.id))).toBe('Ana Costa');
    expect(contactName(contactByIdentity(db, 'ana@example.test'))).toBe('Ana Costa');
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(ana.account_id);
    expect(sender(mail.id)?.verified).toBe(false);
    expect(contactByIdentity(db, 'ana@example.test')?.verified).toBe(false);
  });

  // Value: protects=a card revision that dropped the address stops verifying it before the projection catches up; fails_when=card evidence skips the card's current revision; why_new=the projected case was the only one covered; seam=none
  it('stops verifying an address as soon as a newer card revision drops it, before the projection runs', async () => {
    emailCard('ana', 'Ana Costa', 'ana@example.test');
    const mail = mailFrom('g1', 'ana@example.test', 'Ana Costa');
    await settle();
    expect(sender(mail.id)?.verified).toBe(true);
    emailCard('ana', 'Ana Costa', 'other@example.test', 2);
    expect(sender(mail.id)?.verified).toBe(false);
    expect(contactByIdentity(db, 'ana@example.test')?.verified).toBe(false);
  });
});

describe('chatLabel', () => {
  const party = (value: string, name: string | null, extra: Partial<RecordParty> = {}): RecordParty => ({
    ordinal: 0,
    role: 'sender',
    value,
    self: false,
    resource: false,
    observedName: null,
    contact: name === null ? null : { id: `c-${value}`, name, verified: true },
    ...extra,
  });
  const of = (parties: RecordParty[]): RecordContacts => ({ parties, contactOf: () => null, sharedOf: () => null });

  it('names an unnamed group by up to three first names and a count, as Search does', () => {
    const parties = [
      party('+1', 'Ana Costa'),
      party('+2', null, { observedName: 'Dev Patel' }),
      party('+3', '+3'),
      party('+4', 'Sam Lee'),
      party('+0', null, { self: true }),
    ];
    expect(chatLabel(of(parties), { kind: 'group', name: '' }, 'chat123')).toBe('Ana, Dev, +3 +1');
  });

  it('keeps the source label for a group with nobody else in it', () => {
    expect(chatLabel(of([party('+0', null, { self: true })]), { kind: 'group', name: '' }, 'chat123')).toBe('chat123');
  });

  it('keeps a group name its members gave it', () => {
    expect(chatLabel(of([party('+1', 'Ana Costa')]), { kind: 'group', name: 'Lisbon crew' }, 'Lisbon crew')).toBe(
      'Lisbon crew',
    );
  });

  it('keeps the source label when a direct chat has more than one other Contact or none', () => {
    expect(chatLabel(of([party('+1', 'Ana'), party('+2', 'Ben')]), { kind: 'direct', name: null }, '+1')).toBe('+1');
    expect(chatLabel(of([party('+1', null)]), { kind: 'direct', name: null }, '+1')).toBe('+1');
    expect(chatLabel(undefined, { kind: 'direct', name: null }, '+1')).toBe('+1');
  });

  it('reads nothing for a record the projection has not reached', () => {
    const db = open(':memory:');
    try {
      expect(contactsOfRecord(db, 'missing').parties).toEqual([]);
    } finally {
      db.close();
    }
  });
});

describe('mailSenderLabel', () => {
  const party = (value: string, extra: Partial<RecordParty> = {}): RecordParty => ({
    ordinal: 0,
    role: 'sender',
    value,
    self: false,
    resource: false,
    observedName: null,
    contact: null,
    ...extra,
  });
  const of = (parties: RecordParty[]): RecordContacts => ({
    parties,
    sharedOf: () => null,
    contactOf: (...texts) => {
      for (const text of texts) {
        const hit = parties.find((p) => p.value.toLowerCase() === text?.toLowerCase());
        if (hit?.contact) return hit.contact;
      }
      return null;
    },
  });

  it('reads the user as Me, as the reader does', () => {
    expect(
      mailSenderLabel(of([party('me@gmail.com', { self: true })]), { name: 'Marco', address: 'Me@Gmail.com' }),
    ).toBe('Me');
  });

  it('names a verified Contact over the name the message recorded', () => {
    const ana = party('ana@example.com', { contact: { id: 'c1', name: 'Ana Costa', verified: true } });
    expect(mailSenderLabel(of([ana]), { name: 'ana c.', address: 'ana@example.com' })).toBe('Ana Costa');
  });

  it('shows the address, never a name the sender wrote, when no verified Contact holds it', () => {
    const forged = party('ceo@evil.example', { contact: { id: 'c2', name: 'Ana Costa', verified: false } });
    expect(mailSenderLabel(of([forged]), { name: 'Ana Costa', address: 'ceo@evil.example' })).toBe('ceo@evil.example');
    expect(mailSenderLabel(undefined, { name: 'Bob Chen', address: 'bob@example.com' })).toBe('bob@example.com');
  });

  it('names no one for a message without a sender', () => {
    expect(mailSenderLabel(of([]), undefined)).toBeNull();
  });
});

describe('rowPerson', () => {
  const ana = { id: 'c-ana', name: 'Ana Costa', verified: true };
  const p = (role: string, value: string, extra: Partial<RecordParty> = {}): RecordParty => ({
    ordinal: 0,
    role,
    value,
    self: false,
    resource: false,
    observedName: null,
    contact: null,
    ...extra,
  });
  const of = (parties: RecordParty[]): RecordContacts => ({ parties, contactOf: () => null, sharedOf: () => null });

  it('leads mail with its sender, by a verified Contact with their photo', () => {
    const who = rowPerson(
      of([
        p('sender', 'ana@x.com', { contact: ana, avatarUri: 'file:///ana.jpg' }),
        p('to', 'me@x.com', { self: true }),
      ]),
    );
    expect(who).toEqual({
      kind: 'person',
      name: 'Ana Costa',
      to: false,
      more: 0,
      contact: { ...ana, avatarUri: 'file:///ana.jpg' },
      identity: 'ana@x.com',
    });
  });

  it('names a stranger by address and never gives them a photo or a written name', () => {
    const forged = { id: 'c-x', name: 'Ana Costa', verified: false };
    const who = rowPerson(
      of([
        p('sender', 'ceo@evil.example', { contact: forged, avatarUri: 'file:///ana.jpg', observedName: 'Ana Costa' }),
      ]),
    );
    expect(who).toMatchObject({ kind: 'person', name: 'ceo@evil.example', contact: { ...forged, avatarUri: null } });
  });

  it('names who the user wrote to, and how many more', () => {
    const who = rowPerson(
      of([
        p('sender', 'me@x.com', { self: true }),
        p('to', 'ana@x.com', { contact: ana }),
        p('cc', 'bob@x.com'),
        p('to', 'me@x.com', { self: true }),
      ]),
    );
    expect(who).toMatchObject({ kind: 'person', name: 'Ana Costa', to: true, more: 1 });
    expect(rowPerson(of([p('sender', 'me@x.com', { self: true })]))).toMatchObject({ kind: 'me', name: 'Me' });
  });

  // Value: protects=mail that records no sender never reads as mail the user sent "To" someone; fails_when=rowPerson falls through to the recipients branch without a sender; why_new=only mail with a sender was tested; seam=none
  it('names no one for mail that records no sender, never "To" its recipients', () => {
    expect(rowPerson(of([p('to', 'ana@x.com', { contact: ana }), p('to', 'me@x.com', { self: true })]))).toBeNull();
    expect(mailRowPerson(of([p('to', 'ana@x.com', { contact: ana })]), undefined)).toBeNull();
  });

  it('leads a direct chat with the other person, whoever wrote, and a group with its name and writer', () => {
    const chat = [p('sender', '+1', { self: true }), p('to', '+2', { contact: ana })];
    expect(rowPerson(of(chat), { chat: { kind: 'direct', name: null } })).toMatchObject({
      kind: 'person',
      name: 'Ana Costa',
      to: false,
    });
    const group = [p('sender', '+3'), p('to', '+2', { contact: ana }), p('to', '+1', { self: true })];
    expect(rowPerson(of(group), { chat: { kind: 'group', name: 'Lisbon crew' } })).toEqual({
      kind: 'group',
      name: 'Lisbon crew',
      to: false,
      more: 0,
      contact: null,
      identity: null,
      sender: '+3',
    });
  });

  // Value: protects=the sender card on a channel row in Standard (compact-inbox-density-and-controls D4): the writer's
  // Contact comes with the row, as a mail sender's does; fails_when=a group row drops the writer's Contact or its
  // shared holders, so Standard offers no setting for the writer; why_new=Standard has no attention facts to name
  // the writer's Contact; seam=none
  it("keeps a group writer's Contact, or the holders of a shared writer, for the sender card", () => {
    const pat = { id: 'c-pat', name: 'Patrick Scully', verified: true };
    expect(
      rowPerson(
        of([p('sender', 'U1', { contact: pat, avatarUri: 'file:///pat.jpg' }), p('to', 'U0', { self: true })]),
        {
          chat: { kind: 'group', name: '#band' },
        },
      ),
    ).toEqual({
      kind: 'group',
      name: '#band',
      to: false,
      more: 0,
      contact: null,
      identity: null,
      sender: 'Patrick Scully',
      senderContact: pat,
    });
    const shared = {
      label: 'Front desk',
      holders: [
        { id: 'c-a', name: 'A' },
        { id: 'c-b', name: 'B' },
      ],
    };
    const who = rowPerson(of([p('sender', 'desk@x.com', { shared })]), { chat: { kind: 'group', name: 'Desk' } });
    expect(who).toMatchObject({ sender: 'desk@x.com', senderShared: shared });
    expect(who).not.toHaveProperty('senderContact');
    // The user's own message names no Contact to set.
    expect(
      rowPerson(of([p('sender', 'U0', { self: true, contact: pat })]), { chat: { kind: 'group', name: '#band' } }),
    ).not.toHaveProperty('senderContact');
  });

  it('shows a number as People does and a WhatsApp linked id as a hidden number', () => {
    expect(rowPerson(of([p('sender', '+15085551234')]))).toMatchObject({
      name: '(508) 555-1234',
      identity: '+15085551234',
    });
    expect(rowPerson(of([p('sender', 'lid:99887766')]), { chat: { kind: 'direct', name: null } })).toMatchObject({
      name: 'Hidden number',
      identity: 'lid:99887766',
    });
    // A direct chat's own name can be a push name the sender set: an unverified person leads by number (D1).
    expect(rowPerson(of([p('sender', 'lid:99887766')]), { chat: { kind: 'direct', name: 'Carla' } })).toMatchObject({
      name: 'Hidden number',
      identity: 'lid:99887766',
    });
    expect(
      rowPerson(of([p('sender', '+15085551234', { contact: { id: 'c-m', name: 'Mom', verified: false } })]), {
        chat: { kind: 'direct', name: 'Mom' },
      }),
    ).toMatchObject({ name: '(508) 555-1234' });
    expect(
      rowPerson(of([p('sender', '+447700900123'), p('to', '+1', { self: true })]), {
        chat: { kind: 'group', name: 'Trip' },
      }),
    ).toMatchObject({ sender: '+447700900123' });
  });

  it('leads a calendar occurrence with its organizer, or Me', () => {
    expect(
      rowPerson(of([p('organizer', 'ana@x.com', { contact: ana }), p('attendee', 'me@x.com', { self: true })]), {
        calendar: true,
      }),
    ).toMatchObject({ name: 'Ana Costa' });
    expect(rowPerson(of([p('organizer', 'me@x.com', { self: true })]), { calendar: true })).toMatchObject({
      kind: 'me',
    });
    expect(rowPerson(of([p('attendee', 'ana@x.com')]), { calendar: true })).toBeNull();
  });

  it("falls back to a mail row's raw sender address before the Contact pass reaches it", () => {
    expect(rowPerson(undefined)).toBeNull();
    expect(mailRowPerson(undefined, { name: 'Ana Costa', address: 'ana@x.com' })).toEqual({
      kind: 'person',
      name: 'ana@x.com',
      to: false,
      more: 0,
      contact: null,
      identity: 'ana@x.com',
    });
    // The user's own address is the one thing known before that pass.
    expect(mailRowPerson(undefined, { name: null, address: 'Me@Gmail.com' }, new Set(['me@gmail.com']))).toMatchObject({
      kind: 'me',
      name: 'Me',
    });
  });
});
