import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { catalogEntry, party, slackHarness, slackMessage } from '../testing/slack';
import { readChatThreadExcerpts, readChatThreadReplies } from './chatThreadMessages';
import { countChatThreads, listChatThreads } from './chatThreads';
import { setChatFollow } from './chatLocalState';
import { seedRecord } from '../rag/testing';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
function corpus(replies = 122) {
  const h = slackHarness([catalogEntry('C1', 'channel')], db),
    parent = '1700000000.000001';
  h.send(
    Array.from({ length: replies + 1 }, (_, i) =>
      slackMessage({
        conversation: 'C1',
        ts: `1700000000.${String(i + 1).padStart(6, '0')}`,
        from: party('U1'),
        threadTs: parent,
        replyCount: i ? 0 : replies,
        mentionsSelf: i === Math.floor(replies / 2),
        body: `Message ${i}`,
      }),
    ),
  );
  return {
    h,
    scope: { sources: ['slack'] as ['slack'], accountIds: [h.account] },
    discussion: { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1', parentId: parent },
  };
}
it('hydrates original/latest only, expands intermediates once in bounded chronological windows and rejects changed generations', () => {
  const { scope, discussion, h } = corpus(),
    prepare = db.prepare.bind(db),
    hydrated: number[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((sql) => {
    if (sql.includes('bodyLength')) hydrated.push(1);
    return prepare(sql);
  });
  const e = readChatThreadExcerpts(db, { scope, discussions: [discussion] })[0]!;
  expect(e.original?.preview).toBe('Message 0');
  expect(e.latest.map((m) => m.preview)).toEqual(['Message 121', 'Message 122']);
  expect(e.hidden).toBe(120);
  expect(hydrated).toHaveLength(1);
  spy.mockRestore();
  let cursor: string | undefined;
  let all: string[] = [];
  do {
    const page = readChatThreadReplies(db, {
      scope,
      discussion,
      excerptGeneration: e.generation,
      ...(cursor ? { cursor } : {}),
    });
    expect(page.messages.length).toBeLessThanOrEqual(50);
    all = [...page.messages.map((m) => m.preview), ...all];
    cursor = page.olderCursor ?? undefined;
  } while (cursor);
  expect(all).toEqual(Array.from({ length: 120 }, (_, i) => `Message ${i + 1}`));
  expect(() =>
    readChatThreadReplies(db, {
      scope,
      discussion: { ...discussion, parentId: '1700000000.000002' },
      excerptGeneration: e.generation,
    }),
  ).toThrow('chat-thread-ineligible');
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000124', from: party('U1'), threadTs: discussion.parentId }),
  ]);
  expect(() => readChatThreadReplies(db, { scope, discussion, excerptGeneration: e.generation })).toThrow(
    'chat-thread-stale',
  );
});
it('handles short threads, missing originals, duplicates, cross-scope targets and unsupported sources', () => {
  const { scope, discussion, h } = corpus(2);
  const e = readChatThreadExcerpts(db, { scope, discussions: [discussion] })[0]!;
  expect(e.hidden).toBe(0);
  expect(e.latest).toHaveLength(2);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record('message:C1:1700000000.000001').id);
  expect(readChatThreadExcerpts(db, { scope, discussions: [discussion] })[0]?.original).toBeNull();
  expect(() => readChatThreadExcerpts(db, { scope, discussions: [discussion, discussion] })).toThrow(
    'invalid-chat-limit',
  );
  expect(() =>
    readChatThreadExcerpts(db, { scope: { sources: [], accountIds: [] }, discussions: [discussion] }),
  ).toThrow('chat-thread-ineligible');
});
it.each([0, 1, 2])('shows all %i held replies without a hidden interval', (replies) => {
  const { scope, discussion } = corpus(replies),
    e = readChatThreadExcerpts(db, { scope, discussions: [discussion] })[0]!;
  expect(e.original?.preview).toBe('Message 0');
  expect(e.latest.map((m) => m.preview)).toEqual(Array.from({ length: replies }, (_, i) => `Message ${i + 1}`));
  expect(e.hidden).toBe(0);
  expect(readChatThreadReplies(db, { scope, discussion, excerptGeneration: e.generation }).messages).toEqual([]);
});
it('excludes an outgoing original alone, an unrelated subscription and a deleted own reply; actual outgoing replies qualify', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db),
    scope = { sources: ['slack'] as ['slack'], accountIds: [h.account] },
    parent = '1700000000.000001';
  // The user's own original with no reply from anyone.
  h.send([slackMessage({ conversation: 'C1', ts: parent, from: party('U0ME') })]);
  db.prepare('INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,?,?,1)').run(
    h.account,
    'C1',
    parent,
  );
  expect(countChatThreads(db, { scope })).toBe(0);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000003', from: party('U0ME'), threadTs: parent })]);
  expect(countChatThreads(db, { scope })).toBe(1);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record('message:C1:1700000000.000003').id);
  expect(countChatThreads(db, { scope })).toBe(0);
  expect(listChatThreads(db, { scope }).total).toBe(0);
});
it("an outgoing original with another person's reply qualifies as authored", () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db),
    scope = { sources: ['slack'] as ['slack'], accountIds: [h.account] };
  const answered = '1700000000.000001',
    stale = '1700000000.000010',
    systemOnly = '1700000000.000020';
  h.send([
    slackMessage({ conversation: 'C1', ts: answered, from: party('U0ME'), threadTs: answered, replyCount: 1 }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000002', from: party('U1'), threadTs: answered }),
    // A parent imported before its thread started: no thread_ts, no reply_count, a held reply.
    slackMessage({ conversation: 'C1', ts: stale, from: party('U0ME') }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000011', from: party('U2'), threadTs: stale }),
    // A system reply is not someone answering.
    slackMessage({ conversation: 'C1', ts: systemOnly, from: party('U0ME'), threadTs: systemOnly, replyCount: 1 }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000021',
      from: party('U3'),
      threadTs: systemOnly,
      system: true,
    }),
  ]);
  const page = listChatThreads(db, { scope });
  expect(page.items.map((t) => [t.parentId, t.reasons])).toEqual([
    [stale, ['authored']],
    [answered, ['authored']],
  ]);
  expect(countChatThreads(db, { scope })).toBe(2);
  // The other person's only reply deleted: the original no longer qualifies.
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record('message:C1:1700000000.000002').id);
  expect(listChatThreads(db, { scope }).items.map((t) => t.parentId)).toEqual([stale]);
  expect(countChatThreads(db, { scope })).toBe(1);
});
it("an outgoing original whose only reply is the user's own does not qualify as authored", () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db),
    scope = { sources: ['slack'] as ['slack'], accountIds: [h.account] },
    parent = '1700000000.000001';
  h.send([
    slackMessage({ conversation: 'C1', ts: parent, from: party('U0ME'), threadTs: parent, replyCount: 1 }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000002', from: party('U0ME'), threadTs: parent }),
  ]);
  // Listed through the user's own reply, never as a discussion they started and someone answered.
  expect(listChatThreads(db, { scope }).items.map((t) => t.reasons)).toEqual([['replied']]);
});
it('bounds 16-card work to 48 messages and reuses conversation metadata on a 2,000-thread corpus', async () => {
  const { seedLargeChatThreads } = await import('../testing/chatThreads');
  seedLargeChatThreads(db);
  const scope = { sources: ['slack'] as ['slack'], accountIds: [] },
    page = listChatThreads(db, { scope });
  const discussions = page.items.slice(0, 16).map(({ source, accountId, nativeConversationId, parentId }) => ({
    source,
    accountId,
    nativeConversationId,
    parentId,
  }));
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    sql.push(text);
    return prepare(text);
  });
  const excerpts = readChatThreadExcerpts(db, { scope, discussions });
  spy.mockRestore();
  expect(excerpts).toHaveLength(16);
  expect(excerpts.reduce((sum, e) => sum + (e.original ? 1 : 0) + e.latest.length, 0)).toBe(48);
  expect(excerpts.every((e) => e.hidden === 7)).toBe(true);
  expect(sql.filter((s) => s.includes('bodyLength'))).toHaveLength(16);
  expect(sql.filter((s) => s.includes('SELECT count(*) count,max(m.timestamp)'))).toHaveLength(
    new Set(discussions.map((r) => `${r.accountId}:${r.nativeConversationId}`)).size,
  );
  expect(() => readChatThreadExcerpts(db, { scope, discussions: page.items.slice(0, 17) })).toThrow(
    'invalid-chat-limit',
  );
  const target = discussions[0]!,
    seek = sql.find((s) => s.includes('UNION ALL SELECT m.record_id id,m.ts'))!;
  const plan = prepare(`EXPLAIN QUERY PLAN ${seek}`).all({
    account: target.accountId,
    conversation: target.nativeConversationId,
    parent: target.parentId,
  }) as { detail: string }[];
  expect(plan.some((r) => r.detail.includes('slack_messages_thread'))).toBe(true);
  expect(plan.some((r) => r.detail.includes('(account_id=? AND conversation_id=? AND ts=?)'))).toBe(true);
}, 30000);
it('keeps iMessage saved targets distinct and shares sparse origin-priority membership with the list', () => {
  const root = seedRecord(db, 'imessage', 'root');
  db.transaction(() => {
    for (let i = 1; i <= 103; i++)
      seedRecord(db, 'imessage', `reply-${i}`, {
        edit: (p) => {
          if (p.source === 'imessage') p.replyToGuid = i === 1 ? 'root' : `reply-${i - 1}`;
        },
      });
    seedRecord(db, 'imessage', 'other-origin', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.replyToGuid = 'root';
          p.threadOriginatorGuid = 'different-root';
        }
      },
    });
  })();
  const scope = { sources: ['imessage'] as ['imessage'], accountIds: [root.account_id] },
    ref = { source: 'imessage' as const, accountId: root.account_id, nativeConversationId: 'chat' };
  for (const parentId of ['root', 'reply-1']) setChatFollow(db, { ...ref, parentId }, true, 1);
  const page = listChatThreads(db, { scope });
  expect(page.items).toHaveLength(2);
  expect(new Set(page.items.map((t) => t.followTargetId)).size).toBe(2);
  const refs = page.items.map((t) => ({ ...ref, parentId: t.followTargetId! }));
  const excerpts = readChatThreadExcerpts(db, { scope, discussions: refs });
  for (let i = 0; i < page.items.length; i++) expect(excerpts[i]!.replies).toBe(page.items[i]!.replies);
  expect(excerpts.every((e) => e.original?.nativeId === 'root')).toBe(true);
  expect(excerpts.flatMap((e) => e.latest).some((m) => m.nativeId === 'other-origin')).toBe(false);
  setChatFollow(db, { ...ref, parentId: 'reply-1' }, false, 2);
  expect(countChatThreads(db, { scope })).toBe(1);
  expect(() => readChatThreadExcerpts(db, { scope, discussions: [{ ...ref, parentId: 'reply-1' }] })).toThrow(
    'chat-thread-ineligible',
  );
});
