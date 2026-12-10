import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import {
  activateSlack,
  finishSlackCheck,
  markSlackSessionLost,
  parseSlackAccountKey,
  pauseSlack,
  setSlackWindow,
  slackAccount,
  slackAccountKey,
  slackLowerBound,
  forgetSlackStore,
} from './slackAccounts';
import {
  markSlackConversationRefused,
  markSlackUnavailable,
  markSlackWalkProgress,
  setSlackSelection,
  SLACK_REFUSAL_RESET_AT,
  slackConversation,
  slackConversationsToWalk,
  slackFirstImportDone,
  slackPickerRows,
  upsertSlackCatalog,
  type SlackCatalogInput,
} from './slackConversations';
import { walkedThrough } from '../testing/slack';
import { markSlackThreadsRefused, slackRefusedThreadsToRetry, slackThreadRefusals } from './slackThreads';

const NOW = Date.UTC(2026, 9, 1);
const base = {
  teamId: 'T0ACME',
  userId: 'U0ME',
  teamName: 'Acme',
  teamUrl: 'https://acme.slack.com/',
  enterpriseId: null,
  windowDays: 90,
  now: NOW,
};
const conv = (
  id: string,
  kind: SlackCatalogInput['kind'],
  over: Partial<SlackCatalogInput> = {},
): SlackCatalogInput => ({
  conversationId: id,
  kind,
  name: id.toLowerCase(),
  dmUserId: null,
  member: true,
  archived: false,
  starred: false,
  muted: false,
  priority: null,
  memberCount: null,
  sectionId: null,
  sectionName: null,
  lastRead: null,
  latest: null,
  mentionCount: null,
  fromMe: null,
  mentions: null,
  suggestionTs: null,
  ...over,
});

