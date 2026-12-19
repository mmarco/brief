import { seedLargeChatThreads } from '../testing/chatThreads';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { listChatThreads, countChatThreads, slackRelevantRoots, imessageRoots } from './chatThreads';
import { setChatFollow, chatScopeAccounts, chatFollowOverride } from './chatLocalState';
import type {
  ChatPageRequest,
  ChatThreadPage,
  ChatThread,
  SourceConversation,
  SourceConversationRef,
  ThreadReason,
} from '../../shared/web/chat';
import { chatConversation, chatScopeKey, conversationKey } from './chatConversations';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { cleanText } from '../source/inspectionHelpers';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import { imessageDiscussionRoot } from './chatImessage';
import { slackSummaries } from '../slack/slackInspection';
import { imessageSummaries } from '../source/sourceInspection';
import { slackChatMentionCoverage } from '../slack/slackChatMentions';
import { SLACK_THREAD_INDEX } from '../slack/slackThreads';
import { catalogEntry, party, party as slackParty, SECOND, slackHarness, slackMessage } from '../testing/slack';
import { seedRecord } from '../rag/testing';
let db: Db;
const scope = {
  sources: ['slack', 'imessage', 'whatsapp'] as Array<'slack' | 'imessage' | 'whatsapp'>,
  accountIds: [],
};

// ---- The read before refactoring-roadmap-2026-10 R3, kept as the oracle: a detail, parent, follow and subscription
// statement per listed root. Every test's fixture is compared against it after the test (afterEach below). ----
const oracleCompareKeys = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
type OracleRoot = SourceConversationRef & { parentId: string; newest: number; key: string; members?: string[] };
/** Index-seeking disjoint arms: a self-parent and a broadcast remain one record. */
const slackMemberColumns =
  'm.record_id,m.account_id,m.conversation_id,m.ts,m.thread_ts,m.timestamp,m.direction,m.system';
const slackMembers = `SELECT ${slackMemberColumns} FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
  WHERE m.account_id=@account AND m.conversation_id=@conversation AND m.ts=@parent AND m.system=0
  UNION ALL SELECT ${slackMemberColumns} FROM slack_messages m INDEXED BY ${SLACK_THREAD_INDEX} JOIN source_records r ON r.id=m.record_id AND r.state='live'
  WHERE m.account_id=@account AND m.conversation_id=@conversation AND m.thread_ts=@parent AND m.thread_ts IS NOT NULL AND m.ts<>@parent AND m.system=0`;

