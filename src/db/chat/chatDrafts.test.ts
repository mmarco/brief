import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { discardChatDraft, getChatDraft, saveChatDraft } from './chatDrafts';
import { chatRecipientSuggestions, matchChatRecipients } from './chatRecipients';
import { setSourceEnabled } from '../source/sourceAccounts';
import { createChatWithFirstTurn, getChat } from '../ask/chats';
import { draftFileCleanupRows, hasDraftFileWork } from './chatDraftFiles';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('persists selected Slack mention IDs with the draft revision and invalidates edited spans', () => {
  const record = seedRecord(db, 'slack', 'mention-draft');
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D1','im','Ana',1)",
  ).run(record.account_id);
  const target = {
    source: 'slack' as const,
    accountId: record.account_id,
    nativeConversationId: 'D1',
    parentId: null,
    recipients: [],
  };
  const composition = { version: 1 as const, mentions: [{ start: 0, end: 4, userId: 'U1ANA', label: 'Ana' }] };
  const draft = saveChatDraft(db, { target, body: '@Ana hello', revision: 0, slackComposition: composition }, 1);
  expect(getChatDraft(db, draft.id)?.slackComposition).toEqual(composition);
  expect(() =>
    saveChatDraft(db, { id: draft.id, target, body: '@Ana stale', revision: 0, slackComposition: composition }, 2),
  ).toThrow('chat-draft-conflict');
  const edited = saveChatDraft(db, { id: draft.id, target, body: '@Anna hello', revision: draft.revision }, 3);
  expect(edited.slackComposition?.mentions).toEqual([]);
  discardChatDraft(db, edited.id, edited.revision);
  expect(db.prepare('SELECT count(*) n FROM chat_draft_slack_compositions').get()).toEqual({ n: 0 });
});
it('rejects an account-foreign selected mention while leaving the local draft unchanged', () => {
  const local = seedRecord(db, 'slack', 'local-mention', { accountKey: 'local-team' });
  const foreign = seedRecord(db, 'slack', 'foreign-mention', {
    accountKey: 'foreign-team',
    edit(p) {
      if (p.source !== 'slack' || p.type !== 'message') return;
      p.sender = { userId: 'U2BOB', value: 'slack:T0FIXTURE:U2BOB', name: 'Bob', bot: false };
      p.participants[0] = { role: 'sender', self: false, party: p.sender };
    },
  });
  expect(foreign.account_id).not.toBe(local.account_id);
  db.prepare(
    "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at) VALUES(?,'D1','im','Ana',1)",
  ).run(local.account_id);
  const target = {
    source: 'slack' as const,
    accountId: local.account_id,
    nativeConversationId: 'D1',
    parentId: null,
    recipients: [],
  };
  const draft = saveChatDraft(db, { target, body: 'plain', revision: 0 }, 1);
  expect(() =>
    saveChatDraft(
      db,
      {
        id: draft.id,
        target,
        body: '@Bob',
        revision: draft.revision,
        slackComposition: { version: 1, mentions: [{ start: 0, end: 4, userId: 'U2BOB', label: 'Bob' }] },
      },
      2,
    ),
  ).toThrow('slack-mention-unavailable');
  expect(getChatDraft(db, draft.id)).toMatchObject({ body: 'plain', revision: draft.revision });
});
it('rejects WhatsApp preparation aimed away from the persisted conversation during a draft save', () => {
  const record = seedRecord(db, 'whatsapp', 'wrong-target');
  const target = {
    source: 'whatsapp' as const,
    accountId: record.account_id,
    nativeConversationId: '14155552671@s.whatsapp.net',
    parentId: null,
    recipients: [],
  };
  expect(() =>
    saveChatDraft(
      db,
      {
        target,
        body: 'Hello',
        revision: 0,
        whatsappPreparation: {
          version: 1,
          recipientProofs: [],
          conversationJid: '14155552672@s.whatsapp.net',
          group: null,
          quote: null,
          mentions: [],
        },
      },
      1,
    ),
  ).toThrow('whatsapp-send-target-changed');
  expect(db.prepare('SELECT count(*) n FROM chat_drafts').get()).toEqual({ n: 0 });
});
it('finds pending private cleanup globally and for its owning account', () => {
  const record = seedRecord(db, 'imessage', 'cleanup');
  expect(hasDraftFileWork(db)).toBe(false);
  db.prepare('INSERT INTO chat_draft_file_cleanup(id,account_id,relative_path) VALUES(?,?,?)').run(
    'cleanup',
    record.account_id,
    `${record.account_id}/cleanup`,
  );
  expect(hasDraftFileWork(db)).toBe(true);
  expect(hasDraftFileWork(db, record.account_id)).toBe(true);
  expect(hasDraftFileWork(db, 'other')).toBe(false);
  expect(draftFileCleanupRows(db, '', record.account_id).map((row) => row.id)).toEqual(['cleanup']);
});
it('revision-checks pending local composition through resume and discard, retaining work on disabled accounts without source/Ask writes', () => {
  const record = seedRecord(db, 'imessage', 'm');
  const ask = createChatWithFirstTurn(db, { question: 'Question' }, 1);
  const before = getChat(db, ask.chatId),
    sourceBefore = db.prepare('SELECT * FROM imessage_messages').all();
  const recipients = chatRecipientSuggestions(db, 'imessage', record.account_id, '555');
  expect(recipients).toHaveLength(1);
  const target = {
    source: 'imessage' as const,
    accountId: record.account_id,
    nativeConversationId: null,
    parentId: null,
    recipients,
  };
  const draft = saveChatDraft(db, { target, body: 'Prepared locally', revision: 0 }, 2);
  expect(draft.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(draft.nativeConversationId).toBeNull();
  expect(matchChatRecipients(db, 'imessage', record.account_id, recipients)?.nativeConversationId).toBe('chat');
  expect(() => saveChatDraft(db, { id: draft.id, target, body: 'stale', revision: 0 }, 3)).toThrow(
    'chat-draft-conflict',
  );
  const saved = saveChatDraft(db, { id: draft.id, target, body: 'Latest', revision: 1 }, 3);
  setSourceEnabled(db, record.account_id, false);
  expect(getChatDraft(db, draft.id)?.body).toBe('Latest');
  expect(getChat(db, ask.chatId)).toEqual(before);
  expect(db.prepare('SELECT * FROM imessage_messages').all()).toEqual(sourceBefore);
  expect(() => discardChatDraft(db, draft.id, 1)).toThrow('chat-draft-conflict');
  discardChatDraft(db, draft.id, saved.revision);
  expect(getChatDraft(db, draft.id)).toBeNull();
  expect(() => saveChatDraft(db, { id: draft.id, target, body: 'late', revision: 2 }, 4)).toThrow('chat-draft-missing');
});
it('keeps conversation/reply drafts distinct, rejects unknown identities, self, mixed accounts, duplicates and deleting accounts', () => {
  const record = seedRecord(db, 'imessage', 'm');
  const recipients = chatRecipientSuggestions(db, 'imessage', record.account_id, '555');
  const target = {
    source: 'imessage' as const,
    accountId: record.account_id,
    nativeConversationId: 'chat',
    parentId: null,
    recipients: [],
  };
  const main = saveChatDraft(db, { target, body: 'Main', revision: 0 }, 1);
  const reply = saveChatDraft(db, { target: { ...target, parentId: 'm' }, body: 'Reply', revision: 0 }, 1);
  expect(main.id).not.toBe(reply.id);
  const pending = { ...target, nativeConversationId: null, recipients };
  expect(() =>
    saveChatDraft(
      db,
      { target: { ...pending, recipients: [...recipients, ...recipients] }, body: 'x', revision: 0 },
      1,
    ),
  ).toThrow('duplicate-chat-recipient');
  expect(() =>
    saveChatDraft(
      db,
      { target: { ...pending, recipients: [{ ...recipients[0]!, nativeId: '+15555559999' }] }, body: 'x', revision: 0 },
      1,
    ),
  ).toThrow('chat-recipient-unavailable');
  expect(() =>
    saveChatDraft(
      db,
      { target: { ...pending, recipients: [{ ...recipients[0]!, accountId: 'other' }] }, body: 'x', revision: 0 },
      1,
    ),
  ).toThrow('invalid-chat-recipients');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(record.account_id);
  expect(() => getChatDraft(db, main.id)).toThrow('chat-account-removing');
  expect(() => saveChatDraft(db, { id: main.id, target, body: 'x', revision: 1 }, 2)).toThrow('chat-account-removing');
});
