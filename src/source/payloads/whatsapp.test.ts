import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateWhatsappPayload, whatsappNativeKey } from './whatsapp';
import { refusal, variant, type Edit } from './testing';

const ana = { jid: '14155552671@s.whatsapp.net', kind: 'phone', value: '+14155552671', name: 'Ana' };
const lid = { jid: '99887766@lid', kind: 'handle', value: 'lid:99887766', name: null };
const me = { jid: '14155552699@s.whatsapp.net', kind: 'phone', value: '+14155552699', name: null };

/** The acceptance fixture as an incoming group message with media, a quote and a reaction. */
const full = variant(fixturePayload('w1', 'whatsapp'), (d) => {
  d.chatKey = '120363000000000000@g.us';
  d.nativeKey = whatsappNativeKey(d.chatKey, 'w1');
  d.chat = { kind: 'group', name: 'Trip', members: [ana, lid, me] };
  d.participants = [
    { role: 'sender', self: false, party: lid },
    { role: 'to', self: false, party: ana },
    { role: 'to', self: true, party: me },
  ];
  d.quotedMessageId = 'w0';
  d.forwarded = true;
  d.editedAt = 150;
  d.attachments = [
    {
      key: 'media',
      mediaType: 'image',
      mimeType: 'image/jpeg',
      filename: null,
      size: 2048,
      caption: 'Look',
      downloadable: true,
      unavailableAt: null,
    },
  ];
  d.reactions = [{ emoji: '😂', sender: ana, self: false, createdAt: 200 }];
});
const check = (edit: Edit): string | null => refusal(() => validateWhatsappPayload(variant(full, edit)));

/** A message the sender deleted: parties and times stay, content goes (D89). */
const deleted: Edit = (d) => {
  d.deleted = { at: 300, reason: 'sender-deleted' };
  d.body = '';
  d.attachments = [];
  d.reactions = [];
  d.quotedMessageId = null;
};

