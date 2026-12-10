/** restructure-people-three-tabs task 3.3: the Attention rules preview of the last 7 days of held incoming messages. */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { createContact } from '../contacts/contactShares';
import { setContactAttention } from '../contacts/contactProfiles';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from '../contacts/contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { attentionPreview, PREVIEW_WINDOW_MS } from './attentionPreview';
import { inboxAttentionCounts } from './inboxAttention';
import { inboxConversationOfRecord } from './inboxConversations';
import { setConversationDone } from './conversationDone';
import { addPriority, setPriorityMatchingOn } from './priorities';
import { writePriorityAnswers } from './priorityAnswers';

const ME = 'me@example.test';
const ANA = 'ana@example.test';
const NOW = 1_800_000_000_000;
let db: Db;
let ana: string;
beforeEach(() => {
  db = open(':memory:');
  // Ana is Known, so she follows Everyone else (By priority) and her direct mail waits.
  ana = createContact(db, { name: 'Ana Lima', identities: [{ kind: 'email', value: ANA, placement: 'move' }] }, 1);
});
afterEach(() => db.close());
async function drain(): Promise<void> {
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) break;
  }
}
function mail(key: string, at: number, sender: string, to: string[], labels = ['INBOX']): string {
  return seedRecord(db, 'gmail', key, {
    accountKey: ME,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = at;
      p.threadId = `t-${key}`;
      p.labels = labels;
      p.participants = [
        { role: 'sender', kind: 'email', value: sender },
        ...to.map((value) => ({ role: 'to' as const, kind: 'email' as const, value })),
      ];
    },
  }).id;
}

it('counts the three sections for incoming messages inside the 7-day window only', async () => {
  const fresh = mail('fresh', NOW - 1_000, ANA, [ME]);
  const edge = mail('edge', NOW - PREVIEW_WINDOW_MS, ANA, [ME]);
  mail('old', NOW - PREVIEW_WINDOW_MS - 1, ANA, [ME]);
  const group = mail('group', NOW - 2_000, ANA, [ME, 'other@example.test']);
  const stranger = mail('stranger', NOW - 3_000, 'stranger@example.test', [ME]);
  // The user's own sent message is never a preview row.
  mail('mine', NOW - 500, ME, [ANA], ['SENT']);
  await drain();
  const preview = attentionPreview(db, { now: NOW, limit: 50 });
  expect(preview.windowStart).toBe(NOW - 168 * 60 * 60 * 1000);
  expect(preview.counts).toEqual({ attention: 0, 'caught-up': 3, muted: 1 });
  expect(preview.capped).toBe(false);
  expect(preview.buckets).toEqual([
    [fresh, 'caught-up'],
    [group, 'caught-up'],
    [stranger, 'muted'],
    [edge, 'caught-up'],
  ]);
  expect(preview.items.map((item) => item.id)).toEqual([fresh, group, stranger, edge]);
  expect(preview.items[0]).toMatchObject({ source: 'gmail', at: NOW - 1_000, bucket: 'caught-up' });
  expect(preview.items[0]!.senderName).toBeTruthy();
  expect(typeof preview.items[0]!.snippet).toBe('string');
  expect(preview.nextCursor).toBeNull();
});

it('returns the 3 newest rows for the rail and pages 61 rows as 50 and 11 without a repeat', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 61; i++) ids.push(mail(`m${String(i).padStart(2, '0')}`, NOW - 1_000 - i, ANA, [ME]));
  await drain();
  const rail = attentionPreview(db, { now: NOW, limit: 3 });
  expect(rail.items.map((item) => item.id)).toEqual(ids.slice(0, 3));
  // 61 mails make Ana a bulk sender, so the section is not the point here: the total is.
  expect(rail.counts.attention + rail.counts['caught-up'] + rail.counts.muted).toBe(61);
  expect(rail.nextCursor).not.toBeNull();
  const first = attentionPreview(db, { now: NOW, limit: 50 });
  const second = attentionPreview(db, { now: NOW, limit: 50, cursor: first.nextCursor! });
  expect(first.items).toHaveLength(50);
  expect(second.items).toHaveLength(11);
  expect(second.nextCursor).toBeNull();
  expect([...first.items, ...second.items].map((item) => item.id)).toEqual(ids);
});

