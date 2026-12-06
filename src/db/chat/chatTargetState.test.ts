import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { setChatFavorite, setChatFollow } from './chatLocalState';
import { chatDiscussionState, chatFavoriteState } from './chatTargetState';
import { slackHarness, slackMessage, catalogEntry, party } from '../testing/slack';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());
it('reads exact native favorite state and native discussion roots/default/override without changing provider metadata', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  h.send([slackMessage({ conversation: 'C1', ts: '1700000000.000001', from: party('U1'), replyCount: 2 })]);
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' },
    target = { kind: 'conversation' as const, conversation: ref },
    discussion = { ...ref, parentId: '1700000000.000001' };
  expect(chatFavoriteState(db, target)).toBe(false);
  setChatFavorite(db, target, true, 1);
  expect(chatFavoriteState(db, target)).toBe(true);
  setChatFavorite(db, target, false, 2);
  expect(chatFavoriteState(db, target)).toBe(false);
  expect(chatDiscussionState(db, discussion)).toEqual({ parentId: discussion.parentId, followed: false });
  setChatFollow(db, discussion, true, 3);
  expect(chatDiscussionState(db, discussion).followed).toBe(true);
  const i = seedRecord(db, 'imessage', 'root');
  seedRecord(db, 'imessage', 'reply', {
    edit: (p) => {
      if (p.source === 'imessage') p.replyToGuid = 'root';
    },
  });
  expect(
    chatDiscussionState(db, {
      source: 'imessage',
      accountId: i.account_id,
      nativeConversationId: 'chat',
      parentId: 'reply',
    }),
  ).toEqual({ parentId: 'root', followed: false });
  const w = seedRecord(db, 'whatsapp', 'quote');
  expect(() =>
    chatDiscussionState(db, {
      source: 'whatsapp',
      accountId: w.account_id,
      nativeConversationId: '14155552671@s.whatsapp.net',
      parentId: 'quote',
    }),
  ).toThrow('chat-discussion-unsupported');
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(h.account);
  expect(() => chatFavoriteState(db, target)).toThrow('chat-account-removing');
});
it('a Slack discussion reads as followed exactly when Threads shows it, never from the Slack subscription alone', () => {
  const h = slackHarness([catalogEntry('C1', 'channel')], db);
  const quiet = '1700000000.000001',
    mentioned = '1700000000.000010';
  h.send([
    slackMessage({ conversation: 'C1', ts: quiet, from: party('U1'), threadTs: quiet, replyCount: 1 }),
    slackMessage({ conversation: 'C1', ts: '1700000000.000002', from: party('U2'), threadTs: quiet }),
    slackMessage({ conversation: 'C1', ts: mentioned, from: party('U1'), threadTs: mentioned, replyCount: 1 }),
    slackMessage({
      conversation: 'C1',
      ts: '1700000000.000011',
      from: party('U2'),
      threadTs: mentioned,
      mentionsSelf: true,
    }),
  ]);
  db.prepare("INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed) VALUES(?,'C1',?,1)").run(
    h.account,
    quiet,
  );
  const ref = { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' };
  // Subscribed in Slack but not relevant: not shown, so the discussion view offers Follow.
  expect(chatDiscussionState(db, { ...ref, parentId: quiet })).toEqual({ parentId: quiet, followed: false });
  // Relevant without a subscription: shown, so it offers Unfollow.
  expect(chatDiscussionState(db, { ...ref, parentId: mentioned })).toEqual({ parentId: mentioned, followed: true });
  setChatFollow(db, { ...ref, parentId: quiet }, true, 1);
  setChatFollow(db, { ...ref, parentId: mentioned }, false, 1);
  expect(chatDiscussionState(db, { ...ref, parentId: quiet }).followed).toBe(true);
  expect(chatDiscussionState(db, { ...ref, parentId: mentioned }).followed).toBe(false);
});

// Value: protects=the Chat favorite control reads the effective conversation Favorite: a Slack star without an opt-out
// sets it, Remove favorite clears it through the opt-out, and a catalog check does not set it again (chat-favorites
// delta); fails_when=chatFavoriteState reads chat_favorites alone; why_new=unify-inbox-stars 3.3; seam=none
it('reads a provider-only Slack favorite as set until it is removed in Brief, through a catalog check', async () => {
  const h = slackHarness([catalogEntry('C1', 'channel', { starred: true })], db);
  const { upsertSlackCatalog } = await import('../slack/slackConversations');
  const target = {
    kind: 'conversation' as const,
    conversation: { source: 'slack' as const, accountId: h.account, nativeConversationId: 'C1' },
  };
  expect(chatFavoriteState(db, target)).toBe(true);
  setChatFavorite(db, target, false, 1);
  expect(chatFavoriteState(db, target)).toBe(false);
  upsertSlackCatalog(db, h.account, [catalogEntry('C1', 'channel', { starred: true })], 2);
  expect(chatFavoriteState(db, target)).toBe(false);
  setChatFavorite(db, target, true, 3);
  expect(chatFavoriteState(db, target)).toBe(true);
});
