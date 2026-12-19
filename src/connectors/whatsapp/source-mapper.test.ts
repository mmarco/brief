import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../source/contract';
import { bareJid, mapWhatsappMessage, partyIdentifier, rowKind, type WhatsappMapContext } from './source-mapper';
import type { WhatsappMessageRow, WhatsappReactionRow } from './rows';

const ME = '14155552699@s.whatsapp.net';
const ANA = '14155552671@s.whatsapp.net';
const BEN = '14155552672@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const NAMES: Record<string, string> = { [ANA]: 'Ana Silva', [BEN]: 'Ben' };

function row(over: Partial<WhatsappMessageRow>): WhatsappMessageRow {
  return {
    rowid: 1,
    chat_jid: ANA,
    chat_kind: 'dm',
    chat_name: 'Ana',
    msg_id: 'm1',
    sender_jid: ANA,
    sender_name: 'ana',
    ts: 1_700_000_000,
    from_me: 0,
    text: 'hello',
    quoted_msg_id: null,
    is_forwarded: 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: null,
    media_caption: null,
    filename: null,
    mime_type: null,
    downloadable: 0,
    file_length: null,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: 0,
    edited_ts: 0,
    is_poll: 0,
    ...over,
  };
}
function ctx(over: Partial<WhatsappMapContext> = {}): WhatsappMapContext {
  return {
    region: 'US',
    ownJid: ME,
    chatName: 'Ana',
    members: [],
    name: (jid) => NAMES[jid] ?? null,
    reactions: [],
    ...over,
  };
}
function map(r: WhatsappMessageRow, c: WhatsappMapContext = ctx()) {
  const p = mapWhatsappMessage(r, c);
  if (!p) throw new Error('not mapped');
  validatePayload(p, 'whatsapp');
  return p;
}

describe('what is imported', () => {
  it('imports direct and group chats only, and folds reactions', () => {
    expect(rowKind(row({}))).toBe('message');
    expect(rowKind(row({ chat_kind: 'group' }))).toBe('message');
    for (const kind of ['newsletter', 'broadcast', 'unknown', null])
      expect(rowKind(row({ chat_kind: kind }))).toBe('skip');
    expect(rowKind(row({ is_poll: 1 }))).toBe('skip');
    expect(rowKind(row({ media_type: 'location' }))).toBe('skip');
    expect(rowKind(row({ media_type: 'live_location' }))).toBe('skip');
    expect(rowKind(row({ reaction_to_id: 'm0', reaction_emoji: '👍' }))).toBe('reaction');
  });
});

describe('parties', () => {
  it('maps a phone JID to E.164 and an unresolved LID to a handle, never a phone', () => {
    expect(partyIdentifier(ANA, 'US')).toEqual({ kind: 'phone', value: '+14155552671' });
    expect(partyIdentifier('4915112345678@s.whatsapp.net', 'US')).toEqual({ kind: 'phone', value: '+4915112345678' });
    expect(partyIdentifier('123456789012345@lid', 'US')).toEqual({ kind: 'handle', value: 'lid:123456789012345' });
    expect(partyIdentifier(GROUP, 'US')).toBeNull();
    expect(bareJid('14155552671:12@s.whatsapp.net')).toBe(ANA);
  });

  it("maps WhatsApp's legacy Brazilian JID to the current 9-digit phone", () => {
    expect(partyIdentifier('554499098085@s.whatsapp.net', 'US')).toEqual({ kind: 'phone', value: '+5544999098085' });
  });
});