describe('Slack accounts', () => {
  it('keys an account by workspace and user and refuses anything else', () => {
    expect(slackAccountKey('T0ACME', 'U0ME')).toBe('slack:T0ACME:U0ME');
    expect(parseSlackAccountKey('slack:T0ACME:U0ME')).toEqual({ teamId: 'T0ACME', userId: 'U0ME' });
    expect(() => slackAccountKey('acme', 'U0ME')).toThrow();
  });

  it('activates a workspace with a new store, keeps it on Sign in again, and runs two side by side', () => {
    const db = open(':memory:');
    const a = activateSlack(db, base);
    expect(a).toMatchObject({ key: 'slack:T0ACME:U0ME', newStore: true });
    markSlackSessionLost(db, a.id, a.storeEpoch, NOW);
    pauseSlack(db, a.id, NOW + 900_000);
    const again = activateSlack(db, base);
    expect(again).toMatchObject({ id: a.id, storeEpoch: a.storeEpoch, newStore: false });
    expect(slackAccount(db, a.id)).toMatchObject({ session_lost_at: null, paused_until: null });
    const b = activateSlack(db, { ...base, teamId: 'T0COMM', teamName: 'Community' });
    expect(b.id).not.toBe(a.id);
    expect(getSourceConnection(db, a.id).enabled).toBeTruthy();
    forgetSlackStore(db, a.id);
    const fresh = activateSlack(db, base);
    expect(fresh.newStore).toBe(true);
    expect(fresh.storeEpoch).not.toBe(a.storeEpoch);
  });

  it('freezes the window start once, and a wider window walks every conversation again', () => {
    const db = open(':memory:');
    const a = activateSlack(db, base);
    expect(slackLowerBound(db, a.id, NOW)).toBe(NOW - 90 * 86_400_000);
    expect(slackLowerBound(db, a.id, NOW + 86_400_000)).toBe(NOW - 90 * 86_400_000);
    upsertSlackCatalog(db, a.id, [conv('D1', 'im')], NOW);
    walkedThrough(db, a.id, 'D1', { imported: '1700000000.000100', now: NOW });
    expect(slackFirstImportDone(db, a.id)).toBe(true);
    setSlackWindow(db, a.id, 365, NOW);
    expect(slackLowerBound(db, a.id, NOW)).toBe(NOW - 365 * 86_400_000);
    expect(slackFirstImportDone(db, a.id)).toBe(false);
  });

  // Value: protects=a workspace signed in again with a new store walks every kept conversation again from the top, since none of the old store's walk marks (the walk's own oldest and newest points and an import still owed included) hold for it; fails_when=the new-store reset leaves walked_oldest (the first walk of the new store starts below it and never reads what lies above), walked_newest or import_since; why_new=walked_oldest is new (pass-3 review of add-slack-source), walked_newest and import_since (e1d080e1 review); seam=none
  it("a new store forgets the old store's walk marks, the walk's own oldest point included", () => {
    const db = open(':memory:');
    const a = activateSlack(db, base);
    upsertSlackCatalog(db, a.id, [conv('D1', 'im')], NOW);
    walkedThrough(db, a.id, 'D1', { imported: '1700000000.000100', now: NOW });
    markSlackWalkProgress(
      db,
      a.id,
      'D1',
      { oldest: '1690000000.000000', newest: '1700000000.000100', latest: null, importSince: '1690000000.000000' },
      NOW,
    );
    forgetSlackStore(db, a.id);
    expect(activateSlack(db, base).newStore).toBe(true);
    expect(slackConversation(db, a.id, 'D1')).toMatchObject({
      imported_mark: null,
      reached_window: 0,
      walked_oldest: null,
      walked_newest: null,
      import_since: null,
    });
  });

  // Value: protects=a wider window never moves the frozen window start later (a start frozen long ago is earlier than "now less the wider window"), which would narrow what is imported and walk every conversation again for nothing; fails_when=widenOrNarrow sets lower_bound to now less the new window without comparing, or resets the first import and the walks when the start does not move earlier; why_new=pass-3 review finding on add-slack-source; seam=none
  it('keeps a start frozen long ago when the wider window would start after it, and walks again only when it moves earlier', () => {
    const db = open(':memory:');
    const a = activateSlack(db, base);
    const frozen = NOW - 90 * 86_400_000;
    expect(slackLowerBound(db, a.id, NOW)).toBe(frozen);
    upsertSlackCatalog(db, a.id, [conv('D1', 'im')], NOW);
    walkedThrough(db, a.id, 'D1', { imported: '1700000000.000100', now: NOW });
    finishSlackCheck(db, a.id, a.generation, true, NOW);
    // 400 days on, 365 days back starts 35 days after the frozen start: nothing moves, nothing is walked again.
    const later = NOW + 400 * 86_400_000;
    setSlackWindow(db, a.id, 365, later);
    expect(slackAccount(db, a.id)).toMatchObject({ window_days: 365, lower_bound: frozen, first_import_done_at: NOW });
    expect(slackFirstImportDone(db, a.id)).toBe(true);
    expect(slackConversationsToWalk(db, a.id, NOW)).toEqual([]);
    // A window reaching further back than the frozen start moves it earlier and walks every conversation again.
    setSlackWindow(db, a.id, 730, later);
    expect(slackAccount(db, a.id)).toMatchObject({
      window_days: 730,
      lower_bound: later - 730 * 86_400_000,
      first_import_done_at: null,
    });
    expect(slackConversationsToWalk(db, a.id, NOW).map((c) => c.conversation_id)).toEqual(['D1']);
  });
});