it('returns only the asked rows for ids, and refuses a malformed cursor', async () => {
  const a = mail('a', NOW - 1_000, ANA, [ME]);
  mail('b', NOW - 2_000, ANA, [ME]);
  const c = mail('c', NOW - 3_000, ANA, [ME]);
  await drain();
  const picked = attentionPreview(db, { now: NOW, limit: 50, ids: [c, a, 'gmail:not-in-window'] });
  expect(picked.items.map((item) => item.id)).toEqual([a, c]);
  expect(picked.counts['caught-up']).toBe(3);
  expect(picked.nextCursor).toBeNull();
  expect(() => attentionPreview(db, { now: NOW, limit: 50, cursor: 'nonsense' })).toThrow('invalid-preview-cursor');
});

it('caps the compared list and keeps exact counts', async () => {
  for (let i = 0; i < 6; i++) mail(`cap${i}`, NOW - 1_000 - i, ANA, [ME]);
  await drain();
  const preview = attentionPreview(db, { now: NOW, limit: 3 }, 5);
  expect(preview.capped).toBe(true);
  expect(preview.buckets).toHaveLength(5);
  expect(preview.counts['caught-up']).toBe(6);
  expect(attentionPreview(db, { now: NOW, limit: 3 }, 6).capped).toBe(false);
});

it('agrees with the Prioritized counts, and a personal Never choice moves that sender to Muted', async () => {
  const one = mail('one', NOW - 1_000, ANA, [ME]);
  const two = mail('two', NOW - 2_000, ANA, [ME]);
  await drain();
  const before = attentionPreview(db, { now: NOW, limit: 3 });
  const inbox = inboxAttentionCounts(db, { source: 'gmail' }, NOW)[0]!;
  expect(before.counts).toEqual({ attention: inbox.count, 'caught-up': inbox.caughtUp, muted: inbox.muted });
  expect(before.counts).toEqual({ attention: 0, 'caught-up': 2, muted: 0 });
  setContactAttention(db, ana, 'never', 2);
  const after = attentionPreview(db, { now: NOW, limit: 3 });
  expect(after.counts).toEqual({ attention: 0, 'caught-up': 0, muted: 2 });
  expect(after.buckets).toEqual([
    [one, 'muted'],
    [two, 'muted'],
  ]);
});

// add-inbox-priorities D6: the preview reads the new rule through attentionSql.
it('counts a priority-path message in Needs your attention, and a done one in no section', async () => {
  const group = mail('group', NOW - 1_000, ANA, [ME, 'other@example.test']);
  const done = mail('done', NOW - 2_000, ANA, [ME, 'other@example.test']);
  await drain();
  expect(attentionPreview(db, { now: NOW, limit: 3 }).counts).toEqual({ attention: 0, 'caught-up': 2, muted: 0 });
  setPriorityMatchingOn(db, true);
  const priority = addPriority(db, 1, 'Quarterly plan', NOW);
  writePriorityAnswers(
    db,
    [group, done].map((recordId) => ({
      recordId,
      priorityId: priority.id,
      textUpdatedAt: priority.textUpdatedAt,
      probability: 0.7,
    })),
    NOW,
  );
  expect(attentionPreview(db, { now: NOW, limit: 3 }).counts).toEqual({ attention: 2, 'caught-up': 0, muted: 0 });
  setConversationDone(db, inboxConversationOfRecord(db, done)!, NOW - 2_000, NOW);
  const preview = attentionPreview(db, { now: NOW, limit: 3 });
  expect(preview.counts).toEqual({ attention: 1, 'caught-up': 0, muted: 0 });
  expect(preview.buckets).toEqual([[group, 'attention']]);
  expect(preview.items.map((item) => item.id)).toEqual([group]);
  const inbox = inboxAttentionCounts(db, { source: 'gmail' }, NOW)[0]!;
  expect(preview.counts).toEqual({ attention: inbox.count, 'caught-up': inbox.caughtUp, muted: inbox.muted });
});

it('answers an empty preview with no visible Inbox account', () => {
  expect(attentionPreview(db, { now: NOW, limit: 3 })).toEqual({
    windowStart: NOW - PREVIEW_WINDOW_MS,
    counts: { attention: 0, 'caught-up': 0, muted: 0 },
    buckets: [],
    capped: false,
    items: [],
    nextCursor: null,
  });
});
