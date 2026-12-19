import { runWithSourceReadTrace } from '../../shared/node/sourceReadTrace';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validatePayload } from '../../source/contract';
import {
  readImsgChats,
  readImsgMessages,
  mapImessageSource,
  validateImsgChats,
  validateImsgMessages,
  sourceHandle,
  type ImsgSourceChat,
} from './source-mapper';

const GROUP = 'iMessage;+;chat123';
const chatRow = {
  id: 7,
  guid: GROUP,
  identifier: 'chat123',
  name: 'Family',
  service: 'iMessage',
  last_message_at: '2026-09-18T10:00:00.000Z',
  participants: ['+14155551234'],
  is_group: true,
};
const raw = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 101,
  chat_id: 7,
  guid: 'GUID-1',
  sender: '+14155551234',
  is_from_me: false,
  text: 'hello',
  created_at: '2026-09-18T10:00:00.123Z',
  attachments: [],
  reactions: [],
  chat_guid: GROUP,
  chat_identifier: 'chat123',
  chat_name: 'Family',
  participants: ['+14155551234', '(508) 555-1234', 'Bob@Example.com', '+12025550147(smsfp)', 'urn:biz:opaque'],
  is_group: true,
  ...over,
});
const chat = (): ImsgSourceChat => validateImsgChats({ chats: [chatRow] })[0]!;
const map = (over: Record<string, unknown> = {}) =>
  mapImessageSource(validateImsgMessages({ messages: [raw(over)] }, 7)[0]!, chat(), { region: 'US' });

describe('imsg row validation', () => {
  it('accepts the v0.8.1 shape and ignores unknown or Contacts-derived fields', () => {
    const [m] = validateImsgMessages(
      { messages: [raw({ sender_name: 'Anna from Contacts', balloon: 'x', is_reaction: false })] },
      7,
    );
    expect(m).not.toHaveProperty('sender_name');
    expect(JSON.stringify(map({ sender_name: 'Anna from Contacts' }))).not.toContain('Anna from Contacts');
    expect(validateImsgChats({ chats: [{ ...chatRow, contact_name: 'Someone' }] })[0]).not.toHaveProperty(
      'contact_name',
    );
  });
  it('rejects missing required fields, wrong chat, bad dates and wrong element types', () => {
    const bad: Array<[Record<string, unknown>, string]> = [
      [{ guid: undefined }, 'imessage-invalid-row'],
      [{ guid: '' }, 'imessage-invalid-row'],
      [{ chat_id: 8 }, 'imessage-wrong-chat'],
      [{ created_at: 'yesterday' }, 'imessage-invalid-date'],
      [{ created_at: undefined }, 'imessage-invalid-date'],
      [{ participants: [1] }, 'imessage-invalid-row'],
      [{ is_from_me: 'true' }, 'imessage-invalid-row'],
      [{ attachments: undefined }, 'imessage-invalid-row'],
      [{ attachments: [{ filename: 'x' }] }, 'imessage-invalid-row'],
      [
        { reactions: [{ id: 1, type: 'love', emoji: '❤️', sender: 'x', is_from_me: false, created_at: 'nope' }] },
        'imessage-invalid-date',
      ],
      [{ id: -1 }, 'imessage-invalid-row'],
    ];
    for (const [over, code] of bad)
      expect(() => validateImsgMessages({ messages: [raw(over)] }, 7), JSON.stringify(over)).toThrow(code);
    expect(() => validateImsgMessages({ nope: [] }, 7)).toThrow('imessage-invalid-row');
    expect(() => validateImsgChats({ chats: [{ ...chatRow, guid: '' }] })).toThrow('imessage-invalid-row');
    // An unparseable chat date does not fail the list; that chat is simply always read.
    expect(validateImsgChats({ chats: [{ ...chatRow, last_message_at: '' }] })[0]!.lastMessageAt).toBeNull();
  });
});

