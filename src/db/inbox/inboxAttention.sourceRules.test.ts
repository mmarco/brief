import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { stepContactProjection, contactProjectionStatus } from '../contacts/contactProjection';
import { listContactsPage } from '../contacts/contacts';
import { setContactAttention } from '../contacts/contactProfiles';
import {
  recordAttention,
  isPrioritizedInboxRecord,
  setMessageAttention,
  inboxAttentionCounts,
  attentionCursorScope,
} from './inboxAttention';
import { inboxConversationOfRecord, listInboxConversations } from './inboxConversations';
import { isInboxRecord } from './inboxMembership';
import { setConversationAttention } from './attentionConversationRules';
import { setChatConversationStar } from '../chat/chatFavorites';
import { listInboxSource } from '../source/sourceInspection';
import { setMessageStar } from '../stars/messageStars';
import { listInboxStarred } from './inboxStarred';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
async function project(): Promise<void> {
  for (let n = 0; n < 40; n++) {
    await stepContactProjection(db, 'US');
    if (contactProjectionStatus(db).pending === 0) break;
  }
}
const mail = (key: string, starred: boolean, thread = 'thread') =>
  seedRecord(db, 'gmail', key, {
    accountKey: 'self@example.test',
    edit: (p) => {
      if (p.source === 'gmail') {
        p.threadId = thread;
        p.labels = starred ? ['STARRED'] : [];
        p.participants = [
          { role: 'sender', kind: 'email', value: 'sender@remote.test' },
          { role: 'to', kind: 'email', value: 'self@example.test' },
        ];
      }
    },
  });

it('promotes the exact archived star but the unknown default still vetoes attention', async () => {
  const starred = mail('starred-unknown', true);
  await project();
  expect(isInboxRecord(db, starred.id)).toBe(false);
  expect(isPrioritizedInboxRecord(db, starred.id)).toBe(true);
  expect(recordAttention(db, 'gmail', starred.id)).toMatchObject({ bucket: 'muted' });
});

it('preserves explicit unknown Always without promoting unstarred archived siblings', async () => {
  const starred = mail('starred', true);
  const sibling = mail('sibling', false);
  await project();
  const contact = listContactsPage(db, { limit: 50 }).items[0]!;
  setContactAttention(db, contact.id, 'always', 100);
  expect(recordAttention(db, 'gmail', starred.id)).toMatchObject({ bucket: 'attention' });
  expect(isPrioritizedInboxRecord(db, starred.id)).toBe(true);
  expect(isPrioritizedInboxRecord(db, sibling.id)).toBe(false);
  expect(isInboxRecord(db, starred.id)).toBe(false);
});

it('does not promote archived direct mail solely for sender or message-type Always', async () => {
  const record = mail('archived-unstarred', false);
  await project();
  setContactAttention(db, listContactsPage(db, { limit: 50 }).items[0]!.id, 'always', 100);
  setMessageAttention(db, 'direct', 'gmail', 'always');
  expect(isPrioritizedInboxRecord(db, record.id)).toBe(false);
});

it('uses one injected clock for WhatsApp count and record facts across finite mute expiry', async () => {
  const record = seedRecord(db, 'whatsapp', 'finite-mute');
  await project();
  const contact = db
    .prepare(
      `SELECT h.contact_id id FROM source_participant_identifiers p
    JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value
    WHERE p.record_id=? AND p.role='sender' AND p.self=0 LIMIT 1`,
    )
    .get(record.id) as { id: string };
  setContactAttention(db, contact.id, 'always', 100);
  setChatConversationStar(db, inboxConversationOfRecord(db, record.id)!, true, 100);
  db.prepare("UPDATE whatsapp_chats SET mute_state='until',mute_until=200 WHERE account_id=?").run(record.account_id);
  expect(recordAttention(db, 'whatsapp', record.id, 199)).toMatchObject({ bucket: 'muted' });
  expect(recordAttention(db, 'whatsapp', record.id, 199)).toMatchObject({
    nextChangeAt: 200,
    // A source mute is not the user's explicit conversation rule (prioritized-attention-by-turn D9).
    reasons: expect.arrayContaining([
      { type: 'conversation', level: 'never', label: 'Muted conversation', explicit: false },
    ]),
  });
  expect(recordAttention(db, 'whatsapp', record.id, 200)).toMatchObject({ bucket: 'attention' });
  expect(recordAttention(db, 'whatsapp', record.id, 200)?.nextChangeAt).toBeNull();
  expect(inboxAttentionCounts(db, { source: 'whatsapp' }, 199)[0]).toMatchObject({ muted: 1, count: 0 });
  expect(inboxAttentionCounts(db, { source: 'whatsapp' }, 199)[0]?.nextChangeAt).toBe(200);
  expect(inboxAttentionCounts(db, { source: 'whatsapp' }, 200)[0]).toMatchObject({ muted: 0, count: 1 });
  expect(inboxAttentionCounts(db, { source: 'whatsapp' }, 200)[0]?.nextChangeAt).toBeNull();
  const grouped = (now: number) =>
    listInboxConversations(
      db,
      {
        source: 'whatsapp',
        accountId: record.account_id,
        mode: 'prioritized',
        limit: 25,
      },
      now,
    );
  expect(grouped(199).nextChangeAt).toBe(200);
  expect(grouped(200).nextChangeAt).toBeUndefined();
  expect(
    listInboxConversations(
      db,
      {
        source: 'whatsapp',
        accountId: record.account_id,
        mode: 'standard',
        limit: 25,
      },
      199,
    ),
  ).not.toHaveProperty('nextChangeAt');
  const page = (bucket: 'attention' | 'muted', now: number) =>
    listInboxSource(
      db,
      { source: 'whatsapp', accountId: record.account_id, mode: 'prioritized', bucket, limit: 50 },
      now,
    ).rows.map((row) => row.id);
  expect(page('muted', 199)).toContain(record.id);
  expect(page('attention', 199)).not.toContain(record.id);
  expect(page('attention', 200)).toContain(record.id);
  const scope = (now: number) => attentionCursorScope(db, { source: 'whatsapp', accountId: record.account_id }, now);
  expect(scope(199)).not.toBe(scope(200));
  expect(scope(200)).toBe(scope(201));
  expect(scope(199)).toBe(scope(199));
});

