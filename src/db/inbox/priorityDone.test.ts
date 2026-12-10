import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setDefaultLevels } from '../contacts/contactGroups';
import { setConversationAttention } from './attentionConversationRules';
import { inboxConversationOfRecord, listInboxConversations } from './inboxConversations';
import { setConversationDone, undoConversationDone } from './conversationDone';
import { addPriority, answerPriorityDayPrompt, setPriorityMatchingOn } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';
import { hasCountedDoneBefore, listPriorityDoneConversations, listPriorityDoneCounts } from './priorityDone';
import type { InboxConversationScope, InboxPriorityDoneScope } from '../../shared/web/inboxConversations';
import type { Priority } from '../../shared/web/types/priorities';

let db: Db;
const now = 1000;
beforeEach(() => {
  db = open(':memory:');
  // Unknown senders are By priority, so a read mail message waits only by a priority match.
  setDefaultLevels(db, { unknown: 'usual' }, 1);
  // reset_at starts as the migration time (the wall clock); start the counts at 0 instead.
  answerPriorityDayPrompt(db, 'reset', '2026-11-30', 0);
});
afterEach(() => db.close());

const ATTENTION: InboxConversationScope = { mode: 'prioritized', bucket: 'attention' };
const ALL: InboxPriorityDoneScope = {};
/** A Gmail thread message (read unless `unread`): incoming with no Always fact. */
const mail = (key: string, thread: string, timestamp: number, unread = false, accountKey = 'gmail') =>
  seedRecord(db, 'gmail', key, {
    accountKey,
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.timestamp = timestamp;
        p.labels = unread ? ['INBOX', 'UNREAD'] : ['INBOX'];
      }
    },
  }).id;
/** An incoming iMessage chat with an explicit Always conversation rule. */
const alwaysChat = (key: string, timestamp: number) => {
  const id = seedRecord(db, 'imessage', key, {
    edit: (p) => {
      if (p.source === 'imessage') {
        p.chatKey = `${key}-chat`;
        p.timestamp = timestamp;
      }
    },
  }).id;
  setConversationAttention(db, inboxConversationOfRecord(db, id)!, 'always', 2);
  return id;
};
const match = (record: string, priority: Priority) =>
  writePriorityAnswers(
    db,
    [{ recordId: record, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 0.9 }],
    now,
  );
const ref = (record: string) => inboxConversationOfRecord(db, record)!;
/** Done on the conversation of `record`, covering up to `through`, chosen at `at`. */
const done = (record: string, through: number, at: number) => setConversationDone(db, ref(record), through, at);
const waitingIds = (scope: Partial<InboxConversationScope> = {}) =>
  listInboxConversations(db, { ...ATTENTION, ...scope, limit: 50 }, now).rows.map((r) => r.conversation.identity.id);
const doneRows = (groupId: string, scope: InboxPriorityDoneScope = ALL) =>
  listPriorityDoneConversations(db, { ...scope, groupId, limit: 50 }, now).rows;
const doneIds = (groupId: string, scope: InboxPriorityDoneScope = ALL) =>
  doneRows(groupId, scope).map((r) => r.conversation.identity.id);
const priority = (quadrant: 1 | 2 | 3 | 4, text: string) => addPriority(db, quadrant, text, 1);

