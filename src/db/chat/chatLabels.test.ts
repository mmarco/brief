import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { commitTeamsPage, teamsTestMessage } from '../testing/teams';
import { recordTeamsVerifiedEmail } from '../teams/teamsContacts';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, stepContactProjection, contactProjectionStatus } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { chatConversation, listChatConversations, readChatHistory } from './chatConversations';
import { mergeContacts, splitContactIdentity } from '../contacts/contactDecisions';
let db: Db;
beforeEach(async () => {
  db = open(':memory:');
  await stepContactProjection(db, 'US');
});
afterEach(() => db.close());
async function settle() {
  for (let i = 0; i < 40; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && !contactProjectionStatus(db).pending) break;
  }
}
const card = (key: string, name: string, value: string, revision = 1) =>
  seedRecord(db, 'apple-contacts', key, {
    revision,
    edit: (p) => {
      if (p.source === 'apple-contacts') {
        p.displayName = name;
        p.title = name;
        p.identifiers = [
          { kind: value.includes('@') ? 'email' : 'phone', label: 'home', value, normalizedValue: value },
        ];
      }
    },
  });
it('links a Teams direct header only after the member email is verified in this conversation', async () => {
  const key = 'tenant:me@example.org';
  const accountId = commitTeamsPage(db, key, {
    conversations: [{ id: 'dm', kind: 'direct', name: 'Avery Park', members: [{ id: 'other', name: 'Avery Park' }] }],
    messages: [teamsTestMessage('dm', 'first', 100)],
  });
  const ref = { source: 'teams' as const, accountId, nativeConversationId: 'dm' };
  card('avery', 'Avery Park', 'avery@example.org');
  await settle();
  expect(chatConversation(db, ref, 1).headingParticipants?.[0]?.contact).toBeFalsy();
  recordTeamsVerifiedEmail(db, key, 'dm', 'other', 'avery@example.org');
  await settle();
  expect(chatConversation(db, ref, 1).headingParticipants?.[0]).toMatchObject({
    text: 'Avery Park',
    contact: { name: 'Avery Park' },
  });
});

it('links verified Teams group members without needing a latest message', async () => {
  const key = 'tenant:me@example.org';
  const members = [
    { id: 'a', name: 'Avery Park' },
    { id: 'b', name: 'Sam Lee' },
  ];
  const accountId = commitTeamsPage(db, key, {
    conversations: [{ id: 'group', kind: 'group', name: 'Avery Park, Sam Lee', members }],
    messages: [],
  });
  card('avery', 'Avery Park', 'avery@example.org');
  recordTeamsVerifiedEmail(db, key, 'group', 'a', 'avery@example.org');
  await settle();
  const group = chatConversation(db, { source: 'teams', accountId, nativeConversationId: 'group' }, 1);
  expect(group.headingParticipants).toMatchObject([
    { text: 'Avery Park', contact: { name: 'Avery Park' } },
    { text: 'Sam Lee', contact: null },
  ]);
});

it('uses verified phone/email names before message projection, then outgoing counterpart evidence consistently across history windows and rename/merge/split', async () => {
  card('ana', 'Ana Costa', '+15555550100');
  card('email', 'Email Person', 'friend@example.test');
  await settle();
  const first = seedRecord(db, 'imessage', 'first'),
    ref = { source: 'imessage' as const, accountId: first.account_id, nativeConversationId: 'chat' };
  // Card publication precedes the message parties; this read never runs a provider directory.
  expect(chatConversation(db, ref, 1).label).toBe('Ana Costa');
  expect(chatConversation(db, ref, 1).headingParticipants?.[0]?.contact?.name).toBe('Ana Costa');
  const email = seedRecord(db, 'imessage', 'email', {
    edit: (p) => {
      if (p.source === 'imessage') {
        const handle = { handle: 'friend@example.test', kind: 'email' as const, value: 'friend@example.test' };
        p.chatKey = 'email';
        p.chat = { ...p.chat, identifier: handle.value, members: [handle] };
        p.participants = [
          { role: 'sender', self: true, handle: null },
          { role: 'to', self: false, handle },
        ];
        p.direction = 'outgoing';
      }
    },
  });
  expect(chatConversation(db, { ...ref, nativeConversationId: 'email' }, 1).label).toBe('Email Person');
  for (let i = 0; i < 55; i++)
    seedRecord(db, 'imessage', `older${i}`, {
      edit: (p) => {
        p.timestamp = i;
      },
    });
  await settle();
  const history = readChatHistory(db, { conversation: ref });
  expect(history.conversation.label).toBe('Ana Costa');
  expect(readChatHistory(db, { conversation: ref, cursor: history.olderCursor! }).conversation.label).toBe('Ana Costa');
  card('ana', 'Renamed Person', '+15555550100', 2);
  await settle();
  expect(chatConversation(db, ref, 1).label).toBe('Renamed Person');
  const of = (value: string) =>
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
  const merged = mergeContacts(db, of('+15555550100'), of('friend@example.test'), 3);
  expect(chatConversation(db, { ...ref, nativeConversationId: 'email' }, 1).label).toBe('Renamed Person');
  splitContactIdentity(db, merged, { kind: 'email', value: 'friend@example.test' }, 4);
  expect(chatConversation(db, { ...ref, nativeConversationId: 'email' }, 1).label).toBe('friend@example.test');
  const names = listChatConversations(db, {
    scope: { sources: ['imessage'], accountIds: [email.account_id] },
  }).items.map((c) => c.label);
  expect(names).toContain('Renamed Person');
});
it('keeps meaningful group names, resolves unnamed groups, and never verifies a sender-provided direct name', async () => {
  const direct = seedRecord(db, 'imessage', 'direct');
  await settle();
  const ref = { source: 'imessage' as const, accountId: direct.account_id, nativeConversationId: 'chat' };
  expect(chatConversation(db, ref, 1).label).toBe('+15555550100');
  expect(chatConversation(db, ref, 1).headingParticipants?.[0]?.identity).toBe('+15555550100');
  card('ana', 'Ana Costa', '+15555550100');
  await settle();
  seedRecord(db, 'imessage', 'group', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = 'group';
        p.chat = { ...p.chat, isGroup: true, name: 'Family weekend', identifier: 'group' };
      }
    },
  });
  await settle();
  expect(chatConversation(db, { ...ref, nativeConversationId: 'group' }, 1).label).toBe('Family weekend');
  expect(chatConversation(db, { ...ref, nativeConversationId: 'group' }, 1).headingParticipants).toBeUndefined();
  db.prepare("UPDATE imessage_chats SET display_name='' WHERE chat_guid='group'").run();
  expect(chatConversation(db, { ...ref, nativeConversationId: 'group' }, 1).label).toBe('Ana');
});
