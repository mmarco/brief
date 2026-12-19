import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { chatNativeRecord, chatRecordTarget } from './chatTargets';
import { conversationHref } from '../../shared/web/chat';
import { slackHarness, catalogEntry, slackMessage, party } from '../testing/slack';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('opens exact stored conversations and reply context across all three sources without changing existing Content URLs', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1') }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000002', threadTs: '1700000000.000001', from: party('U2') }),
  ]);
  const slack = h.record('message:C1:1700000000.000002');
  expect(chatRecordTarget(db, slack.id)).toEqual({
    conversation: { source: 'slack', accountId: h.account, nativeConversationId: 'C1' },
    messageId: slack.id,
    parentId: '1700000000.000001',
  });
  const im = seedRecord(db, 'imessage', 'root'),
    reply = seedRecord(db, 'imessage', 'reply');
  db.prepare("UPDATE imessage_messages SET reply_to_guid='root' WHERE record_id=?").run(reply.id);
  expect(chatRecordTarget(db, reply.id)).toMatchObject({
    conversation: { source: 'imessage', accountId: im.account_id, nativeConversationId: 'chat' },
    parentId: 'root',
  });
  const wa = seedRecord(db, 'whatsapp', 'quote');
  const target = chatRecordTarget(db, wa.id)!;
  expect(target.parentId).toBeNull();
  expect(target.whatsappQuote).toMatchObject({ recordId: wa.id, messageId: 'quote', accountId: wa.account_id });
  expect(chatNativeRecord(db, target.conversation, 'quote')).toBe(wa.id);
  expect(chatNativeRecord(db, target.conversation, 'missing')).toBeNull();
  expect(chatRecordTarget(db, seedRecord(db, 'gmail', 'mail').id)).toBeNull();
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(wa.account_id);
  expect(chatRecordTarget(db, wa.id)).toBeNull();
  expect(() => chatNativeRecord(db, target.conversation, 'quote')).toThrow('chat-account-removing');
});
it('encodes native IDs and message/discussion selections without treating them as another path or Search input', () => {
  const href = conversationHref(
    { source: 'imessage', accountId: 'account', nativeConversationId: 'chat/with #&? emoji 🗨' },
    'imessage:m/1',
    'root&2',
  );
  const url = new URL(href, 'https://brief.invalid');
  expect(decodeURIComponent(url.pathname.split('/').at(-1)!)).toBe('chat/with #&? emoji 🗨');
  expect(url.searchParams.get('source')).toBe('imessage');
  expect(url.searchParams.get('message')).toBe('imessage:m/1');
  expect(url.searchParams.get('parent')).toBe('root&2');
  expect(url.pathname).not.toContain('/search');
});

// unify-teams-shared-surfaces task 4.5: a link from before the change names the Microsoft key and the native message.
it('resolves a Teams link by its Microsoft key or its source account to the shared conversation', async () => {
  const { commitTeamsPage, teamsTestMessage, teamsRecordId } = await import('../testing/teams');
  const { teamsConversationLink } = await import('./chatTargets');
  const db = open(':memory:');
  try {
    const key = 'tenant:alex@example.org';
    const account = commitTeamsPage(db, key, {
      conversations: [{ id: 'design', kind: 'channel', teamId: 't', name: 'Design' }],
      messages: [teamsTestMessage('design', 'post', 1), teamsTestMessage('design', 'reply', 2, { parent: 'post' })],
    });
    const reply = teamsRecordId(db, key, 'design', 'reply');
    const conversation = { source: 'teams', accountId: account, nativeConversationId: 'design' };
    expect(teamsConversationLink(db, { accountId: key, nativeConversationId: 'design', message: 'reply' })).toEqual({
      conversation,
      messageId: reply,
      accountKey: key,
    });
    expect(teamsConversationLink(db, { accountId: account, nativeConversationId: 'design', message: reply })).toEqual({
      conversation,
      messageId: reply,
      accountKey: key,
    });
    expect(teamsConversationLink(db, { accountId: account, nativeConversationId: 'design', message: null })).toEqual({
      conversation,
      messageId: null,
      accountKey: key,
    });
    expect(
      teamsConversationLink(db, {
        accountId: 'tenant:other@example.org',
        nativeConversationId: 'design',
        message: null,
      }),
    ).toBeNull();
    expect(() => teamsConversationLink(db, { accountId: key, nativeConversationId: 'missing', message: null })).toThrow(
      'chat-conversation-missing',
    );
  } finally {
    db.close();
  }
});