describe('Slack conversation selection', () => {
  it('selects DMs and group DMs by default, channels only by the user, and keeps a deselection', () => {
    const db = open(':memory:');
    const { id } = activateSlack(db, base);
    upsertSlackCatalog(
      db,
      id,
      [conv('D1', 'im'), conv('G1', 'mpim'), conv('C1', 'channel', { starred: true }), conv('C2', 'channel')],
      NOW,
    );
    expect(slackConversationsToWalk(db, id, NOW).map((c) => c.conversation_id)).toEqual(['D1', 'G1']);
    setSlackSelection(
      db,
      id,
      [
        { conversationId: 'C1', selected: true },
        { conversationId: 'D1', selected: false },
      ],
      NOW,
    );
    upsertSlackCatalog(db, id, [conv('D1', 'im'), conv('D2', 'im')], NOW + 1);
    expect(
      slackConversationsToWalk(db, id, NOW)
        .map((c) => c.conversation_id)
        .sort(),
    ).toEqual(['C1', 'D2', 'G1']);
  });

  it('walks only what changed after the first import, and stops walking an unavailable conversation', () => {
    const db = open(':memory:');
    const { id } = activateSlack(db, base);
    upsertSlackCatalog(
      db,
      id,
      [conv('D1', 'im', { latest: '1700000100.000100' }), conv('D2', 'im', { latest: '1700000100.000100' })],
      NOW,
    );
    walkedThrough(db, id, 'D1', { imported: '1700000100.000100', now: NOW });
    walkedThrough(db, id, 'D2', { imported: '1700000100.000100', now: NOW });
    expect(slackConversationsToWalk(db, id, NOW)).toEqual([]);
    upsertSlackCatalog(db, id, [conv('D1', 'im', { latest: '1700000200.000100' })], NOW);
    expect(slackConversationsToWalk(db, id, NOW).map((c) => c.conversation_id)).toEqual(['D1']);
    markSlackUnavailable(db, id, 'D1', NOW);
    expect(slackConversationsToWalk(db, id, NOW)).toEqual([]);
  });

  it('ranks the picker by mentions, own messages, priority and recency, with starred channels pre-checked', () => {
    const db = open(':memory:');
    const { id } = activateSlack(db, base);
    const recent = `${Math.floor(NOW / 1000) - 86_400}.000100`;
    upsertSlackCatalog(
      db,
      id,
      [
        conv('C1', 'channel', { name: 'design', starred: true, priority: 0.9, latest: recent }),
        conv('C2', 'channel', { name: 'eng', fromMe: 10, mentions: 4 }),
        conv('C3', 'channel', { name: 'random' }),
        conv('D1', 'im'),
      ],
      NOW,
    );
    const rows = slackPickerRows(db, id, NOW);
    expect(rows.map((r) => r.conversationId)).toEqual(['C2', 'C1', 'C3', 'D1']);
    expect(rows.find((r) => r.conversationId === 'C1')).toMatchObject({ suggested: true, selected: false });
    setSlackSelection(db, id, [{ conversationId: 'C2', selected: true }], NOW);
    expect(slackPickerRows(db, id, NOW).find((r) => r.conversationId === 'C1')).toMatchObject({ suggested: false });
  });
});

// Value: protects=the DM with Slackbot is found in the picker under its name: the real catalog (2026-12-06) gives every
// IM an empty name and the Slackbot IM the user USLACKBOT; fails_when=the Slackbot DM has an empty label; why_new=first
// real app import 2026-12-06 (no row named Slackbot); seam=none
it('labels the DM with Slackbot in the picker, also for a catalog row stored with an empty name', () => {
  const db = open(':memory:');
  const { id } = activateSlack(db, base);
  upsertSlackCatalog(
    db,
    id,
    [conv('D1', 'im', { name: '', dmUserId: 'U0002' }), conv('D2', 'im', { name: '', dmUserId: 'USLACKBOT' })],
    NOW,
  );
  const rows = slackPickerRows(db, id, NOW);
  expect(rows.find((r) => r.conversationId === 'D2')?.name).toBe('Slackbot');
  expect(rows.find((r) => r.conversationId === 'D1')?.name).toBe('');
});

