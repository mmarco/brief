import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { listAttentionConversations, listAttentionConversationMembers } from './attentionConversationRules';
import { setConversationAttention } from './attentionConversationRules';
import { recordAttention } from './inboxAttention';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('keeps a local star on fallback mail scoped to its exact message, not the catalog conversation', () => {
  const record = seedRecord(db, 'gmail', 'record-only-star', {
    accountKey: 'self@example.test',
    edit: (payload) => {
      if (payload.source === 'gmail') payload.threadId = '';
    },
  });
  db.prepare(
    `INSERT INTO inbox_mail_stars(account_id,source,identity_kind,identity_id,created_at)
     VALUES(?,'gmail','record',?,1)`,
  ).run(record.account_id, record.id);
  const page = listAttentionConversations(db, { source: 'gmail', accountId: record.account_id }, 100);
  const fallback = page.rows.find((row) => row.conversation.identity.id === record.id);
  expect(fallback).toMatchObject({
    conversation: { identity: { kind: 'record', id: record.id } },
    attention: { origin: 'none', level: null },
  });
  expect(recordAttention(db, 'gmail', record.id)?.reasons).toContainEqual(
    expect.objectContaining({ type: 'message-star', level: 'always' }),
  );
});

it('pages acquired conversations without messages and invalidates an equal-total rename', () => {
  const record = seedRecord(db, 'slack', 'catalog-base', { accountKey: 'team-attention' });
  for (let i = 0; i < 55; i++)
    db.prepare(
      `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at)
      VALUES(?,?,?,?,1)`,
    ).run(record.account_id, `C${String(i).padStart(3, '0')}`, 'channel', `Channel ${String(i).padStart(3, '0')}`);
  const request = { source: 'slack' as const, accountId: record.account_id, limit: 50 };
  const first = listAttentionConversations(db, request, 100);
  expect(first.rows).toHaveLength(50);
  expect(first.rows[0]).toMatchObject({
    origin: 'catalog',
    messageCount: 0,
    membersOrigin: 'native',
    membersComplete: false,
    memberCount: null,
  });
  expect(first.nextCursor).toBeTruthy();
  const second = listAttentionConversations(db, { ...request, cursor: first.nextCursor! }, 100);
  expect(second.rows).toHaveLength(6);
  expect(second.nextCursor).toBeNull();
  expect(new Set([...first.rows, ...second.rows].map((row) => row.conversation.identity.id)).size).toBe(56);
  const catalog = first.rows.find((row) => row.conversation.identity.id === 'C000')!;
  setConversationAttention(db, catalog.conversation, 'never', 101);
  expect(
    listAttentionConversations(db, request, 102).rows.find((row) => row.conversation.identity.id === 'C000')?.attention,
  ).toMatchObject({ level: 'never', origin: 'explicit' });
  db.prepare(`UPDATE slack_conversations SET name='Renamed' WHERE account_id=? AND conversation_id='C000'`).run(
    record.account_id,
  );
  expect(() => listAttentionConversations(db, { ...request, cursor: first.nextCursor! }, 103)).toThrow();
});

it('pages acquired native roster members and keeps unacquired rosters incomplete', () => {
  const record = seedRecord(db, 'slack', 'member-base', { accountKey: 'member-team' });
  db.prepare(
    `INSERT INTO slack_conversations(account_id,conversation_id,kind,name,updated_at,member_ids_json,members_acquired_at)
    VALUES(?,?,?,?,1,?,1)`,
  ).run(record.account_id, 'C-members', 'channel', 'Members', '["U1","U2"]');
  const conversation = {
    source: 'slack' as const,
    accountId: record.account_id,
    identity: { kind: 'native' as const, id: 'C-members' },
  };
  const first = listAttentionConversationMembers(db, { conversation, limit: 1 });
  expect(first).toMatchObject({ complete: true, rows: [{ id: 'U1', origin: 'native' }] });
  expect(first.nextCursor).toBeTruthy();
  expect(
    listAttentionConversationMembers(db, { conversation, limit: 1, cursor: first.nextCursor! }).rows,
  ).toMatchObject([{ id: 'U2', origin: 'native' }]);
  db.prepare(
    `UPDATE slack_conversations SET members_acquired_at=NULL,member_ids_json=NULL
    WHERE account_id=? AND conversation_id='C-members'`,
  ).run(record.account_id);
  expect(listAttentionConversationMembers(db, { conversation, limit: 50 })).toMatchObject({ complete: false });
  expect(() => listAttentionConversationMembers(db, { conversation, limit: 1, cursor: first.nextCursor! })).toThrow();
});