function oracleThreads(db: Db, request: ChatPageRequest, now = Date.now()): ChatThreadPage {
  const scope = `relevant-threads-v1:${chatScopeKey(request.scope)}`,
    limit = request.limit ?? 20;
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('invalid-chat-limit');
  const cursor = request.cursor ? decodeChatCursor(request.cursor, scope) : null;
  if (cursor && !Number.isSafeInteger(Number(cursor.order))) throw new Error('invalid-chat-cursor');
  const candidates: OracleRoot[] = [];
  for (const a of chatScopeAccounts(db, request.scope)) {
    if (a.source === 'whatsapp') continue;
    if (a.source === 'slack') {
      const roots = db
        .prepare(
          `SELECT roots.native,roots.parentId,coalesce((SELECT max(timestamp) FROM (
        SELECT m.timestamp FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=@account AND m.conversation_id=roots.native AND m.ts=roots.parentId AND m.system=0
        UNION ALL SELECT m.timestamp FROM slack_messages m INDEXED BY ${SLACK_THREAD_INDEX} JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=@account AND m.conversation_id=roots.native AND m.thread_ts=roots.parentId AND m.thread_ts IS NOT NULL AND m.ts<>roots.parentId AND m.system=0
      )),0) newest
        FROM (${slackRelevantRoots()}) roots`,
        )
        .all({ account: a.id }) as Array<{ native: string; parentId: string; newest: number }>;
      for (const r of roots)
        candidates.push({
          source: a.source,
          accountId: a.id,
          nativeConversationId: r.native,
          parentId: r.parentId,
          newest: r.newest,
          key: JSON.stringify([a.source, a.id, r.native, r.parentId]),
        });
    } else {
      if (
        !db
          .prepare(
            "SELECT 1 FROM chat_follow_overrides WHERE account_id=? AND source='imessage' AND followed=1 LIMIT 1",
          )
          .get(a.id)
      )
        continue;
      const rows = db
        .prepare(
          `${imessageRoots(true)} SELECT roots.native,roots.parentId,m.record_id id,m.timestamp
        FROM roots LEFT JOIN members ON members.native=roots.native AND members.parentId=roots.parentId
        LEFT JOIN imessage_messages m ON m.record_id=members.id AND EXISTS(SELECT 1 FROM source_records r WHERE r.id=m.record_id AND r.state='live')`,
        )
        .all({ account: a.id }) as Array<{
        native: string;
        parentId: string;
        id: string | null;
        timestamp: number | null;
      }>;
      const roots = new Map<string, OracleRoot>();
      for (const r of rows) {
        const key = JSON.stringify([a.source, a.id, r.native, r.parentId]);
        let root = roots.get(key);
        if (!root) {
          root = {
            source: a.source,
            accountId: a.id,
            nativeConversationId: r.native,
            parentId: r.parentId,
            newest: 0,
            key,
            members: [],
          };
          roots.set(key, root);
        }
        if (r.id) {
          root.newest = root.members!.length ? Math.max(root.newest, r.timestamp ?? 0) : (r.timestamp ?? 0);
          root.members!.push(r.id);
        }
      }
      candidates.push(...roots.values());
    }
  }
  candidates.sort((a, b) => b.newest - a.newest || oracleCompareKeys(b.key, a.key));
  const rows = candidates
    .filter(
      (r) =>
        !cursor ||
        r.newest < Number(cursor.order) ||
        (r.newest === Number(cursor.order) && oracleCompareKeys(r.key, cursor.id) < 0),
    )
    .slice(0, limit + 1);
  const coverage = [
    ...(rows.slice(0, limit).some((r) => r.source === 'slack') ? slackSummaries(db, now) : []),
    ...(rows.slice(0, limit).some((r) => r.source === 'imessage') ? imessageSummaries(db) : []),
  ];
  const conversations = new Map<string, SourceConversation>();
  const items = rows.slice(0, limit).map((r): ChatThread => {
    const ref: SourceConversationRef = {
      source: r.source,
      accountId: r.accountId,
      nativeConversationId: r.nativeConversationId,
    };
    const key = conversationKey(ref);
    let conversation = conversations.get(key);
    if (!conversation) {
      conversation = chatConversation(db, ref, now, coverage.find((s) => s.accountId === ref.accountId) ?? null);
      conversations.set(key, conversation);
    }
    const root = r.source === 'imessage' ? imessageDiscussionRoot(db, ref, r.parentId).root : r.parentId;
    const args = { ...readStateParams(r.accountId), conversation: r.nativeConversationId, parent: root };
    const table = r.source === 'slack' ? 'slack_messages' : 'imessage_messages';
    const native = r.source === 'slack' ? 'conversation_id' : 'chat_guid';
    const id = r.source === 'slack' ? 'ts' : 'guid';
    const members =
      r.source === 'slack'
        ? slackMembers
        : `SELECT m.record_id,m.account_id,m.guid,m.timestamp,m.direction FROM imessage_messages m JOIN source_records live ON live.id=m.record_id AND live.state='live' WHERE m.account_id=@account AND m.chat_guid=@conversation AND (m.record_id IN (SELECT value FROM json_each(@members)) OR m.guid=@parent)`;
    const detail = db
      .prepare(
        `SELECT count(CASE WHEN m.${id}<>@parent THEN 1 END) replies,coalesce(sum(${UNREAD_SQL[r.source as 'slack' | 'imessage']}),0) unread FROM (${members}) m`,
      )
      .get(r.source === 'slack' ? args : { ...args, members: JSON.stringify(r.members) }) as {
      replies: number;
      unread: number;
    };
    const parent = db
      .prepare(
        `SELECT substr(p.normalized_preview,1,4096) preview FROM ${table} p JOIN source_records live ON live.id=p.record_id AND live.state='live' WHERE p.account_id=@account AND p.${native}=@conversation AND p.${id}=@parent${r.source === 'slack' ? ' AND p.system=0' : ''}`,
      )
      .get(args) as { preview: string } | undefined;
    const choice =
      chatFollowOverride(db, { ...ref, parentId: r.parentId }) ?? chatFollowOverride(db, { ...ref, parentId: root });
    const followState = choice === null ? null : choice ? ('followed' as const) : ('unfollowed' as const);
    const reasons: ThreadReason[] = followState === 'followed' ? ['followed'] : [];
    if (r.source === 'slack') {
      const rows = db
        .prepare(
          `SELECT m.ts,m.direction,m.mentions_self mention,coalesce((SELECT f.broadcast_mask FROM slack_chat_mentions f
            JOIN source_records fr ON fr.id=f.record_id WHERE f.record_id=m.record_id AND f.revision=fr.revision AND f.input_hash=fr.input_hash
            AND f.policy=1 AND m.conversation_kind IN ('channel','private')),0) mask
          FROM slack_messages m WHERE m.record_id IN (SELECT record_id FROM (${slackMembers}))`,
        )
        .all(args) as Array<{ ts: string; direction: string; mention: number; mask: number }>;
      const replies = rows.filter((m) => m.ts !== root);
      if (rows.some((m) => m.mention)) reasons.push('mention');
      const mask = rows.reduce((bits, m) => bits | m.mask, 0);
      if (mask & 1) reasons.push('broadcast-channel');
      if (mask & 2) reasons.push('broadcast-here');
      if (mask & 4) reasons.push('broadcast-everyone');
      if (replies.some((m) => m.direction === 'outgoing')) reasons.push('replied');
      if (
        rows.some((m) => m.ts === root && m.direction === 'outgoing') &&
        replies.some((m) => m.direction === 'incoming')
      )
        reasons.push('authored');
    }
    const followed =
      choice ??
      (r.source === 'slack' &&
        !!db
          .prepare('SELECT subscribed FROM slack_threads WHERE account_id=? AND conversation_id=? AND thread_ts=?')
          .pluck()
          .get(r.accountId, r.nativeConversationId, r.parentId));
    return {
      ...ref,
      parentId: root,
      ...(r.source === 'imessage' ? { followTargetId: r.parentId } : {}),
      conversation,
      newest: r.newest,
      ...detail,
      followed,
      followState,
      reasons,
      parentImported: !!parent,
      preview: cleanText(parent?.preview ?? 'Parent not imported'),
    };
  });
  return {
    items,
    mentionCoverage: chatScopeAccounts(db, request.scope)
      .filter((a) => a.source === 'slack')
      .map((a) => slackChatMentionCoverage(db, a.id)),
    total: candidates.length,
    nextCursor:
      rows.length > limit ? encodeChatCursor(scope, String(rows[limit - 1]!.newest), rows[limit - 1]!.key) : null,
  };
}
// ---- end of the oracle ----