describe('Slack refusals and a fresh chance', () => {
  const refusals = (db: ReturnType<typeof open>, account: string) => ({
    conversations: db
      .prepare(
        'SELECT conversation_id,failed_at,failure_code,failure_count FROM slack_conversations WHERE account_id=? AND failed_at IS NOT NULL ORDER BY 1',
      )
      .all(account),
    threads: db
      .prepare(
        'SELECT conversation_id,thread_ts,failed_at,failure_code,failure_count FROM slack_threads WHERE account_id=? ORDER BY 1,2',
      )
      .all(account),
  });
  const refuseAll = (db: ReturnType<typeof open>, account: string): void => {
    for (let n = 0; n < 3; n++)
      for (const id of ['C1', 'C2']) markSlackConversationRefused(db, account, id, 'restricted_action', NOW);
    markSlackThreadsRefused(
      db,
      account,
      [
        { conversationId: 'C1', threadTs: '1758000000.000100', code: 'ekm_access_denied' },
        { conversationId: 'C2', threadTs: '1758000001.000100', code: 'ekm_access_denied' },
      ],
      NOW,
    );
  };
  const seed = () => {
    const db = open(':memory:');
    const a = activateSlack(db, base);
    upsertSlackCatalog(db, a.id, [conv('C1', 'channel'), conv('C2', 'channel')], NOW);
    setSlackSelection(
      db,
      a.id,
      [
        { conversationId: 'C1', selected: true },
        { conversationId: 'C2', selected: true },
      ],
      NOW,
    );
    refuseAll(db, a.id);
    return { db, a };
  };
  const reset = (conversations: unknown[], threads: Array<{ conversation_id: string; thread_ts: string }>) => ({
    conversations,
    threads: threads.map((t) => ({ ...t, failed_at: SLACK_REFUSAL_RESET_AT, failure_code: null, failure_count: null })),
  });
  const THREADS = [
    { conversation_id: 'C1', thread_ts: '1758000000.000100' },
    { conversation_id: 'C2', thread_ts: '1758000001.000100' },
  ];

  // Value: protects=Sign in again on the same store forgets Slack's earlier refusals of every conversation and thread of the account (a new session may read them), while a thread stays owed by its own row and is read at the next check; fails_when=activateSlack's existing-store path leaves failed_at/failure_code/failure_count, so conversations wait out a 24-hour backoff or stay set aside, or it deletes a thread's retry; why_new=2026-10-05 review finding: refusals survived Sign in again; seam=none
  it('Sign in again on the same store forgets every refusal, and keeps each refused thread owed at once', () => {
    const { db, a } = seed();
    expect(activateSlack(db, base).newStore).toBe(false);
    expect(refusals(db, a.id)).toEqual(reset([], THREADS));
    expect(
      slackConversationsToWalk(db, a.id, NOW)
        .map((c) => c.conversation_id)
        .sort(),
    ).toEqual(['C1', 'C2']);
    expect(slackThreadRefusals(db, a.id, NOW).get(`C1\u0000${THREADS[0]!.thread_ts}`)).toEqual({
      count: 1,
      waiting: false,
    });
    expect(slackRefusedThreadsToRetry(db, a.id, '1700000000.000000', NOW, 20).map((t) => t.threadTs)).toEqual(
      THREADS.map((t) => t.thread_ts),
    );
  });

  // Value: protects=a Sign in that binds a new store (after a keep-Disconnect) forgets Slack's earlier refusals too; fails_when=activateSlack's new-store path leaves the refusal marks the old store's session earned; why_new=2026-10-05 review finding: refusals survived a new store; seam=none
  it('a new store forgets every refusal too', () => {
    const { db, a } = seed();
    forgetSlackStore(db, a.id);
    expect(activateSlack(db, base).newStore).toBe(true);
    expect(refusals(db, a.id)).toEqual(reset([], THREADS));
  });

  // Value: protects=picking a conversation again in the picker (it was not selected) forgets Slack's refusals of it and its threads, and only of it; saving the picker with it still selected forgets nothing; fails_when=setSlackSelection leaves the re-selected conversation set aside, resets other conversations, or resets on every save (defeating the backoff); why_new=2026-10-05 review finding: refusals survived re-selecting a conversation; seam=none
  it("picking a conversation again forgets its refusals and its threads', and only on a re-select", () => {
    const { db, a } = seed();
    const before = refusals(db, a.id);
    // A save that keeps both selected changes nothing.
    setSlackSelection(
      db,
      a.id,
      [
        { conversationId: 'C1', selected: true },
        { conversationId: 'C2', selected: true },
      ],
      NOW + 1,
    );
    expect(refusals(db, a.id)).toEqual(before);
    setSlackSelection(
      db,
      a.id,
      [
        { conversationId: 'C1', selected: false },
        { conversationId: 'C2', selected: true },
      ],
      NOW + 2,
    );
    expect(refusals(db, a.id)).toEqual(before);
    setSlackSelection(
      db,
      a.id,
      [
        { conversationId: 'C1', selected: true },
        { conversationId: 'C2', selected: true },
      ],
      NOW + 3,
    );
    expect(slackConversation(db, a.id, 'C1')).toMatchObject({
      failed_at: null,
      failure_code: null,
      failure_count: null,
    });
    expect(slackConversation(db, a.id, 'C2')).toMatchObject({
      failed_at: NOW,
      failure_code: 'restricted_action',
      failure_count: 3,
    });
    const threads = refusals(db, a.id).threads as Array<{
      conversation_id: string;
      failed_at: number;
      failure_count: number | null;
    }>;
    expect(threads.find((t) => t.conversation_id === 'C1')).toMatchObject({
      failed_at: SLACK_REFUSAL_RESET_AT,
      failure_count: null,
    });
    expect(threads.find((t) => t.conversation_id === 'C2')).toMatchObject({ failed_at: NOW, failure_count: 1 });
  });
});
