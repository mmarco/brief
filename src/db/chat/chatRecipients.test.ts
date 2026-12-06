import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { chatRecipientSuggestions, matchChatRecipients, requireKnownChatRecipient } from './chatRecipients';
import { slackHarness, catalogEntry, party, slackMessage, ME } from '../testing/slack';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('suggests only account-native, non-self known identities for all three sources, without lookup side effects', () => {
  const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
  h.send([
    slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1', 'ana'), to: [ME] }),
  ]);
  const slack = chatRecipientSuggestions(db, 'slack', h.account, 'ana');
  expect(slack[0]?.nativeId).toBe('U1');
  expect(slack[0]?.label).toBe('ana');
  expect(chatRecipientSuggestions(db, 'slack', h.account, 'U0ME')).toEqual([]);
  expect(chatRecipientSuggestions(db, 'slack', h.account, 'Ana', ['U1'])).toEqual([]);
  expect(matchChatRecipients(db, 'slack', h.account, slack)?.nativeConversationId).toBe('D1');
  const w = seedRecord(db, 'whatsapp', 'w');
  const whats = chatRecipientSuggestions(db, 'whatsapp', w.account_id, 'Ana');
  expect(whats[0]?.nativeId).toBe('14155552671@s.whatsapp.net');
  expect(chatRecipientSuggestions(db, 'whatsapp', w.account_id, '52699')).toEqual([]);
  expect(matchChatRecipients(db, 'whatsapp', w.account_id, whats)?.nativeConversationId).toBe(
    '14155552671@s.whatsapp.net',
  );
  db.prepare("INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES(?,'family@g.us','group','Family')").run(
    w.account_id,
  );
  db.prepare(
    "INSERT INTO whatsapp_chat_members(account_id,chat_jid,ordinal,jid,kind,value,name) VALUES(?,'family@g.us',0,?,'phone',?,'Ana')",
  ).run(w.account_id, whats[0]!.nativeId, '+14155552671');
  db.prepare(
    "INSERT INTO whatsapp_chat_members(account_id,chat_jid,ordinal,jid,kind,value,name) VALUES(?,'family@g.us',1,'14155552672@s.whatsapp.net','phone','+14155552672','Ben')",
  ).run(w.account_id);
  const ben = chatRecipientSuggestions(db, 'whatsapp', w.account_id, 'Ben');
  expect(ben).toHaveLength(1);
  expect(matchChatRecipients(db, 'whatsapp', w.account_id, [whats[0]!, ben[0]!])).toBeNull();
  const i = seedRecord(db, 'imessage', 'i');
  expect(chatRecipientSuggestions(db, 'imessage', i.account_id, '555')).toHaveLength(1);
  expect(chatRecipientSuggestions(db, 'imessage', i.account_id, 'unknown')).toEqual([]);
  expect(() => requireKnownChatRecipient(db, { ...slack[0]!, accountId: w.account_id })).toThrow();
  expect(db.prepare('SELECT count(*) FROM chat_drafts').pluck().get()).toBe(0);
});
it('refuses supersets and ambiguous exact conversations; native identities remain distinct regardless of Contact labels', () => {
  const one = seedRecord(db, 'imessage', 'one');
  const people = chatRecipientSuggestions(db, 'imessage', one.account_id, '555');
  seedRecord(db, 'imessage', 'group', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = 'group';
        p.chat.isGroup = true;
        p.chat.members.push({ handle: '+15555550200', kind: 'phone', value: '+15555550200' });
      }
    },
  });
  expect(matchChatRecipients(db, 'imessage', one.account_id, people)?.nativeConversationId).toBe('chat');
  db.prepare("DELETE FROM imessage_chats WHERE chat_guid='chat'").run();
  expect(matchChatRecipients(db, 'imessage', one.account_id, people)).toBeNull();
  seedRecord(db, 'imessage', 'a', {
    edit: (p) => {
      if (p.source === 'imessage') p.chatKey = 'a';
    },
  });
  seedRecord(db, 'imessage', 'b', {
    edit: (p) => {
      if (p.source === 'imessage') p.chatKey = 'b';
    },
  });
  expect(matchChatRecipients(db, 'imessage', one.account_id, people)).toBeNull();
  expect(() => matchChatRecipients(db, 'imessage', one.account_id, [...people, ...people])).toThrow(
    'invalid-chat-recipients',
  );
  const second = seedRecord(db, 'imessage', 'second-account', { accountKey: 'second' });
  expect(() => matchChatRecipients(db, 'imessage', second.account_id, people)).toThrow('invalid-chat-account');
});
it('finds a current Contact name while preserving both of that Contact’s known native identities', () => {
  const r = seedRecord(db, 'imessage', 'one');
  seedRecord(db, 'imessage', 'two', {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = 'email-chat';
        p.chat.members = [{ handle: 'ana@example.test', kind: 'email', value: 'ana@example.test' }];
        p.participants = [{ role: 'sender', self: false, handle: p.chat.members[0]! }];
      }
    },
  });
  db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('ana','Ana Renamed',1,1)").run();
  db.prepare(
    "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at) VALUES('phone','+15555550100','ana',1,1),('email','ana@example.test','ana',1,1)",
  ).run();
  const suggestions = chatRecipientSuggestions(db, 'imessage', r.account_id, 'Renamed');
  expect(suggestions.map((s) => s.nativeId).sort()).toEqual(['+15555550100', 'ana@example.test']);
  expect(suggestions.every((s) => s.contactId === 'ana')).toBe(true);
});
it('revalidates exact Reader witnesses without trusting renderer labels or stale native rows', async () => {
  const { prepareChatDraftRecipients, validateChatDraftRecipientProof } = await import('./chatRecipients');
  for (const source of ['slack', 'whatsapp', 'imessage'] as const) {
    let account: string;
    if (source === 'slack') {
      const h = slackHarness([catalogEntry('D1', 'im', { dmUserId: 'U1' })], db);
      h.send([
        slackMessage({ conversation: 'D1', kind: 'im', ts: '1700000000.000001', from: party('U1', 'Ana'), to: [ME] }),
      ]);
      account = h.account;
    } else account = seedRecord(db, source, source).account_id;
    const recipient = chatRecipientSuggestions(db, source, account, source === 'imessage' ? '555' : 'Ana')[0]!;
    const proof = prepareChatDraftRecipients(db, [recipient])[0]!;
    expect(
      validateChatDraftRecipientProof(db, proof, { ...recipient, label: 'Forged', contactId: 'unrelated' }),
    ).toEqual(recipient);
    expect(() => validateChatDraftRecipientProof(db, proof, { ...recipient, nativeId: 'another' })).toThrow(
      'chat-recipient-unavailable',
    );
    if (source === 'slack')
      db.prepare('UPDATE slack_conversations SET dm_user_id=? WHERE account_id=? AND conversation_id=?').run(
        'UOTHER',
        account,
        proof.witness.id,
      );
    else db.prepare(`DELETE FROM ${source}_chat_members WHERE account_id=?`).run(account);
    expect(() => validateChatDraftRecipientProof(db, proof, recipient)).toThrow('chat-recipient-unavailable');
  }
});
it('rejects a newly observed self identity after Reader validation and fences revised record witnesses', async () => {
  const { prepareChatDraftRecipients, validateChatDraftRecipientProof } = await import('./chatRecipients');
  const record = seedRecord(db, 'imessage', 'proof');
  const recipient = chatRecipientSuggestions(db, 'imessage', record.account_id, '555')[0]!;
  const proof = prepareChatDraftRecipients(db, [recipient])[0]!;
  db.prepare('UPDATE imessage_message_participants SET value=?,is_self=1 WHERE record_id=? AND ordinal=0').run(
    recipient.nativeId,
    record.id,
  );
  expect(() => validateChatDraftRecipientProof(db, proof, recipient)).toThrow('chat-recipient-unavailable');
  db.prepare('UPDATE imessage_message_participants SET is_self=0 WHERE record_id=? AND ordinal=0').run(record.id);
  db.prepare('DELETE FROM imessage_chat_members WHERE account_id=?').run(record.account_id);
  const fromRecord = prepareChatDraftRecipients(db, [recipient])[0]!;
  expect(fromRecord.witness.kind).toBe('record');
  db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(record.id);
  expect(() => validateChatDraftRecipientProof(db, fromRecord, recipient)).toThrow('chat-recipient-unavailable');
});