/** Every page of the Slack, iMessage and mixed scopes, from both reads, must be equal. */
function expectSameAsOracle(now: number): void {
  for (const sources of [['slack'], ['imessage'], ['slack', 'imessage', 'whatsapp']] as Array<
    Array<'slack' | 'imessage' | 'whatsapp'>
  >)
    for (const limit of [1, 20]) {
      let cursor: string | undefined;
      let pages = 0;
      do {
        const request = { scope: { sources, accountIds: [] }, limit, ...(cursor ? { cursor } : {}) };
        const expected = oracleThreads(db, request, now);
        expect(listChatThreads(db, request, now), `${sources.join('+')} limit ${limit} page ${pages + 1}`).toEqual(
          expected,
        );
        cursor = expected.nextCursor ?? undefined;
        pages++;
      } while (cursor && pages < 12);
    }
}

beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  try {
    expectSameAsOracle(Date.now());
  } finally {
    db.close();
  }
});
it('Follow includes and Unfollow hides, overriding relevance; subscriptions alone do nothing', () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { lastRead: '1600000000.000000' })], db);
  const mentioned = '1700000000.000001',
    quiet = '1700000000.000010';
  h.send([
    slackMessage({ conversation: 'C1', ts: mentioned, from: party('U1'), threadTs: mentioned, replyCount: 1 }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000002',
      from: party('U2'),
      mentionsSelf: true,
      threadTs: mentioned,
    }),
    slackMessage({ conversation: 'C1', ts: quiet, from: party('U1'), threadTs: quiet, replyCount: 1 }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000011', from: party('U2'), threadTs: quiet }),
  ]);
  for (const thread of [mentioned, quiet])
    db.prepare(
      "INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,'C1',?,1,NULL)",
    ).run(h.account, thread);
  const slackScope = { sources: ['slack' as const], accountIds: [] };
  const ref = (parentId: string) => ({
    source: 'slack' as const,
    accountId: h.account,
    nativeConversationId: 'C1',
    parentId,
  });
  // A Slack subscription alone does not admit the quiet discussion.
  expect(listChatThreads(db, { scope: slackScope }).items.map((t) => [t.parentId, t.reasons, t.followState])).toEqual([
    [mentioned, ['mention'], null],
  ]);
  setChatFollow(db, ref(quiet), true, 1);
  setChatFollow(db, ref(mentioned), false, 1);
  const now = 1_700_001_000_000;
  const page = listChatThreads(db, { scope: slackScope }, now);
  expect(page.items.map((t) => [t.parentId, t.reasons, t.followState])).toEqual([[quiet, ['followed'], 'followed']]);
  expect(countChatThreads(db, { scope: slackScope })).toBe(page.total);
  expect(page.total).toBe(1);
  // The badge counts the same discussions: the unfollowed mention's unread reply is not counted.
  expect(page.items.map((t) => t.unread)).toEqual([2]);
  expect(countChatThreads(db, { scope: slackScope, unreadReplies: true }, now)).toBe(1);
  // Brief's choices never write Slack's subscriptions.
  expect(db.prepare('SELECT subscribed FROM slack_threads ORDER BY thread_ts').pluck().all()).toEqual([1, 1]);
  setChatFollow(db, ref(mentioned), true, 2);
  expect(listChatThreads(db, { scope: slackScope }).items.map((t) => [t.parentId, t.reasons])).toEqual([
    [quiet, ['followed']],
    [mentioned, ['followed', 'mention']],
  ]);
  expect(countChatThreads(db, { scope: slackScope, unreadReplies: true }, now)).toBe(2);
});
it('groups nested iMessage replies by their actual root, exposes missing parents and excludes WhatsApp quotes', () => {
  const r = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  seedRecord(db, 'imessage', 'nested', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'reply';
    },
  });
  seedRecord(db, 'imessage', 'orphan', {
    edit: (p) => {
      if (p.source === 'imessage') p.threadOriginatorGuid = 'missing';
    },
  });
  seedRecord(db, 'whatsapp', 'quote', {
    edit: (p) => {
      if (p.source === 'whatsapp') p.quotedMessageId = 'root';
    },
  });
  expect(listChatThreads(db, { scope }).total).toBe(0);
  setChatFollow(
    db,
    { source: 'imessage', accountId: r.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  expect(listChatThreads(db, { scope }).items.map((t) => t.parentId)).toEqual(['root']);
  expect(listChatThreads(db, { scope: { sources: ['whatsapp'], accountIds: [] } }).items).toEqual([]);
});
it('does not expand an unfollowed nested iMessage history for its rail count, and bounds the full list read', () => {
  const root = seedRecord(db, 'imessage', 'root');
  db.transaction(() => {
    for (let i = 0; i < 500; i++)
      seedRecord(db, 'imessage', `deep-${i}`, {
        edit: (p) => {
          if (p.source === 'imessage') p.replyToGuid = i ? `deep-${i - 1}` : 'root';
        },
      });
  })();
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    if (text.includes('WITH RECURSIVE')) sql.push(text);
    return prepare(text);
  });
  expect(listChatThreads(db, { scope }).total).toBe(0);
  expect(sql).toEqual([]);
  expect(countChatThreads(db, { scope })).toBe(0);
  setChatFollow(
    db,
    { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  const followedStart = performance.now();
  expect(listChatThreads(db, { scope }).items.map((t) => t.parentId)).toEqual(['root']);
  expect(performance.now() - followedStart).toBeLessThan(10000);
  spy.mockRestore();
  const args = { account: root.account_id };
  for (const statement of sql) {
    const plan = (prepare(`EXPLAIN QUERY PLAN ${statement}`).all(args) as Array<{ detail: string }>).map(
      (row) => row.detail,
    );
    expect(plan).toContain('SCAN ch');
    expect(plan).toContain('SEARCH p USING INDEX imessage_native_guid (account_id=? AND chat_guid=? AND guid=?)');
    expect(plan.some((row) => /^SCAN p\b/.test(row))).toBe(false);
  }
}, 30000);
it('follows a sparse native discussion without expanding unrelated nested replies and preserves ancestry semantics', () => {
  const root = seedRecord(db, 'imessage', 'follow-root');
  db.transaction(() => {
    for (let i = 0; i < 5000; i++)
      seedRecord(db, 'imessage', `unrelated-${i}`, {
        edit: (p) => {
          if (p.source === 'imessage') p.replyToGuid = i % 100 ? `unrelated-${i - 1}` : `missing-${i / 100}`;
        },
      });
    for (let i = 1; i <= 102; i++)
      seedRecord(db, 'imessage', `held-${i}`, {
        edit: (p) => {
          if (p.source === 'imessage') p.replyToGuid = i === 1 ? 'follow-root' : `held-${i - 1}`;
        },
      });
    seedRecord(db, 'imessage', 'other-origin', {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.replyToGuid = 'follow-root';
          p.threadOriginatorGuid = 'other-root';
        }
      },
    });
  })();
  const ref = {
    source: 'imessage' as const,
    accountId: root.account_id,
    nativeConversationId: 'chat',
    parentId: 'follow-root',
  };
  setChatFollow(db, ref, true, 1);
  const start = performance.now(),
    result = listChatThreads(db, { scope: { sources: ['imessage'], accountIds: [] } });
  expect(result.total).toBe(1);
  expect(result.items[0]).toMatchObject({ parentId: 'follow-root', replies: 101 });
  expect(performance.now() - start).toBeLessThan(10000);
  setChatFollow(db, { ...ref, parentId: 'held-1' }, true, 1);
  const nested = listChatThreads(db, { scope: { sources: ['imessage'], accountIds: [] } }).items;
  // A saved nested target does not reclassify every descendant as its own thread.
  expect(nested.find((t) => t.followTargetId === 'held-1')).toMatchObject({ parentId: 'follow-root', replies: 2 });
}, 15000);
it('counts live relevance evidence and removes a deleted qualifying discussion despite local follow', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000001',
      from: party('U1'),
      threadTs: '1700000000.000001',
      replyCount: 1,
      mentionsSelf: true,
    }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000002',
      from: party('U2'),
      mentionsSelf: true,
      threadTs: '1700000000.000001',
    }),
  ]);
  const ref = {
    source: 'slack' as const,
    accountId: h.account,
    nativeConversationId: 'C1',
    parentId: '1700000000.000001',
  };
  setChatFollow(db, ref, true, 1);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record('message:C1:1700000000.000001').id);
  expect(listChatThreads(db, { scope }).items[0]).toMatchObject({
    replies: 1,
    parentImported: false,
    preview: 'Parent not imported',
  });
  db.prepare("UPDATE source_records SET state='deleted' WHERE account_id=?").run(h.account);
  expect(listChatThreads(db, { scope }).items).toEqual([]);
});
it('a followed discussion whose only held messages are deleted is not listed', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  const quiet = '1700000000.000010';
  h.send([
    slackMessage({ conversation: 'C1', ts: quiet, from: party('U1'), threadTs: quiet, replyCount: 1 }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000011', from: party('U2'), threadTs: quiet }),
  ]);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1', parentId: quiet };
  setChatFollow(db, ref, true, 1);
  expect(countChatThreads(db, { scope })).toBe(1);
  // The parent deleted: the held reply keeps the followed discussion.
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record(`message:C1:${quiet}`).id);
  expect(listChatThreads(db, { scope }).items.map((t) => [t.parentId, t.parentImported])).toEqual([[quiet, false]]);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.record('message:C1:1700000000.000011').id);
  expect(listChatThreads(db, { scope })).toMatchObject({ items: [], total: 0 });
  expect(countChatThreads(db, { scope })).toBe(0);
  expect(countChatThreads(db, { scope, unreadReplies: true })).toBe(0);
  expect(chatFollowOverride(db, ref)).toBe(true);
});
it("equal native ids in two accounts use each account's own follow and self", () => {
  const first = slackHarness([catalogEntry('C1', 'channel')], db),
    second = slackHarness([catalogEntry('C1', 'channel')], db, SECOND);
  const started = '1700000000.000001',
    asked = '1700000000.000010';
  for (const [h, identity] of [
    [first, undefined],
    [second, SECOND],
  ] as const) {
    const id = identity ? { identity } : {};
    const party = (userId: string) => slackParty(userId, null, identity?.team);
    h.send([
      // U0ME is the first account's user and a stranger to the second.
      slackMessage({ conversation: 'C1', ts: started, from: party('U0ME'), threadTs: started, replyCount: 1, ...id }),
      slackMessage({ conversation: 'C1', ts: '1700000000.000002', from: party('U1'), threadTs: started, ...id }),
      // Only the second account's user is mentioned.
      slackMessage({ conversation: 'C1', ts: asked, from: party('U1'), threadTs: asked, replyCount: 1, ...id }),
      slackMessage({
        conversation: 'C1',
        ts: '1700000000.000011',
        from: party('U2'),
        threadTs: asked,
        mentionsSelf: !!identity,
        ...id,
      }),
    ]);
  }
  const listed = (account: string) =>
    listChatThreads(db, { scope: { sources: ['slack'], accountIds: [account] } }).items.map((t) => [
      t.parentId,
      t.reasons,
    ]);
  expect(listed(first.account)).toEqual([[started, ['authored']]]);
  expect(listed(second.account)).toEqual([[asked, ['mention']]]);
  setChatFollow(
    db,
    { source: 'slack', accountId: first.account, nativeConversationId: 'C1', parentId: started },
    false,
    1,
  );
  setChatFollow(
    db,
    { source: 'slack', accountId: second.account, nativeConversationId: 'C1', parentId: started },
    true,
    1,
  );
  expect(listed(first.account)).toEqual([]);
  expect(listed(second.account)).toEqual([
    [asked, ['mention']],
    [started, ['followed']],
  ]);
  expect(countChatThreads(db, { scope: { sources: ['slack'], accountIds: [first.account] } })).toBe(0);
  expect(countChatThreads(db, { scope: { sources: ['slack'], accountIds: [second.account] } })).toBe(2);
});
it('excludes deleted iMessage replies from summaries and does not expose a deleted parent preview', () => {
  const root = seedRecord(db, 'imessage', 'root');
  const reply = seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  setChatFollow(
    db,
    { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(reply.id);
  expect(listChatThreads(db, { scope }).items[0]?.replies).toBe(0);
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(root.id);
  expect(listChatThreads(db, { scope }).items[0]).toMatchObject({
    replies: 0,
    unread: 0,
    parentImported: false,
    preview: 'Parent not imported',
  });
});

it('counts exact held native keys and overrides without any detail, coverage or recursive Followed work', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([
    slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1'), replyCount: 1, mentionsSelf: true }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000002',
      from: party('U1'),
      threadTs: '1700000000.000001',
      subtype: 'thread_broadcast',
    }),
  ]);
  db.prepare("INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,'C1',?,1)").run(
    h.account,
    '1700000000.000001',
  );
  db.prepare("INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,'C1',?,1)").run(
    h.account,
    'metadata-only',
  );
  const r = seedRecord(db, 'imessage', 'saved');
  setChatFollow(
    db,
    { source: 'imessage', accountId: r.account_id, nativeConversationId: 'chat', parentId: 'saved' },
    true,
    1,
  );
  db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(r.id);
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    sql.push(text);
    return prepare(text);
  });
  expect(countChatThreads(db, { scope })).toBe(2);
  expect(sql.join('\n')).not.toMatch(
    /normalized_preview|record_read_state|WITH RECURSIVE|slack_accounts|imessage_chats|count\(CASE/,
  );
  for (const statement of sql.filter((s) => s.includes('slack_threads'))) {
    const plan = prepare(`EXPLAIN QUERY PLAN ${statement}`).all({ account: h.account }) as { detail: string }[];
    expect(
      plan.some((r) => r.detail.includes('slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=?)')),
    ).toBe(true);
    expect(plan.some((r) => /^SCAN m\b/.test(r.detail))).toBe(false);
  }
  spy.mockRestore();
  expect(countChatThreads(db, { scope })).toBe(listChatThreads(db, { scope }).total);
  expect(listChatThreads(db, { scope }).items.find((t) => t.source === 'slack')).toMatchObject({ replies: 1 });
  const firstPage = listChatThreads(db, { scope, limit: 1 });
  expect(listChatThreads(db, { scope, limit: 1, cursor: firstPage.nextCursor! }).items[0]).toMatchObject({
    source: 'imessage',
    newest: 0,
    replies: 0,
    unread: 0,
    parentImported: false,
  });
  setChatFollow(
    db,
    { source: 'slack', accountId: h.account, nativeConversationId: 'C1', parentId: '1700000000.000001' },
    false,
    2,
  );
  // A Brief Unfollow hides the mentioned discussion from the count; following again restores it.
  expect(countChatThreads(db, { scope })).toBe(1);
  setChatFollow(
    db,
    { source: 'slack', accountId: h.account, nativeConversationId: 'C1', parentId: '1700000000.000001' },
    true,
    3,
  );
  expect(countChatThreads(db, { scope })).toBe(2);
  expect(countChatThreads(db, { scope: { sources: [], accountIds: [] } })).toBe(0);
  expect(countChatThreads(db, { scope: { sources: ['whatsapp'], accountIds: [] } })).toBe(0);
  db.prepare("UPDATE source_connections SET enabled=0,phase='idle' WHERE account_id=?").run(h.account);
  expect(countChatThreads(db, { scope })).toBe(2);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(countChatThreads(db, { scope })).toBe(1);
});