it('inherits Gmail mute over exact star until an explicit conversation override replaces that layer', async () => {
  const record = mail('muted-star', true);
  await project();
  setContactAttention(db, listContactsPage(db, { limit: 50 }).items[0]!.id, 'always', 100);
  const ref = inboxConversationOfRecord(db, record.id)!;
  db.prepare('INSERT INTO gmail_mute_state(account_id,generation,acquired_at) VALUES(?,1,1)').run(ref.accountId);
  db.prepare('INSERT INTO gmail_muted_threads(account_id,native_thread_id,observed_at) VALUES(?,?,1)').run(
    ref.accountId,
    ref.identity.id,
  );
  expect(recordAttention(db, 'gmail', record.id)).toMatchObject({ bucket: 'muted' });
  setConversationAttention(db, ref, 'always', 100);
  expect(recordAttention(db, 'gmail', record.id)).toMatchObject({ bucket: 'attention' });
  setMessageAttention(db, 'direct', 'gmail', 'never');
  // The source fixture is a direct incoming message; its independent type veto remains.
  expect(recordAttention(db, 'gmail', record.id)).toMatchObject({ bucket: 'muted' });
});

// Value: protects=REV-13 / UAT-A02-c: a Brief exact-message star promotes Prioritized candidacy but an effective Never
// still mutes it, and Starred still lists it, with no attention choice written; fails_when=the attention message-star
// fact ignores message_stars, the star overrides Never, or starring writes an override; why_new=WS-03 3.3 (D10); seam=none
it('a Brief message star on a Never sender stays Muted by rule and listed in Starred', async () => {
  const record = mail('never-starred', false);
  await project();
  const contact = listContactsPage(db, { limit: 50 }).items[0]!;
  setContactAttention(db, contact.id, 'never', 100);
  expect(isInboxRecord(db, record.id)).toBe(false);
  expect(isPrioritizedInboxRecord(db, record.id)).toBe(false);
  const overrides = () => ({
    conversations: db.prepare('SELECT * FROM attention_conversation_overrides').all(),
    messages: db.prepare('SELECT * FROM inbox_message_attention').all(),
  });
  const before = overrides();
  setMessageStar(db, record.id, true, false, 200);
  expect(isPrioritizedInboxRecord(db, record.id)).toBe(true);
  expect(recordAttention(db, 'gmail', record.id)).toMatchObject({ bucket: 'muted' });
  const bucket = (b: 'attention' | 'muted') =>
    listInboxSource(
      db,
      { source: 'gmail', accountId: record.account_id, mode: 'prioritized', bucket: b, limit: 50 },
      300,
    ).rows.map((row) => row.id);
  expect(bucket('attention')).not.toContain(record.id);
  expect(bucket('muted')).toContain(record.id);
  expect(listInboxStarred(db, { choice: { kind: 'all' } }).rows.map((r) => r.targetId)).toEqual([record.id]);
  expect(overrides()).toEqual(before);
  expect(listContactsPage(db, { limit: 50 }).items[0]!.id).toBe(contact.id);
});