describe('Each group counts its done conversations (add-inbox-priorities D8)', () => {
  // Value: protects=the spec scenario "Count goes up"; fails_when=a Done leaves the count at 0 or the row stays in its
  // group; why_new=3.2 (add-inbox-priorities); seam=none
  it('Count goes up: a Done takes the row out of its group and counts it', () => {
    setPriorityMatchingOn(db, true);
    const pricing = priority(1, 'Define pricing increments');
    const record = mail('pricing', 'pricing-thread', 100);
    match(record, pricing);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([]);
    expect(waitingIds()).toEqual(['pricing-thread']);
    done(record, 100, 500);
    expect(waitingIds()).toEqual([]);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: pricing.id, count: 1 }]);
    const [row] = doneRows(pricing.id);
    expect(row).toMatchObject({
      targetId: record,
      priorityGroup: { id: pricing.id, text: 'Define pricing increments', today: false },
      messageCount: 1,
      unreadCount: 0,
    });
    // The row has the conversation list's shape: the representative, stars and the target's attention facts.
    expect(row!.representative.id).toBe(record);
    expect(row!.stars).toEqual([]);
    expect(row!.targetAttention?.bucket).toBe('done');
  });

  // Value: protects=the spec scenario "Show and undo"; fails_when=an undone conversation stays counted or listed;
  // why_new=3.2 (add-inbox-priorities); seam=none
  it('Show and undo: 3 done, one undone returns to the waiting rows and the count is 2', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const records = [mail('a', 'a', 100), mail('b', 'b', 200), mail('c', 'c', 300)];
    records.forEach((r, i) => {
      match(r, group);
      done(r, 100 * (i + 1), 500);
    });
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 3 }]);
    expect(doneIds(group.id)).toEqual(['c', 'b', 'a']);
    undoConversationDone(db, ref(records[1]!), 600);
    expect(waitingIds()).toEqual(['b']);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 2 }]);
    expect(doneIds(group.id)).toEqual(['c', 'a']);
  });

  // Value: protects=the spec scenario "Done twice, undone once" with D8's earlier time; fails_when=the undo returns
  // last week's messages or counts the earlier Done by the undo time; why_new=3.2 (add-inbox-priorities); seam=none
  it('Done twice, undone once: only the new message waits, and the earlier Done keeps its own time', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const old = mail('old', 'thread', 100);
    match(old, group);
    done(old, 100, 300);
    const fresh = mail('fresh', 'thread', 200);
    match(fresh, group);
    done(fresh, 200, 800);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
    expect(doneRows(group.id).map((r) => r.targetId)).toEqual([fresh]);
    undoConversationDone(db, ref(fresh), 900);
    const waiting = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows;
    expect(waiting.map((r) => [r.conversation.identity.id, r.targetId, r.messageCount])).toEqual([
      ['thread', fresh, 1],
    ]);
    // Last week's message stays done, under its own Done time (300, after the reset at 0).
    expect(doneRows(group.id).map((r) => [r.targetId, r.messageCount])).toEqual([[old, 1]]);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
    // A reset between the two Done marks: the restored earlier mark is older than the reset, so it is not counted.
    done(fresh, 200, 950);
    answerPriorityDayPrompt(db, 'reset', '2026-12-01', 400);
    undoConversationDone(db, ref(fresh), 960);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([]);
    expect(doneIds(group.id)).toEqual([]);
  });

  // Value: protects=the spec scenario "Only done conversations left"; fails_when=a group with no waiting row loses its
  // count; why_new=3.2 (add-inbox-priorities); seam=none
  it('Only done conversations left: the count stays 2 with no waiting row', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    for (const [key, at] of [
      ['a', 100],
      ['b', 200],
    ] as const) {
      const record = mail(key, key, at);
      match(record, group);
      done(record, at, 500);
    }
    expect(waitingIds()).toEqual([]);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 2 }]);
  });

  // Value: protects=the spec scenario "After a reset"; fails_when=a reset leaves a count, or a Done after it is not
  // counted; why_new=3.2 (add-inbox-priorities); seam=none
  it('After a reset: no group counts, and a Done after the reset counts 1', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const before = mail('before', 'before', 100);
    match(before, group);
    done(before, 100, 300);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
    answerPriorityDayPrompt(db, 'reset', '2026-12-01', 400);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([]);
    expect(doneIds(group.id)).toEqual([]);
    // The conversation done before the reset stays out of Needs your attention.
    expect(waitingIds()).toEqual([]);
    const after = mail('after', 'after', 200);
    match(after, group);
    done(after, 200, 500);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
    expect(doneIds(group.id)).toEqual(['after']);
  });

  // Value: protects=the Always group counts as the priority groups do, and with groups not in use every done
  // conversation counts in Always; fails_when=Always is never counted or a match counts while matching is off;
  // why_new=3.2 (add-inbox-priorities); seam=none
  it('counts the Always group, and counts every done conversation in Always while groups are not in use', () => {
    const chat = alwaysChat('chat', 100);
    done(chat, 100, 500);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: 'always', count: 1 }]);
    expect(doneRows('always').map((r) => [r.conversation.identity.id, r.priorityGroup])).toEqual([
      ['chat-chat', { id: 'always' }],
    ]);
    // A stored match while matching is off is no priority path: the read message is not done-hidden.
    const group = priority(1, 'Ship the release');
    const record = mail('m', 'm', 200);
    match(record, group);
    done(record, 200, 500);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: 'always', count: 1 }]);
    expect(doneIds(group.id)).toEqual([]);
    setPriorityMatchingOn(db, true);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([
      { groupId: group.id, count: 1 },
      { groupId: 'always', count: 1 },
    ]);
  });
});