it('traverses tied native keys across accounts in bounded replacement pages and hydrates only returned roots', () => {
  db.transaction(() => {
    for (let a = 0; a < 2; a++)
      for (let i = 0; i < 57; i++) {
        const r = seedRecord(db, 'imessage', `a${a}-m${i}`, {
          accountKey: `account${a}`,
          edit: (p) => {
            if (p.source === 'imessage') {
              p.nativeKey = `native${i}`;
              p.timestamp = 100;
            }
          },
        });
        setChatFollow(
          db,
          { source: 'imessage', accountId: r.account_id, nativeConversationId: 'chat', parentId: `native${i}` },
          true,
          1,
        );
      }
  })();
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    sql.push(text);
    return prepare(text);
  });
  const first = listChatThreads(db, { scope }, 200);
  expect(first.items).toHaveLength(20);
  expect(first.total).toBe(114);
  // One page statement per account (refactoring-roadmap-2026-10 R3), none per root.
  const accounts = new Set(first.items.map((t) => t.accountId)).size;
  expect(sql.filter((s) => s.includes('FROM json_each(@roots) j'))).toHaveLength(accounts);
  expect(sql.filter((s) => s.includes('FROM (SELECT m.record_id'))).toHaveLength(0);
  expect(sql.filter((s) => s.includes('SELECT count(*) count,max(m.timestamp)'))).toHaveLength(accounts);
  spy.mockRestore();
  let cursor: string | undefined;
  const keys: string[] = [];
  do {
    const page = listChatThreads(db, { scope, ...(cursor ? { cursor } : {}) }, 200);
    expect(page.items.length).toBeLessThanOrEqual(20);
    keys.push(...page.items.map((t) => JSON.stringify([t.source, t.accountId, t.nativeConversationId, t.parentId])));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(new Set(keys).size).toBe(114);
  expect(keys).toEqual([...keys].sort().reverse());
  expect(countChatThreads(db, { scope })).toBe(114);
  expect(() => listChatThreads(db, { scope, limit: 21 })).toThrow('invalid-chat-limit');
  expect(() =>
    listChatThreads(db, { scope: { sources: ['slack'], accountIds: [] }, cursor: first.nextCursor! }),
  ).toThrow('invalid-chat-cursor');
  expect(() => listChatThreads(db, { scope, cursor: 'broken' })).toThrow();
  const second = listChatThreads(db, { scope }, 200);
  expect(second.items[0]?.conversation).not.toBe(first.items[0]?.conversation);
});

