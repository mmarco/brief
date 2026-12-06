import { beforeEach, afterEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, slackHarness, slackMessage, party, type SlackHarness } from '../testing/slack';
import { slackMessageKey } from '../../source/contract';
import { readInboxChatHistory } from './inboxChatHistory';
let db: Db, h: SlackHarness;
beforeEach(() => {
  db = open(':memory:');
  h = slackHarness([catalogEntry('D1', 'im')], db);
});
afterEach(() => db.close());
const slack = (key: string, ts: string, parent: string | null = null, replyCount = 0) => {
  h.send([
    slackMessage({
      conversation: 'D1',
      kind: 'im',
      ts,
      from: party('UOTHER'),
      threadTs: parent,
      replyCount,
      body: key,
    }),
  ]);
  return h.record(slackMessageKey('D1', ts));
};
it('reads arbitrary native Slack discussions and anchors a reply outside the first window', () => {
  const root = slack('root', '1700000000.000001', null, 75);
  for (let i = 0; i < 75; i++) slack(`reply-${i}`, `1700000001.${String(i).padStart(6, '0')}`, '1700000000.000001');
  const recordId = h.record(slackMessageKey('D1', '1700000001.000010')).id,
    main = readInboxChatHistory(db, { scope: {}, recordId, limit: 50 });
  expect(main.anchorId).toBe(root.id);
  expect(main.discussion?.originalId).toBe(root.id);
  expect(main.history.messages.map((m) => m.id)).toEqual([root.id]);
  expect(main.replies[root.id]).toMatchObject({ held: 75, reported: 75, incomplete: false });
  const replies = readInboxChatHistory(db, { scope: {}, recordId, limit: 50, parentId: main.discussion!.parentId });
  expect(replies.history.messages.some((m) => m.id === recordId)).toBe(true);
  expect(replies.history.messages.length).toBeLessThanOrEqual(50);
  expect(replies.history.newerCursor).toBeTruthy();
});
it('keeps the attention reply newest while paging 120 held Slack replies', () => {
  const parent = '1700000000.000001';
  const root = slack('root', parent, null, 120);
  const replies = Array.from({ length: 120 }, (_, i) =>
    slack(`reply-${i + 1}`, `1700000001.${String(i + 1).padStart(6, '0')}`, parent),
  );
  const target = replies.at(-1)!;
  const main = readInboxChatHistory(db, { scope: {}, recordId: target.id, limit: 50 });
  expect(main.history.messages.map((m) => m.id)).toEqual([root.id]);
  expect(main.replies[root.id]?.held).toBe(120);

  let window = readInboxChatHistory(db, { scope: {}, recordId: target.id, parentId: parent, limit: 50 });
  let held = window.history.messages;
  while (window.history.olderCursor) {
    window = readInboxChatHistory(db, {
      scope: {},
      recordId: target.id,
      parentId: parent,
      cursor: window.history.olderCursor,
      direction: 'older',
      limit: 50,
    });
    held = [...window.history.messages, ...held];
  }
  expect(held.map((m) => m.id)).toEqual(replies.map((r) => r.id));
  expect(held.at(-1)?.id).toBe(target.id);
});
it('retains a held reply when its original was not imported', () => {
  const r = slack('orphan', '1700000001.000001', '1700000000.000001');
  const main = readInboxChatHistory(db, { scope: {}, recordId: r.id, limit: 50 });
  expect(main.discussion).toEqual({ parentId: '1700000000.000001', originalId: null });
  const thread = readInboxChatHistory(db, {
    scope: {},
    recordId: r.id,
    limit: 50,
    parentId: main.discussion!.parentId,
  });
  expect(thread.history.messages[0]?.id).toBe(r.id);
  expect(thread.history.parentImported).toBe(false);
});
it('keeps iMessage ancestry and WhatsApp quotes source-native and bounds requests', () => {
  const root = seedRecord(db, 'imessage', 'root');
  const child = seedRecord(db, 'imessage', 'child', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = root.native_key;
    },
  });
  const im = readInboxChatHistory(db, { scope: {}, recordId: child.id, limit: 50 });
  expect(im.discussion?.originalId).toBe(root.id);
  const wa = seedRecord(db, 'whatsapp', 'quoted', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.quotedMessageId = 'earlier';
    },
  });
  expect(readInboxChatHistory(db, { scope: {}, recordId: wa.id, limit: 50 }).discussion).toBeNull();
  expect(() => readInboxChatHistory(db, { scope: {}, recordId: child.id, limit: 51 })).toThrow('invalid-inbox-history');
});
