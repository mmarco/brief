import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, slackHarness, slackMessage, party } from '../testing/slack';
import { slackMessageKey } from '../../source/contract';
import { inboxConversationOfRecord } from './inboxConversations';
import { readInboxEmailHistory } from './inboxEmailThreads';
import { readInboxChatHistory } from './inboxChatHistory';
import { readHeldChatHistory, readHeldEmailHistory } from './heldThreadHistory';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it.each(['gmail', 'apple-mail'] as const)('shares %s history with Inbox and reads archived-only windows', (source) => {
  const rows = Array.from({ length: 70 }, (_, i) =>
    seedRecord(db, source, `mail-${i}`, {
      edit(p) {
        if (p.source === 'gmail' || p.source === 'apple-mail') {
          p.threadId = 'thread';
          p.timestamp = 100 + i;
        }
        if (p.source === 'apple-mail') p.mailboxKey = 'imap://account/Inbox';
      },
    }),
  );
  const recordId = rows[35]!.id,
    conversation = inboxConversationOfRecord(db, recordId)!;
  const selection = { recordId, conversation };
  const first = readHeldEmailHistory(db, selection, { limit: 25 }, 500);
  expect(first.rows).toHaveLength(25);
  expect(first.rows.map((r) => r.id)).toContain(recordId);
  expect(first).toEqual(readInboxEmailHistory(db, { scope: {}, recordId, limit: 25 }, 500));
  expect(first.olderCursor).not.toBeNull();
  expect(first.newerCursor).not.toBeNull();
  expect(() => readHeldEmailHistory(db, selection, { limit: 51 })).toThrow();
  if (source === 'gmail') db.prepare("DELETE FROM gmail_message_labels WHERE label='INBOX'").run();
  else db.prepare("UPDATE apple_mail_messages SET mailbox_key='imap://account/Archive'").run();
  expect(readHeldEmailHistory(db, selection, { limit: 25 }, 500)).toEqual(first);
});

it('anchors a reply beyond the first window in its own discussion', () => {
  const h = slackHarness([catalogEntry('D1', 'im')], db);
  const message = (ts: string, threadTs: string | null = null) => {
    h.send([slackMessage({ conversation: 'D1', kind: 'im', ts, from: party('UOTHER'), threadTs, body: ts })]);
    return h.record(slackMessageKey('D1', ts));
  };
  const original = message('1700000100.000001');
  for (let i = 0; i < 30; i++) message(`${1700000101 + i}.000001`);
  const reply = message('1700000200.000001', '1700000100.000001');
  const selection = { recordId: reply.id, conversation: inboxConversationOfRecord(db, reply.id)! };
  const window = readHeldChatHistory(db, selection, { limit: 25 });
  expect(window.anchorId).toBe(original.id);
  expect(window.discussion).toEqual({ parentId: '1700000100.000001', originalId: original.id });
  const replies = readHeldChatHistory(db, selection, { limit: 25, parentId: '1700000100.000001' });
  expect(replies.history.messages.map((m) => m.id)).toEqual([reply.id]);
  expect(() => readHeldChatHistory(db, selection, { limit: 51 })).toThrow();
  expect(readHeldChatHistory(db, selection, { limit: 25 }, 500)).toEqual(
    readInboxChatHistory(db, { recordId: reply.id, scope: {}, limit: 25 }, 500),
  );
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(original.id);
  const missing = readHeldChatHistory(db, selection, { limit: 25, parentId: '1700000100.000001' });
  expect(missing.discussion?.originalId).toBeNull();
  expect(missing.history.parentImported).toBe(false);
  expect(missing.history.incompleteContext).toBe(true);
});