describe('mapWhatsappMessage', () => {
  it('an incoming direct message: sender, the user as recipient, observed name', () => {
    const p = map(row({}));
    expect(p.nativeKey).toBe(JSON.stringify([ANA, 'm1']));
    expect(p.timestamp).toBe(1_700_000_000_000);
    expect(p.context).toBe('personal');
    expect(p.direction).toBe('incoming');
    expect(p.participants).toEqual([
      { role: 'sender', self: false, party: { jid: ANA, kind: 'phone', value: '+14155552671', name: 'Ana Silva' } },
      { role: 'to', self: true, party: { jid: ME, kind: 'phone', value: '+14155552699', name: null } },
    ]);
    expect(p.chat).toEqual({
      kind: 'direct',
      name: 'Ana',
      members: [{ jid: ANA, kind: 'phone', value: '+14155552671', name: 'Ana Silva' }],
    });
    expect(p.body).toBe('hello');
    expect(p.bodyStatus).toBe('ok');
  });

  it('an outgoing message from the phone names the user as sender, never a counterpart', () => {
    const p = map(row({ from_me: 1, sender_jid: ME, sender_name: 'me' }));
    expect(p.direction).toBe('outgoing');
    expect(p.participants[0]).toMatchObject({ role: 'sender', self: true });
    expect(p.participants.slice(1).every((x) => x.role === 'to' && !x.self)).toBe(true);
  });

  it('a group chat message with a quoted reply: sender once, the user and the other members as recipients', () => {
    const p = map(
      row({ chat_jid: GROUP, chat_kind: 'group', chat_name: 'Family', sender_jid: ANA, quoted_msg_id: 'q1' }),
      ctx({ chatName: 'Family', members: [ANA, BEN, ME, '99999@lid'] }),
    );
    expect(p.chat.kind).toBe('group');
    expect(p.quotedMessageId).toBe('q1');
    expect(p.participants.map((x) => `${x.role}:${x.self ? 'me' : x.party.value}`)).toEqual([
      'sender:+14155552671',
      'to:me',
      'to:+14155552672',
      'to:lid:99999',
    ]);
  });

  // Value: protects=a WhatsApp Web sender matches a Contact and reads by name or number in the Inbox;
  // fails_when=a linked id whose number the page knows stays a `lid:` handle ("Hidden number"), the party loses the
  // linked id that the page names it by, or 1 person shows twice in a group;
  // why_new=owner report of 2026-12-08: every direct chat of a browser import read "Hidden number"; seam=none
  it('a linked id whose number the source knows is that phone, and keeps the linked id as its JID', () => {
    const LID = '777000111222333@lid';
    const phone = (jid: string): string | null =>
      jid === LID ? '14155552673@s.whatsapp.net' : jid === '555@lid' ? ANA : null;
    const dm = map(row({ chat_jid: LID, sender_jid: LID, sender_name: 'Cy' }), ctx({ chatName: 'Cy', phone }));
    expect(dm.chatKey).toBe(LID);
    expect(dm.participants[0]).toMatchObject({
      role: 'sender',
      self: false,
      party: { jid: LID, kind: 'phone', value: '+14155552673' },
    });
    expect(dm.chat.members.map((m) => m.value)).toEqual(['+14155552673']);
    // A group: the known linked id is a phone, the unknown one stays a handle, and the same person is listed once.
    const group = map(
      row({ chat_jid: GROUP, chat_kind: 'group', chat_name: 'Family', sender_jid: LID }),
      ctx({ chatName: 'Family', members: [LID, ANA, '555@lid', '99999@lid', ME], phone }),
    );
    expect(group.participants.map((x) => `${x.role}:${x.self ? 'me' : x.party.value}`)).toEqual([
      'sender:+14155552673',
      'to:me',
      'to:+14155552671',
      'to:lid:99999',
    ]);
    // Without the lookup nothing changes.
    expect(map(row({ chat_jid: LID, sender_jid: LID })).participants[0]!.party.value).toBe('lid:777000111222333');
  });

  it('a media message keeps its caption as the body; a voice note without one is source-empty, never "[Audio]"', () => {
    const photo = map(
      row({
        text: 'at the beach',
        media_type: 'image',
        media_caption: 'at the beach',
        mime_type: 'image/jpeg',
        file_length: 1234,
        downloadable: 1,
      }),
    );
    expect(photo.body).toBe('at the beach');
    expect(photo.attachments).toEqual([
      {
        key: 'media',
        mediaType: 'image',
        mimeType: 'image/jpeg',
        filename: null,
        size: 1234,
        caption: 'at the beach',
        downloadable: true,
        unavailableAt: null,
      },
    ]);
    const voice = map(row({ text: '[Audio]', media_type: 'audio', media_caption: '', mime_type: 'audio/ogg' }));
    expect(voice.body).toBe('');
    expect(voice.bodyStatus).toBe('source-empty');
  });

  it('treats a zero file length from the helper as unknown', () => {
    const media = map(row({ media_type: 'image', file_length: 0, downloadable: 1 }));
    expect(media.attachments[0]?.size).toBeNull();
  });

  it('mapper writes payload.album', () => {
    const member = map(row({ media_type: 'image', album_key: '3A00000000000000AAAA' }));
    expect(member.album).toEqual({ key: '3A00000000000000AAAA' });
    expect(member).not.toHaveProperty('hdOf');
    const hd = map(row({ media_type: 'image', hd_of_key: '3A00000000000000BBB1' }));
    expect(hd.hdOf).toEqual({ key: '3A00000000000000BBB1' });
    expect(hd).not.toHaveProperty('album');
    // No link: no field at all, so the payload of an earlier import keeps its fingerprint.
    for (const r of [row({ media_type: 'image' }), row({ media_type: 'image', album_key: null, hd_of_key: null })]) {
      const single = map(r);
      expect(single).not.toHaveProperty('album');
      expect(single).not.toHaveProperty('hdOf');
    }
    // A deleted message carries no content, and no link either (D89).
    const gone = map(
      row({
        media_type: 'image',
        album_key: '3A00000000000000AAAA',
        deleted_at: 5,
        deletion_reason: 'whatsapp-revoke',
      }),
    );
    expect(gone).not.toHaveProperty('album');
  });

  it('a row with no payload is kept with a failed body', () => {
    expect(map(row({ text: null })).bodyStatus).toBe('failed');
  });

  it('forwarded and edited marks', () => {
    const p = map(row({ is_forwarded: 1, edited: 1, edited_ts: 1_700_000_100, text: 'fixed' }));
    expect(p.forwarded).toBe(true);
    expect(p.editedAt).toBe(1_700_000_100_000);
  });

  it('a tombstone keeps parties and times and drops every content field', () => {
    const p = map(
      row({
        text: 'secret',
        media_type: 'image',
        media_caption: 'secret',
        quoted_msg_id: 'q',
        deleted_at: 1_700_000_050,
        deletion_reason: 'whatsapp-revoke',
      }),
      ctx({
        reactions: [{ msg_id: 'r', reaction_to_id: 'm1', sender_jid: BEN, from_me: 0, emoji: '❤️', ts: 1, rowid: 9 }],
      }),
    );
    expect(p).toMatchObject({
      body: '',
      bodyStatus: 'source-empty',
      quotedMessageId: null,
      attachments: [],
      reactions: [],
      deleted: { at: 1_700_000_050_000, reason: 'sender-deleted' },
    });
    expect(JSON.stringify(p)).not.toContain('secret');
    expect(p.participants).toHaveLength(2);
    expect(map(row({ deleted_at: 5, deletion_reason: 'whatsapp-delete-for-me' })).deleted?.reason).toBe(
      'deleted-for-me',
    );
  });

  it("folds reactions: a sender's latest wins, an empty emoji removes, the user's own is self", () => {
    const reactions: WhatsappReactionRow[] = [
      { msg_id: 'r1', reaction_to_id: 'm1', sender_jid: ANA, from_me: 0, emoji: '👍', ts: 10, rowid: 1 },
      { msg_id: 'r2', reaction_to_id: 'm1', sender_jid: BEN, from_me: 0, emoji: '😂', ts: 11, rowid: 2 },
      { msg_id: 'r3', reaction_to_id: 'm1', sender_jid: ANA, from_me: 0, emoji: '', ts: 12, rowid: 3 },
      { msg_id: 'r4', reaction_to_id: 'm1', sender_jid: ME, from_me: 1, emoji: '❤️', ts: 13, rowid: 4 },
      { msg_id: 'r5', reaction_to_id: 'other', sender_jid: BEN, from_me: 0, emoji: '🔥', ts: 14, rowid: 5 },
    ];
    const p = map(row({}), ctx({ reactions }));
    expect(p.reactions.map((r) => [r.emoji, r.self, r.sender.value])).toEqual([
      ['😂', false, '+14155552672'],
      ['❤️', true, '+14155552699'],
    ]);
  });

  it('refuses rows that are not messages', () => {
    expect(mapWhatsappMessage(row({ chat_kind: 'newsletter' }), ctx())).toBeNull();
    expect(mapWhatsappMessage(row({ reaction_to_id: 'x' }), ctx())).toBeNull();
  });

  it('keeps U+2028 and U+2029 in the body', () => {
    expect(map(row({ text: 'a b c' })).body).toBe('a b c');
  });
});

describe('the whatsapp payload contract', () => {
  const good = map(row({}));
  it.each([
    ['a native key that is not [chat, message]', { nativeKey: 'm1' }],
    ['a deleted message that still carries text', { deleted: { at: 1, reason: 'sender-deleted' } }],
    ['an unknown deletion reason', { body: '', deleted: { at: 1, reason: 'vanished' } }],
    ['no timestamp', { timestamp: null }],
    ['the user twice', { participants: [...good.participants, good.participants[1]] }],
    ['an outgoing message whose user is a recipient', { direction: 'outgoing' }],
    [
      'a party that is an email',
      { chat: { ...good.chat, members: [{ jid: 'x', kind: 'email', value: 'a@b', name: null }] } },
    ],
  ])('refuses %s', (_label, fields) => {
    expect(() => validatePayload({ ...good, ...fields }, 'whatsapp')).toThrow();
  });
});