describe('validateWhatsappPayload', () => {
  it('accepts the acceptance fixture, a group message with media and a deleted message', () => {
    expect(refusal(() => validateWhatsappPayload(variant(fixturePayload('w1', 'whatsapp'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
    expect(check(deleted)).toBeNull();
  });

  it('accepts an album link and an HD link in the message-id pattern (messaging-polish D2)', () => {
    expect(check((d) => (d.album = { key: '3A00000000000000AAAA' }))).toBeNull();
    expect(check((d) => (d.hdOf = { key: '3EB0C431C26A1916E07E' }))).toBeNull();
    expect(check((d) => (d.album = { key: 'A'.repeat(128) }))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['an album key with a space', (d) => (d.album = { key: 'bad key' }), 'invalid-whatsapp-link'],
    ['an album key under 4 characters', (d) => (d.album = { key: 'abc' }), 'invalid-whatsapp-link'],
    ['an album key over 128 characters', (d) => (d.album = { key: 'A'.repeat(129) }), 'invalid-whatsapp-link'],
    ['an album that is not an object', (d) => (d.album = '3A00000000000000AAAA'), 'invalid-object'],
    ['an album without a key', (d) => (d.album = {}), 'invalid-whatsapp-link'],
    ['an HD key with a colon', (d) => (d.hdOf = { key: 'id:3A00' }), 'invalid-whatsapp-link'],
    ['an HD link that is null', (d) => (d.hdOf = null), 'invalid-object'],
    [
      'a deleted message that keeps its album link',
      (d) => (deleted(d), (d.album = { key: '3A00000000000000AAAA' })),
      'whatsapp-deleted-carries-content',
    ],
  ])('an invalid key fails validation: %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });

  it.each<[string, Edit, string]>([
    ['an unknown direction', (d) => (d.direction = null), 'invalid-direction'],
    ['a message without a chat', (d) => (d.chatKey = ''), 'empty-key'],
    ['a message without an id', (d) => (d.messageId = 3), 'invalid-text'],
    [
      'a native key of another message',
      (d) => (d.nativeKey = whatsappNativeKey(d.chatKey, 'w2')),
      'whatsapp-native-key',
    ],
    ['a message without a date', (d) => (d.timestamp = null), 'invalid-date'],
    ['a chat that is not an object', (d) => (d.chat = []), 'invalid-object'],
    ['a chat of an unknown kind', (d) => (d.chat.kind = 'broadcast'), 'invalid-chat'],
    ['a chat whose name is not text', (d) => (d.chat.name = null), 'invalid-text'],
    ['chat members that are not a list', (d) => (d.chat.members = ana), 'invalid-list'],
    ['a member without a JID', (d) => (d.chat.members[0].jid = ''), 'empty-key'],
    ['a member that is an email', (d) => (d.chat.members[0].kind = 'email'), 'invalid-identifier'],
    ['a member without an identifier', (d) => delete d.chat.members[1].value, 'invalid-text'],
    ['a member whose name is not text', (d) => (d.chat.members[0].name = 1), 'invalid-text'],
    ['participants that are not a list', (d) => (d.participants = {}), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['lid:99887766']), 'invalid-object'],
    ['a participant in an unknown role', (d) => (d.participants[1].role = 'cc'), 'invalid-role'],
    [
      'a participant that does not say whether it is the user',
      (d) => (d.participants[0].self = 0),
      'invalid-participant',
    ],
    ['a participant whose party is not an object', (d) => (d.participants[0].party = 'lid'), 'invalid-object'],
    ['the user receiving an outgoing message', (d) => (d.direction = 'outgoing'), 'participant-direction'],
    [
      'the same person twice in one role',
      (d) => (d.participants[1] = { ...d.participants[0] }),
      'duplicate-participant',
    ],
    ['two senders', (d) => (d.participants[1].role = 'sender'), 'invalid-participants'],
    ['no participant who is the user', (d) => d.participants.pop(), 'invalid-participants'],
    ['a quote that is not text', (d) => (d.quotedMessageId = 1), 'invalid-text'],
    ['a forwarded flag that is not a boolean', (d) => (d.forwarded = null), 'invalid-forwarded'],
    ['an edit date that is not an integer', (d) => (d.editedAt = 1.5), 'invalid-date'],
    ['a deletion that is not an object', (d) => (d.deleted = true), 'invalid-object'],
    ['a deletion without a date', (d) => (deleted(d), (d.deleted.at = null)), 'invalid-date'],
    ['a deletion for an unknown reason', (d) => (deleted(d), (d.deleted.reason = 'expired')), 'invalid-deletion'],
    ['attachments that are not a list', (d) => (d.attachments = null), 'invalid-list'],
    ['reactions that are not a list', (d) => (d.reactions = null), 'invalid-list'],
    [
      'a deleted message that keeps its text',
      (d) => (deleted(d), (d.body = 'still here')),
      'whatsapp-deleted-carries-content',
    ],
    [
      'a deleted message that keeps its media',
      (d) => (deleted(d), (d.attachments = structuredClone(full.attachments))),
      'whatsapp-deleted-carries-content',
    ],
    [
      'a deleted message that keeps its quote',
      (d) => (deleted(d), (d.quotedMessageId = 'w0')),
      'whatsapp-deleted-carries-content',
    ],
    ['an attachment that is not an object', (d) => (d.attachments = ['media']), 'invalid-object'],
    ['an attachment without a key', (d) => (d.attachments[0].key = ''), 'empty-key'],
    ['two attachments with one key', (d) => d.attachments.push({ ...d.attachments[0] }), 'duplicate-attachment-key'],
    ['an attachment without a media type', (d) => (d.attachments[0].mediaType = ''), 'empty-key'],
    ['a caption that is not text', (d) => (d.attachments[0].caption = 5), 'invalid-text'],
    ['a negative size', (d) => (d.attachments[0].size = -5), 'invalid-attachment-size'],
    ['a downloadable flag that is not a boolean', (d) => delete d.attachments[0].downloadable, 'invalid-attachment'],
    ['an unavailable date that is not an integer', (d) => (d.attachments[0].unavailableAt = '2026'), 'invalid-date'],
    ['a reaction that is not an object', (d) => (d.reactions = ['😂']), 'invalid-object'],
    ['a reaction without an emoji', (d) => (d.reactions[0].emoji = ''), 'empty-key'],
    ['a reaction from a malformed party', (d) => (d.reactions[0].sender.kind = 'url'), 'invalid-identifier'],
    ['a reaction that does not say whether it is the user', (d) => (d.reactions[0].self = 'no'), 'invalid-reaction'],
    ['a reaction without a date', (d) => delete d.reactions[0].createdAt, 'invalid-date'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
