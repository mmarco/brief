import { describe, expect, it } from 'vitest';
import type { RetrievalMetadata, RetrievalRead } from '../../shared/web/sourceRetrieval';
import type { ConversationParty } from '../../shared/web/types';
import {
  CONVERSATION_EXCERPT_CHARS,
  conversationEvent,
  conversationExcerpt,
  conversationSender,
  conversationThread,
} from './contactConversation';

const read = (metadata: RetrievalMetadata, body = ''): RetrievalRead => ({
  recordId: `${metadata.source}:x`,
  accountId: 'a',
  source: metadata.source,
  revision: 1,
  context: 'personal',
  timestamp: 1,
  title: null,
  body,
  bodyFormat: 'text',
  preview: '',
  bodyStatus: 'ok',
  metadata,
});
const party = (role: string, value: string, o: Partial<ConversationParty> = {}): ConversationParty => ({
  role,
  kind: value.includes('@') ? 'email' : 'phone',
  value,
  self: false,
  resource: false,
  matchCount: 1,
  matchedHere: false,
  name: null,
  ...o,
});
const time = (instant: number | null) => ({ instant, date: null, timeZone: null });
const ana = party('sender', '+14155550142', { matchedHere: true, name: 'Ana Ribeiro' });

describe('conversationSender', () => {
  it('trusts an outgoing iMessage direction over its unreliable sender party', () => {
    const m: RetrievalMetadata = {
      source: 'imessage',
      chatKey: 'c',
      chatName: '',
      chatIdentifier: '+14155550142',
      direction: 'outgoing',
      participants: [],
    };
    // imsg reports the counterpart as the sender of an outgoing row.
    expect(conversationSender(read(m), [ana, party('to', 'me', { self: true })])).toEqual({
      kind: 'self',
      name: null,
      identity: null,
    });
    expect(conversationSender(read({ ...m, direction: 'incoming' }), [ana])).toEqual({
      kind: 'contact',
      name: 'Ana Ribeiro',
      identity: '+14155550142',
    });
  });

  it('places a third person in a WhatsApp group as someone else, by their Contact name', () => {
    const m: RetrievalMetadata = {
      source: 'whatsapp',
      chatKey: 'g',
      chatName: 'Studio move',
      chatKind: 'group',
      direction: 'incoming',
      deleted: false,
      participants: [],
    };
    const luis = party('sender', '+14155550177', { name: 'Luis Ferreira' });
    expect(conversationSender(read(m), [luis, party('to', '+14155550142', { matchedHere: true })])).toEqual({
      kind: 'other',
      name: 'Luis Ferreira',
      identity: '+14155550177',
    });
    expect(conversationSender(read(m), [party('sender', '+14155550188', { matchCount: 0 })])).toEqual({
      kind: 'other',
      name: '+14155550188',
      identity: '+14155550188',
    });
  });

  it('reads mail by its sender party: self, this Contact (any of its addresses), or someone else', () => {
    const m: RetrievalMetadata = { source: 'gmail', threadKey: 't', labels: [], participants: [] };
    expect(
      conversationSender(read(m), [
        party('sender', 'me@example.test', { self: true }),
        party('to', 'ana@studio.test', { matchedHere: true }),
      ]).kind,
    ).toBe('self');
    expect(
      conversationSender(read(m), [
        party('sender', 'ana.personal@example.test', { matchedHere: true, name: 'Ana Ribeiro' }),
      ]),
    ).toEqual({ kind: 'contact', name: 'Ana Ribeiro', identity: 'ana.personal@example.test' });
    expect(conversationSender(read(m), [party('to', 'ana@studio.test', { matchedHere: true })]).kind).toBe('none');
  });

  it('gives events, notes and cards no sender', () => {
    const m: RetrievalMetadata = { source: 'apple-notes', folder: null, createdAt: null, modifiedAt: null };
    expect(conversationSender(read(m), [ana]).kind).toBe('none');
  });
});

describe('conversationThread', () => {
  it('counts the user and calls an iMessage chat of three a group', () => {
    const m: RetrievalMetadata = {
      source: 'imessage',
      chatKey: 'c',
      chatName: 'Dinner',
      chatIdentifier: 'chat1',
      direction: 'incoming',
      participants: [],
    };
    expect(conversationThread(read(m), [ana, party('to', 'me', { self: true })])).toEqual({
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
      name: 'Dinner',
      kind: 'direct',
      memberCount: 2,
    });
    expect(conversationThread(read(m), [ana, party('to', '+14155550177'), party('to', 'me', { self: true })])).toEqual({
      key: expect.stringMatching(/^[0-9a-f]{16}$/),
      name: 'Dinner',
      kind: 'group',
      memberCount: 3,
    });
    expect(
      conversationThread(read({ source: 'gmail', threadKey: null, labels: [], participants: [] }), [ana]),
    ).toBeNull();
  });
});

describe('conversationEvent', () => {
  const google: RetrievalMetadata = {
    source: 'google-calendar',
    seriesKey: null,
    calendar: 'primary',
    location: null,
    participants: [],
    start: time(1000),
    end: time(2000),
    allDay: false,
    cancelled: false,
  };
  it('names the organizer and counts the other attendees, never resources', () => {
    const parties = [
      party('organizer', 'ana@studio.test', { matchedHere: true, name: 'Ana Ribeiro' }),
      party('attendee', 'ana@studio.test', { matchedHere: true }),
      party('attendee', 'me@example.test', { self: true }),
      party('attendee', 'luis@studio.test'),
      party('attendee', 'mei@hartwell.test'),
      party('attendee', 'kai@hartwell.test'),
      party('attendee', 'lee@hartwell.test'),
      party('attendee', 'room-4b@resource.test', { resource: true }),
    ];
    expect(conversationEvent(read(google), parties)).toEqual({
      start: 1000,
      end: 2000,
      allDay: false,
      canceled: false,
      removed: false,
      organizer: { kind: 'contact', name: 'Ana Ribeiro', identity: 'ana@studio.test' },
      selfAttends: true,
      others: 4,
    });
  });
  it('reports canceled and removed occurrences', () => {
    expect(conversationEvent(read({ ...google, cancelled: true }), [])?.canceled).toBe(true);
    const apple: RetrievalMetadata = {
      source: 'apple-calendar',
      seriesKey: null,
      calendar: 'Home',
      location: null,
      participants: [],
      start: time(null),
      end: time(null),
      allDay: true,
      floating: false,
      cancelled: false,
      removed: true,
    };
    expect(conversationEvent(read(apple), [party('creator', 'me@example.test', { self: true })])).toMatchObject({
      allDay: true,
      removed: true,
      organizer: { kind: 'self' },
    });
  });
});

describe('conversationExcerpt', () => {
  it('keeps short bodies whole and cuts long ones at the limit without splitting a surrogate pair', () => {
    expect(conversationExcerpt('short')).toEqual({ excerpt: 'short', excerptTruncated: false });
    const long = 'a'.repeat(CONVERSATION_EXCERPT_CHARS - 1) + '😀' + 'b';
    const cut = conversationExcerpt(long);
    expect(cut.excerptTruncated).toBe(true);
    expect(cut.excerpt).toBe('a'.repeat(CONVERSATION_EXCERPT_CHARS - 1));
  });
});