it('keeps count parity for missing, cyclic and bounded native ancestry and saved nested targets', () => {
  for (const [guid, reply, origin] of [
    ['cycle-a', 'cycle-b', null],
    ['cycle-b', 'cycle-a', null],
    ['origin', 'missing', 'actual-root'],
    ['root', null, null],
    ['nested', 'root', null],
  ] as const)
    seedRecord(db, 'imessage', guid, {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.replyToGuid = reply;
          p.threadOriginatorGuid = origin;
        }
      },
    });
  const account = db.prepare("SELECT id FROM source_accounts WHERE source='imessage'").pluck().get() as string;
  for (const parentId of ['root', 'nested', 'cycle-a'])
    setChatFollow(db, { source: 'imessage', accountId: account, nativeConversationId: 'chat', parentId }, true, 1);
  expect(countChatThreads(db, { scope })).toBe(listChatThreads(db, { scope }).total);
  expect(countChatThreads(db, { scope })).toBe(3);
  expect(listChatThreads(db, { scope }).items.some((t) => t.parentId === 'actual-root')).toBe(false);
});

it('bounds detail work for 2,000 Slack threads / 20,000 held messages and seeks native member indexes', () => {
  seedLargeChatThreads(db);
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    sql.push(text);
    return prepare(text);
  });
  const first = listChatThreads(db, { scope }, 1791306000000);
  expect(first.total).toBe(1000);
  expect(first.items).toHaveLength(20);
  expect(first.items.every((t) => t.replies === 9)).toBe(true);
  // No statement per root (refactoring-roadmap-2026-10 R3): the roots statement reads every root's newest message,
  // and one page statement per account reads the listed roots' counts, parents and follow state.
  expect(sql.filter((s) => s.includes('SELECT count(CASE'))).toHaveLength(0);
  const roots = sql.filter((s) => s.startsWith('WITH roots AS MATERIALIZED'));
  expect(roots).toHaveLength(new Set(first.items.map((t) => t.accountId)).size);
  expect(sql.filter((s) => s.includes('FROM json_each(@roots) j'))).toHaveLength(roots.length);
  expect(sql.filter((s) => s.includes('SELECT count(*) count,max(m.timestamp)'))).toHaveLength(
    new Set(first.items.map((t) => JSON.stringify([t.source, t.accountId, t.nativeConversationId]))).size,
  );
  const t = first.items[0]!;
  const plan = prepare(`EXPLAIN QUERY PLAN ${roots[0]}`).all({ account: t.accountId, chatSince: 0 }) as {
    detail: string;
  }[];
  // Each root's replies over the thread index and its parent over the (account, conversation, ts) key, never a scan.
  expect(plan.filter((r) => /^SCAN (m|slack_messages)\b/.test(r.detail))).toEqual([]);
  expect(
    plan.some((r) => r.detail.includes('slack_messages_thread (account_id=? AND conversation_id=? AND thread_ts=?)')),
  ).toBe(true);
  expect(
    plan.some(
      (r) =>
        r.detail.includes('SEARCH m USING INDEX') && r.detail.includes('(account_id=? AND conversation_id=? AND ts=?)'),
    ),
  ).toBe(true);
  spy.mockRestore();
  expect(countChatThreads(db, { scope })).toBe(1000);
  expect(countChatThreads(db, { scope })).toBe(1000);
  expect(listChatThreads(db, { scope }).total).toBe(1000);
  const later = listChatThreads(db, { scope, cursor: first.nextCursor! }, 1791306000000);
  expect(later.items).toHaveLength(20);
  expect(
    new Set(
      [...first.items, ...later.items].map((t) => JSON.stringify([t.accountId, t.nativeConversationId, t.parentId])),
    ).size,
  ).toBe(40);
}, 60000);