describe('done reads: rules', () => {
  // Value: protects=D8 "a conversation counts once, in the smallest group among its done messages"; fails_when=it
  // counts twice or under the later group; why_new=3.2 (add-inbox-priorities); seam=none
  it('counts a conversation with done messages in two groups once, in the smaller group position', () => {
    setPriorityMatchingOn(db, true);
    const first = priority(1, 'First'),
      second = priority(1, 'Second');
    const newer = mail('newer', 'thread', 200),
      older = mail('older', 'thread', 100);
    match(newer, second);
    match(older, first);
    done(newer, 200, 500);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: first.id, count: 1 }]);
    expect(doneRows(first.id).map((r) => [r.targetId, r.messageCount])).toEqual([[newer, 2]]);
    expect(doneIds(second.id)).toEqual([]);
  });

  // Value: protects=D8 "updated_at at or after reset_at"; fails_when=a Done chosen before the reset is counted;
  // why_new=3.2 (add-inbox-priorities); seam=none
  it('does not count a Done row whose updated_at is before reset_at', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const early = mail('early', 'early', 100),
      edge = mail('edge', 'edge', 100);
    match(early, group);
    match(edge, group);
    done(early, 100, 399);
    done(edge, 100, 400);
    answerPriorityDayPrompt(db, 'reset', '2026-12-01', 400);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
    expect(doneIds(group.id)).toEqual(['edge']);
  });

  // Value: protects=D8 "a conversation can show in the waiting rows and in a done list at once"; fails_when=the newer
  // waiting message hides the done list row or the reverse; why_new=3.2 (add-inbox-priorities); seam=none
  it('lists a conversation with a newer waiting message in the waiting page and in the done list', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const old = mail('old', 'thread', 100);
    match(old, group);
    done(old, 100, 500);
    const fresh = mail('fresh', 'thread', 300);
    match(fresh, group);
    const waiting = listInboxConversations(db, { ...ATTENTION, limit: 50 }, now).rows;
    expect(waiting.map((r) => [r.conversation.identity.id, r.targetId])).toEqual([['thread', fresh]]);
    const [row] = doneRows(group.id);
    expect([row?.conversation.identity.id, row?.targetId, row?.representative.id]).toEqual(['thread', old, fresh]);
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 1 }]);
  });

  // Value: protects=the counts and the list follow the section's source, account and Unread selection; fails_when=an
  // other account's or a read conversation is counted under Unread; why_new=3.2 (add-inbox-priorities); seam=none
  it('follows the source, account and Unread selection', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const read = mail('read', 'read', 100, false, 'first'),
      unread = mail('unread', 'unread', 200, true, 'second');
    for (const record of [read, unread]) {
      match(record, group);
      done(record, record === read ? 100 : 200, 500);
    }
    const first = ref(read).accountId,
      second = ref(unread).accountId;
    expect(listPriorityDoneCounts(db, ALL, now)).toEqual([{ groupId: group.id, count: 2 }]);
    expect(listPriorityDoneCounts(db, { unread: true }, now)).toEqual([{ groupId: group.id, count: 1 }]);
    expect(doneIds(group.id, { unread: true })).toEqual(['unread']);
    expect(listPriorityDoneCounts(db, { source: 'gmail', accountId: first }, now)).toEqual([
      { groupId: group.id, count: 1 },
    ]);
    expect(doneIds(group.id, { source: 'gmail', accountId: second })).toEqual(['unread']);
    expect(listPriorityDoneCounts(db, { group: 'messaging' }, now)).toEqual([]);
    expect(listPriorityDoneCounts(db, { source: 'imessage' }, now)).toEqual([]);
  });

  // Value: protects=the done list pages by cursor, newest first, and refuses a cursor after a change or from another
  // group; fails_when=a page repeats or skips a row, or a stale cursor continues; why_new=3.2 (add-inbox-priorities)
  it('pages newest first by cursor and refuses a cursor after a Done change or from another group', () => {
    setPriorityMatchingOn(db, true);
    const group = priority(1, 'Ship the release');
    const records = ['a', 'b', 'c'].map((key, i) => mail(key, key, 100 + i * 100));
    records.forEach((r, i) => {
      match(r, group);
      done(r, 100 + i * 100, 500);
    });
    const ids: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = listPriorityDoneConversations(
        db,
        { groupId: group.id, limit: 1, ...(cursor ? { cursor } : {}) },
        now,
      );
      expect([page.conversationCount, page.messageCount]).toEqual([3, 3]);
      ids.push(...page.rows.map((r) => r.conversation.identity.id));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(ids).toEqual(['c', 'b', 'a']);
    const first = listPriorityDoneConversations(db, { groupId: group.id, limit: 1 }, now);
    expect(() =>
      listPriorityDoneConversations(db, { groupId: 'always', limit: 1, cursor: first.nextCursor! }, now),
    ).toThrow('invalid-inbox-conversation-cursor');
    undoConversationDone(db, ref(records[0]!), 600);
    expect(() =>
      listPriorityDoneConversations(db, { groupId: group.id, limit: 1, cursor: first.nextCursor! }, now),
    ).toThrow('inbox-conversations-changed');
  });

  // Value: protects=the request bounds of the done reads; fails_when=a page above 50 or a malformed scope is read;
  // why_new=3.2 (add-inbox-priorities); seam=none
  it('refuses a limit above 50 and an account without its source, and lists nothing for an unknown group', () => {
    expect(() => listPriorityDoneConversations(db, { groupId: 'always', limit: 51 }, now)).toThrow(
      'invalid-inbox-request',
    );
    expect(() => listPriorityDoneCounts(db, { accountId: 'x' }, now)).toThrow('invalid-inbox-request');
    expect(listPriorityDoneConversations(db, { groupId: 'missing', limit: 50 }, now)).toMatchObject({
      rows: [],
      nextCursor: null,
      conversationCount: 0,
      messageCount: 0,
    });
  });
});