describe('mapImessageSource', () => {
  it('keeps raw and normalized handles for every member and the sender once', () => {
    const p = map();
    expect(p.chat.members).toEqual([
      { handle: '+14155551234', kind: 'phone', value: '+14155551234' },
      { handle: '(508) 555-1234', kind: 'phone', value: '+15085551234' },
      { handle: 'Bob@Example.com', kind: 'email', value: 'bob@example.com' },
      { handle: '+12025550147(smsfp)', kind: 'phone', value: '+12025550147' },
      { handle: 'urn:biz:opaque', kind: 'handle', value: 'urn:biz:opaque' },
    ]);
    expect(p.participants.filter((x) => x.role === 'sender')).toEqual([
      { role: 'sender', self: false, handle: { handle: '+14155551234', kind: 'phone', value: '+14155551234' } },
    ]);
    expect(p).toMatchObject({
      nativeKey: 'GUID-1',
      rowId: 101,
      chatKey: GROUP,
      direction: 'incoming',
      service: 'iMessage',
      context: 'personal',
      title: null,
      timestamp: Date.parse('2026-09-18T10:00:00.123Z'),
    });
    expect(() => validatePayload(p, 'imessage')).not.toThrow();
  });
  it('addresses an incoming group message to the user and every other member', () => {
    const p = map({ destination_caller_id: '+1 (650) 555-0100' });
    expect(p.participants).toEqual([
      { role: 'sender', self: false, handle: { handle: '+14155551234', kind: 'phone', value: '+14155551234' } },
      { role: 'to', self: true, handle: { handle: '+1 (650) 555-0100', kind: 'phone', value: '+16505550100' } },
      { role: 'to', self: false, handle: { handle: '(508) 555-1234', kind: 'phone', value: '+15085551234' } },
      { role: 'to', self: false, handle: { handle: 'Bob@Example.com', kind: 'email', value: 'bob@example.com' } },
      { role: 'to', self: false, handle: { handle: '+12025550147(smsfp)', kind: 'phone', value: '+12025550147' } },
      { role: 'to', self: false, handle: { handle: 'urn:biz:opaque', kind: 'handle', value: 'urn:biz:opaque' } },
    ]);
    expect(() => validatePayload(p, 'imessage')).not.toThrow();
  });
  it('makes the user the sender of an outgoing message, whatever the helper put in sender, and every member a recipient', () => {
    // The probe saw an outgoing row's sender as the receiving handle or the chat identifier.
    for (const sender of ['me@icloud.com', 'chat123', '+14155551234']) {
      const p = map({ is_from_me: true, sender, destination_caller_id: 'me@icloud.com' });
      expect(p).toMatchObject({ direction: 'outgoing', receivingHandle: 'me@icloud.com' });
      expect(p.participants[0]).toEqual({
        role: 'sender',
        self: true,
        handle: { handle: 'me@icloud.com', kind: 'email', value: 'me@icloud.com' },
      });
      expect(p.participants.slice(1).map((x) => [x.role, x.self, x.handle?.value])).toEqual([
        ['to', false, '+14155551234'],
        ['to', false, '+15085551234'],
        ['to', false, 'bob@example.com'],
        ['to', false, '+12025550147'],
        ['to', false, 'urn:biz:opaque'],
      ]);
      expect(() => validatePayload(p, 'imessage')).not.toThrow();
    }
  });
  it('keeps the user as a handle-less party when no receiving handle was reported, and never lists the user twice', () => {
    const one = { participants: ['+14155551234'], is_group: false, chat_identifier: '+14155551234' };
    expect(map({ ...one, is_from_me: true }).participants).toEqual([
      { role: 'sender', self: true, handle: null },
      { role: 'to', self: false, handle: { handle: '+14155551234', kind: 'phone', value: '+14155551234' } },
    ]);
    expect(map({ ...one }).participants).toEqual([
      { role: 'sender', self: false, handle: { handle: '+14155551234', kind: 'phone', value: '+14155551234' } },
      { role: 'to', self: true, handle: null },
    ]);
    // A member handle equal to the user's receiving handle is the user, once.
    const self = map({
      ...one,
      participants: ['+14155551234', 'me@icloud.com'],
      destination_caller_id: 'me@icloud.com',
    });
    expect(self.participants.filter((x) => x.handle?.value === 'me@icloud.com')).toEqual([
      { role: 'to', self: true, handle: { handle: 'me@icloud.com', kind: 'email', value: 'me@icloud.com' } },
    ]);
  });
  it('rejects participants that contradict the direction or name the user twice', () => {
    const p = map();
    const bad: Array<[unknown, string]> = [
      [p.participants.map((x) => (x.self ? { ...x, role: 'sender' } : x)), 'participant-direction'],
      [[...p.participants, { role: 'to', self: true, handle: null }], 'invalid-participants'],
      [p.participants.filter((x) => !x.self), 'invalid-participants'],
      [[...p.participants, p.participants[2]], 'duplicate-participant'],
      [[...p.participants, { role: 'cc', self: false, handle: p.participants[0]!.handle }], 'invalid-role'],
      [p.participants.map((x) => (x.self ? x : { ...x, handle: null })), 'invalid-participant'],
    ];
    for (const [participants, code] of bad)
      expect(() => validatePayload({ ...p, participants }, 'imessage'), code).toThrow(code);
    expect(() => validatePayload({ ...p, direction: 'outgoing' }, 'imessage')).toThrow('participant-direction');
  });
  it('stores an attachment-only message as source-empty without appending names to the body', () => {
    const attachment = {
      filename: '~/Library/Messages/Attachments/aa/01/X/IMG.heic',
      transfer_name: 'IMG.heic',
      uti: 'public.heic',
      mime_type: 'image/heic',
      total_bytes: 2048,
      is_sticker: false,
      original_path: '/Users/me/Library/Messages/Attachments/aa/01/X/IMG.heic',
      missing: false,
    };
    const p = map({
      text: '',
      attachments: [
        attachment,
        { ...attachment, filename: '~/Library/Messages/Attachments/aa/02/Y/IMG.heic' },
        { ...attachment, filename: '', original_path: '', missing: true },
      ],
    });
    expect(p).toMatchObject({ body: '', bodyStatus: 'source-empty' });
    expect(p.attachments.map((a) => a.transferName)).toEqual(['IMG.heic', 'IMG.heic', 'IMG.heic']);
    expect(new Set(p.attachments.map((a) => a.key)).size).toBe(3);
    expect(p.attachments[2]).toMatchObject({ key: 'ordinal:2', originalPath: null, missing: true });
    expect(() => validatePayload(p, 'imessage')).not.toThrow();
  });
  it('preserves Unicode line and paragraph separators in the body', () => {
    const text = 'line one line two end';
    expect(map({ text })).toMatchObject({ body: text, bodyStatus: 'ok' });
  });
  it('maps reactions with their direction and a null sender for the user', () => {
    const reactions = [
      {
        id: 900,
        type: 'love',
        emoji: '❤️',
        sender: 'bob@example.com',
        is_from_me: false,
        created_at: '2026-09-18T10:01:00.000Z',
      },
      {
        id: 901,
        type: 'like',
        emoji: '👍',
        sender: '+14155551234',
        is_from_me: true,
        created_at: '2026-09-18T10:02:00.000Z',
      },
    ];
    expect(map({ reactions }).reactions).toEqual([
      {
        rowId: 900,
        type: 'love',
        emoji: '❤️',
        sender: { handle: 'bob@example.com', kind: 'email', value: 'bob@example.com' },
        direction: 'incoming',
        createdAt: Date.parse('2026-09-18T10:01:00.000Z'),
      },
      {
        rowId: 901,
        type: 'like',
        emoji: '👍',
        sender: null,
        direction: 'outgoing',
        createdAt: Date.parse('2026-09-18T10:02:00.000Z'),
      },
    ]);
  });
  it('drops empty handles instead of storing a blank identifier', () => {
    expect(sourceHandle('  ', 'US')).toBeNull();
    expect(map({ sender: '' }).participants.some((x) => x.role === 'sender')).toBe(false);
  });
  it('has no path to the Address Book', () => {
    for (const file of ['source-mapper.ts', 'normalize.ts']) {
      const imports = readFileSync(resolve(__dirname, file), 'utf8')
        .split('\n')
        .filter((l) => /^import /.test(l))
        .join('\n');
      expect(imports).not.toMatch(/apple-contacts|entity-resolution|native/);
    }
  });
});

it('recovers a local reader only when the same helper response validates', async () => {
  const reads = new Set<string>();
  await runWithSourceReadTrace(reads, async () => {
    expect(() => readImsgChats({})).toThrowError(
      expect.objectContaining({ code: 'source-needs-update', recoveryOperation: 'imessage.chats' }),
    );
    expect(() => readImsgMessages({}, 7)).toThrowError(
      expect.objectContaining({ code: 'imessage-chat-unreadable', itemKey: '7' }),
    );
    readImsgMessages({ messages: [] }, 7);
    expect(reads.has('imessage.chats')).toBe(false);
    readImsgChats({ chats: [] });
    expect(reads.has('imessage.chats')).toBe(true);
  });
});