it("preserves a nested saved target's follow fallback and SQLite Unicode tie order", () => {
  const root = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'nested', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  setChatFollow(
    db,
    { source: 'imessage', accountId: root.account_id, nativeConversationId: 'chat', parentId: 'nested' },
    true,
    1,
  );
  expect(listChatThreads(db, { scope }).items[0]).toMatchObject({ parentId: 'root' });
  const ids = ['\uE000', '😀'];
  for (let i = 0; i < ids.length; i++) {
    const r = seedRecord(db, 'imessage', `unicode${i}`, {
      edit: (p) => {
        if (p.source === 'imessage') {
          p.nativeKey = ids[i]!;
          p.timestamp = -1;
        }
      },
    });
    setChatFollow(
      db,
      { source: 'imessage', accountId: r.account_id, nativeConversationId: 'chat', parentId: ids[i]! },
      true,
      1,
    );
  }
  const low = listChatThreads(db, { scope, limit: 1 });
  const second = listChatThreads(db, { scope, limit: 1, cursor: low.nextCursor! });
  const third = listChatThreads(db, { scope, limit: 1, cursor: second.nextCursor! });
  expect([second.items[0]?.parentId, third.items[0]?.parentId]).toEqual(['😀', '\uE000']);
  expect(third.nextCursor).toBeNull();
});