describe('hasCountedDoneBefore (design D10, done half)', () => {
  const startOfDay = 5000;
  // Value: protects=the new-day prompt's done half asks only for a Done that a group counts; fails_when=a Done row
  // that covers nothing done-hidden, or a Done from today, asks; why_new=3.2 (add-inbox-priorities); seam=none
  it('is false for a Done row from yesterday with no priority, no matching and no Always fact', () => {
    const record = mail('plain', 'plain', 100);
    done(record, 100, 1000);
    expect(hasCountedDoneBefore(db, startOfDay, 6000)).toBe(false);
  });

  // Value: protects=a counted Done from an earlier day asks, through either path; matching off disables the priority
  // path; fails_when=a counted Done from yesterday does not ask, or a match counts while matching is off; why_new=3.2
  it('is true when that row is counted in a group, and respects matching off', () => {
    const group = priority(1, 'Ship the release');
    const record = mail('matched', 'matched', 100);
    match(record, group);
    done(record, 100, 1000);
    expect(hasCountedDoneBefore(db, startOfDay, 6000)).toBe(false);
    setPriorityMatchingOn(db, true);
    expect(hasCountedDoneBefore(db, startOfDay, 6000)).toBe(true);
    // Chosen today, at or after the start of the day: not before it.
    expect(hasCountedDoneBefore(db, 1000, 6000)).toBe(false);
    // Before the reset: not counted.
    answerPriorityDayPrompt(db, 'reset', '2026-12-01', 2000);
    expect(hasCountedDoneBefore(db, startOfDay, 6000)).toBe(false);
  });

  it('is true for a counted Always Done while matching is off', () => {
    const chat = alwaysChat('chat', 100);
    done(chat, 100, 1000);
    expect(hasCountedDoneBefore(db, startOfDay, 6000)).toBe(true);
  });
});
