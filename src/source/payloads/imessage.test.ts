import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateImessagePayload } from './imessage';
import { refusal, variant, type Edit } from './testing';

const anna = { handle: '+15555550100', kind: 'phone', value: '+15555550100' };
const bo = { handle: 'bo@example.test', kind: 'email', value: 'bo@example.test' };

/** The acceptance fixture as an incoming group message with an attachment and reactions. */
const full = variant(fixturePayload('g1', 'imessage'), (d) => {
  d.chat = { rowId: 2, identifier: 'chat42', name: 'Trip', isGroup: true, service: 'iMessage', members: [anna, bo] };
  d.participants = [
    { role: 'sender', self: false, handle: anna },
    { role: 'to', self: false, handle: bo },
    { role: 'to', self: true, handle: { handle: 'me@example.test', kind: 'email', value: 'me@example.test' } },
  ];
  d.receivingHandle = 'me@example.test';
  d.replyToGuid = 'guid-0';
  d.threadOriginatorGuid = 'guid-0';
  d.attachments = [
    {
      key: 'a1',
      filename: 'IMG_1.heic',
      transferName: 'IMG_1.heic',
      uti: 'public.heic',
      mimeType: 'image/heic',
      size: 1024,
      sticker: false,
      originalPath: '/Users/me/Library/Messages/Attachments/a1/IMG_1.heic',
      missing: false,
    },
  ];
  d.reactions = [
    { rowId: 9, type: 'love', emoji: '❤️', sender: bo, direction: 'incoming', createdAt: 200 },
    { rowId: 10, type: 'like', emoji: '👍', sender: null, direction: 'outgoing', createdAt: 300 },
  ];
});
const check = (edit: Edit): string | null => refusal(() => validateImessagePayload(variant(full, edit)));

describe('validateImessagePayload', () => {
  it('accepts the acceptance fixture and a group message with an attachment and reactions', () => {
    expect(refusal(() => validateImessagePayload(variant(fixturePayload('g1', 'imessage'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts an outgoing message, whose sender is the user', () => {
    const outgoing: Edit = (d) => {
      d.direction = 'outgoing';
      d.participants = [
        { role: 'sender', self: true, handle: null },
        { role: 'to', self: false, handle: anna },
      ];
    };
    expect(check(outgoing)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a negative row number', (d) => (d.rowId = -1), 'invalid-row-id'],
    ['a row number given as text', (d) => (d.rowId = '1'), 'invalid-row-id'],
    ['a message without a chat key', (d) => (d.chatKey = ''), 'empty-key'],
    ['a chat that is not an object', (d) => (d.chat = 'chat42'), 'invalid-object'],
    ['a chat with a fractional row number', (d) => (d.chat.rowId = 1.5), 'invalid-row-id'],
    ['a chat without an identifier', (d) => (d.chat.identifier = null), 'invalid-text'],
    ['a chat whose name is not text', (d) => (d.chat.name = 0), 'invalid-text'],
    ['a chat without a service', (d) => delete d.chat.service, 'invalid-text'],
    ['a chat that does not say whether it is a group', (d) => (d.chat.isGroup = 'yes'), 'invalid-chat'],
    ['chat members that are not a list', (d) => (d.chat.members = anna), 'invalid-list'],
    ['a member that is not an object', (d) => (d.chat.members = ['+15555550100']), 'invalid-object'],
    ['a member without a handle', (d) => (d.chat.members[0].handle = ''), 'empty-key'],
    ['a member of an unknown kind', (d) => (d.chat.members[0].kind = 'url'), 'invalid-identifier'],
    ['a member without an identifier', (d) => (d.chat.members[1].value = ''), 'empty-key'],
    ['an unknown direction', (d) => (d.direction = 'sideways'), 'invalid-direction'],
    ['participants that are not a list', (d) => (d.participants = null), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['+15555550100']), 'invalid-object'],
    ['a participant in an unknown role', (d) => (d.participants = [anna]), 'invalid-role'],
    ['a cc participant, which Messages never has', (d) => (d.participants[1].role = 'cc'), 'invalid-role'],
    [
      'a participant that does not say whether it is the user',
      (d) => delete d.participants[0].self,
      'invalid-participant',
    ],
    ['someone else without a handle', (d) => (d.participants[1].handle = null), 'invalid-participant'],
    [
      'a participant whose handle is malformed',
      (d) => (d.participants[1].handle = { handle: 'x' }),
      'invalid-identifier',
    ],
    ['the user receiving an outgoing message', (d) => (d.direction = 'outgoing'), 'participant-direction'],
    [
      'the same person twice in one role',
      (d) => (d.participants[1] = { ...d.participants[0] }),
      'duplicate-participant',
    ],
    ['two senders', (d) => (d.participants[1].role = 'sender'), 'invalid-participants'],
    ['no participant who is the user', (d) => d.participants.pop(), 'invalid-participants'],
    ['the user twice', (d) => d.participants.push({ role: 'to', self: true, handle: null }), 'invalid-participants'],
    ['a message without a service', (d) => (d.service = null), 'invalid-text'],
    ['a receiving handle that is not text', (d) => (d.receivingHandle = 1), 'invalid-text'],
    ['a reply target that is not text', (d) => (d.replyToGuid = {}), 'invalid-text'],
    ['a thread originator that is not text', (d) => (d.threadOriginatorGuid = false), 'invalid-text'],
    ['attachments that are not a list', (d) => (d.attachments = null), 'invalid-list'],
    ['an attachment that is not an object', (d) => (d.attachments = ['a1']), 'invalid-object'],
    ['an attachment without a key', (d) => (d.attachments[0].key = ''), 'empty-key'],
    ['two attachments with one key', (d) => d.attachments.push({ ...d.attachments[0] }), 'duplicate-attachment-key'],
    ['an attachment without a file name', (d) => (d.attachments[0].filename = null), 'invalid-text'],
    ['an attachment without a transfer name', (d) => delete d.attachments[0].transferName, 'invalid-text'],
    ['a type identifier that is not text', (d) => (d.attachments[0].uti = 1), 'invalid-text'],
    ['an original path that is not text', (d) => (d.attachments[0].originalPath = ['/']), 'invalid-text'],
    ['a negative size', (d) => (d.attachments[0].size = -1), 'invalid-attachment-size'],
    ['a sticker flag that is not a boolean', (d) => (d.attachments[0].sticker = 'no'), 'invalid-attachment'],
    ['a missing flag that is not a boolean', (d) => (d.attachments[0].missing = null), 'invalid-attachment'],
    ['reactions that are not a list', (d) => (d.reactions = {}), 'invalid-list'],
    ['a reaction that is not an object', (d) => (d.reactions = ['❤️']), 'invalid-object'],
    ['a reaction with a negative row number', (d) => (d.reactions[0].rowId = -2), 'invalid-row-id'],
    ['a reaction without a type', (d) => (d.reactions[0].type = null), 'invalid-text'],
    ['a reaction without an emoji', (d) => delete d.reactions[0].emoji, 'invalid-text'],
    ['a reaction from a malformed handle', (d) => (d.reactions[0].sender = {}), 'invalid-text'],
    ['a reaction in an unknown direction', (d) => (d.reactions[0].direction = 'up'), 'invalid-direction'],
    ['a reaction without a date', (d) => (d.reactions[1].createdAt = null), 'invalid-date'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