it('counts only Threads destinations with an unread held reply, agreeing with the feed', () => {
  const root1 = '1700000100.000001',
    root2 = '1700000200.000001';
  const h = slackHarness([catalogEntry('C1', 'channel', { lastRead: '1800000000.000000' })], db);
  h.send([
    slackMessage({
      conversation: 'C1',
      ts: root1,
      threadTs: root1,
      replyCount: 1,
      from: party('U1'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C1', ts: '1700000101.000001', threadTs: root1, from: party('U2') }),
    slackMessage({
      conversation: 'C1',
      ts: root2,
      threadTs: root2,
      replyCount: 1,
      from: party('U1'),
      mentionsSelf: true,
    }),
    slackMessage({ conversation: 'C1', ts: '1700000201.000001', threadTs: root2, from: party('U2') }),
  ]);
  const thread = db.prepare(
    'INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) VALUES(?,?,?,1,?)',
  );
  thread.run(h.account, 'C1', root1, root1); // reply after the read point: unread
  thread.run(h.account, 'C1', root2, '1700000201.000001'); // read through its reply
  const slackScope = { sources: ['slack' as const], accountIds: [h.account] };
  const now = 1_700_001_000_000;
  expect(countChatThreads(db, { scope: slackScope })).toBe(2);
  expect(countChatThreads(db, { scope: slackScope, unreadReplies: true }, now)).toBe(1);
  const feed = listChatThreads(db, { scope: slackScope }, now).items.filter((t) => t.unread > 0);
  expect(feed).toHaveLength(1);
  expect(feed[0]?.parentId).toBe(root1);
});

it('counts unread-reply destinations over the feed rule without reading parents or WhatsApp, at 1,000 Slack threads', () => {
  seedLargeChatThreads(db);
  const r = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  setChatFollow(
    db,
    { source: 'imessage', accountId: r.account_id, nativeConversationId: 'chat', parentId: 'root' },
    true,
    1,
  );
  // Every third thread read only through its parent: its replies are unread; the rest have no read point (read).
  db.prepare('UPDATE slack_threads SET last_read=thread_ts WHERE rowid % 3 = 0').run();
  const now = 1_700_025_000_000;
  // The feed's own verdict, every page.
  let feedUnread = 0,
    cursor: string | undefined;
  do {
    const page = listChatThreads(db, { scope, ...(cursor ? { cursor } : {}) }, now);
    feedUnread += page.items.filter((t) => t.unread > 0).length;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  expect(feedUnread).toBeGreaterThan(0);
  const prepare = db.prepare.bind(db),
    sql: string[] = [];
  const spy = vi.spyOn(db, 'prepare').mockImplementation((text) => {
    sql.push(text);
    return prepare(text);
  });
  expect(countChatThreads(db, { scope, unreadReplies: true }, now)).toBe(feedUnread);
  spy.mockRestore();
  // Count-only: no parent preview, no conversation label or coverage, no WhatsApp statement.
  expect(sql.join('\n')).not.toMatch(/normalized_preview|whatsapp_|slack_accounts|imessage_chats/);
  // Bounded: one count statement per 200 roots of an account (two Slack accounts of 500, one iMessage), never one per root.
  expect(sql.filter((s) => s.includes('FROM json_each(@roots) j'))).toHaveLength(2 * Math.ceil(500 / 200) + 1);
}, 60000);

// unify-teams-shared-surfaces task 4.4: Teams channel discussions on the shared history, discussion and thread reads.
it('reads a Teams channel post, its reply count, its thread and its follow rules through the shared owners', async () => {
  const { readChatHistory } = await import('./chatConversations');
  const { commitTeamsPage, teamsTestMessage } = await import('../testing/teams');
  const account = commitTeamsPage(db, 'tenant:alex@example.org', {
    conversations: [{ id: 'design', kind: 'channel', teamId: 't', name: 'Design' }],
    messages: [
      teamsTestMessage('design', 'post', 10, { body: 'How should we group the notes?' }),
      teamsTestMessage('design', 'r1', 20, { parent: 'post' }),
      teamsTestMessage('design', 'r2', 30, { parent: 'post', own: true }),
      teamsTestMessage('design', 'quiet', 40),
      teamsTestMessage('design', 'orphan', 50, { parent: 'gone' }),
      ...Array.from({ length: 60 }, (_, i) => teamsTestMessage('design', `p${i}`, 100 + i)),
    ],
  });
  const conversation = { source: 'teams' as const, accountId: account, nativeConversationId: 'design' };
  // The channel history lists posts only, newest window first, and pages older by the shared cursor.
  const newest = readChatHistory(db, { conversation });
  expect(newest.total).toBe(62);
  expect(newest.messages).toHaveLength(50);
  const older = readChatHistory(db, { conversation, cursor: newest.olderCursor! });
  expect(older.messages.map((m) => m.nativeId)).toEqual([
    'post',
    'quiet',
    ...Array.from({ length: 10 }, (_, i) => `p${i}`),
  ]);
  expect(older.messages[0]).toMatchObject({ replyCount: 2, parentId: null });
  expect(older.messages[1]).toMatchObject({ replyCount: null });
  expect(older.messages[0]!.detail).toMatchObject({ source: 'teams', conversation: { kind: 'channel' } });
  // The thread read returns the root and its replies; a reply names its root as parent.
  const thread = readChatHistory(db, { conversation, parentId: 'post' });
  expect(thread.messages.map((m) => [m.nativeId, m.parentId])).toEqual([
    ['post', null],
    ['r1', 'post'],
    ['r2', 'post'],
  ]);
  expect(thread).toMatchObject({ parentImported: true, incompleteContext: false });
  // A reply whose root Brief does not hold reports the root unavailable.
  expect(readChatHistory(db, { conversation, parentId: 'gone' })).toMatchObject({
    parentImported: false,
    incompleteContext: true,
  });
  // Threads: the user's own reply makes the discussion relevant; a Brief Unfollow hides it and Follow adds another.
  const scope = { sources: ['teams' as const], accountIds: [] };
  expect(listChatThreads(db, { scope }).items.map((t) => [t.parentId, t.reasons])).toEqual([['post', ['replied']]]);
  setChatFollow(db, { ...conversation, parentId: 'post' }, false, 1);
  setChatFollow(db, { ...conversation, parentId: 'quiet' }, true, 1);
  expect(chatFollowOverride(db, { ...conversation, parentId: 'post' })).toBe(false);
  expect(
    db.prepare("SELECT parent_id,followed FROM chat_follow_overrides WHERE source='teams' ORDER BY parent_id").all(),
  ).toEqual([
    { parent_id: 'post', followed: 0 },
    { parent_id: 'quiet', followed: 1 },
  ]);
  expect(listChatThreads(db, { scope }).items.map((t) => [t.parentId, t.followState])).toEqual([['quiet', 'followed']]);
  expect(countChatThreads(db, { scope })).toBe(1);
  expect(() => setChatFollow(db, { ...conversation, parentId: 'never' }, true, 1)).toThrow('chat-discussion-missing');
});
