import { beforeEach, afterEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { catalogEntry, slackHarness, slackMessage, party, type SlackHarness } from '../testing/slack';
import { slackMessageKey } from '../../source/contract';
import { readInboxChatHistory } from './inboxChatHistory';
import { commitTeamsPage, teamsRecordId, teamsTestMessage } from '../testing/teams';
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

// unify-teams-shared-surfaces 5.9 (with 4.4): an Inbox target of a Teams conversation pages its held history through
// the shared reads, and a reply opens with its channel post and the thread.
it('pages a Teams conversation and a channel thread from an Inbox target', () => {
  const key = 'tenant:alex@example.org';
  const at = 1_800_000_000_000;
  commitTeamsPage(db, key, {
    conversations: [
      { kind: 'direct', id: 'dm', name: 'Mina Torres' },
      { kind: 'channel', id: 'general', teamId: 'team', name: 'General' },
    ],
    messages: [
      ...Array.from({ length: 60 }, (_, i) => teamsTestMessage('dm', `m-${i}`, at + i)),
      teamsTestMessage('general', 'post', at, { mentionsSelf: true }),
      ...Array.from({ length: 3 }, (_, i) => teamsTestMessage('general', `reply-${i}`, at + 1 + i, { parent: 'post' })),
    ],
  });
  const newest = teamsRecordId(db, key, 'dm', 'm-59');
  const main = readInboxChatHistory(db, { scope: {}, recordId: newest, limit: 25 });
  expect(main.history.conversation).toMatchObject({ source: 'teams', label: 'Mina Torres' });
  expect(main.history.messages.length).toBeLessThanOrEqual(25);
  expect(main.history.messages.at(-1)?.id).toBe(newest);
  // Paging older reaches the first held message once each.
  let window = main;
  let held = main.history.messages;
  while (window.history.olderCursor) {
    window = readInboxChatHistory(db, {
      scope: {},
      recordId: newest,
      limit: 25,
      cursor: window.history.olderCursor,
      direction: 'older',
    });
    held = [...window.history.messages, ...held];
  }
  expect(held.map((m) => m.id)).toEqual(Array.from({ length: 60 }, (_, i) => teamsRecordId(db, key, 'dm', `m-${i}`)));
  // A reply: the channel shows its post, and the thread its replies.
  const reply = teamsRecordId(db, key, 'general', 'reply-2');
  const channel = readInboxChatHistory(db, { scope: {}, recordId: reply, limit: 25 });
  const post = teamsRecordId(db, key, 'general', 'post');
  expect(channel.history.messages.map((m) => m.id)).toEqual([post]);
  expect(channel.discussion).toEqual({ parentId: 'post', originalId: post });
  const thread = readInboxChatHistory(db, { scope: {}, recordId: reply, limit: 25, parentId: 'post' });
  // The thread lists the replies; its original comes beside them, as for a Slack thread.
  expect(thread.history.messages.map((m) => m.id)).toEqual(
    [0, 1, 2].map((i) => teamsRecordId(db, key, 'general', `reply-${i}`)),
  );
  expect(thread.original).toMatchObject({ id: post });
});
