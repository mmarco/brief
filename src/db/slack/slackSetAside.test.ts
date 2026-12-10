import { afterEach, describe, expect, it } from 'vitest';
import { recordSetAside } from '../source/sourceSetAside';
import { sourceSetAsideCounts, sourceSetAsideList, SOURCE_SET_ASIDE_ADAPTERS } from '../source/sourceSetAsideReads';
import { catalogEntry, slackHarness, type SlackHarness } from '../testing/slack';
import {
  markSlackConversationRefused,
  resetSlackRefusals,
  setSlackSelection,
  slackRefusalBackoffMs,
} from './slackConversations';
import { markSlackThreadsRefused } from './slackThreads';
import { slackSetAside } from './slackSetAside';

const NOW = 1_800_000_000_000;

let h: SlackHarness | null = null;
afterEach(() => {
  h?.db.close();
  h = null;
});

function workspace(): SlackHarness {
  h = slackHarness(['C1', 'C2', 'C3', 'C4'].map((id) => catalogEntry(id, 'channel')));
  setSlackSelection(
    h.db,
    h.account,
    ['C1', 'C2', 'C3'].map((conversationId) => ({ conversationId, selected: true })),
    NOW,
  );
  return h;
}

// Value: protects=Settings counts and lists the conversations and threads that Slack keeps aside in its own columns
// (make-source-imports-resilient D8); fails_when=the adapter gives nothing, counts a conversation that is not chosen,
// or gives another wait than Slack's own; why_new=task 9.3; seam=none
describe('the Slack set-aside adapter (make-source-imports-resilient 9.3)', () => {
  it('reports 2 refused conversations, with their own wait as the next try', () => {
    const { db, account } = workspace();
    markSlackConversationRefused(db, account, 'C1', 'restricted_action', NOW);
    markSlackConversationRefused(db, account, 'C2', 'slack-conversation-unavailable', NOW + 10);
    markSlackConversationRefused(db, account, 'C2', 'slack-conversation-unavailable', NOW + 20);
    // A conversation that is not chosen is not imported, so it is not set aside.
    markSlackConversationRefused(db, account, 'C4', 'restricted_action', NOW);
    expect(slackSetAside.counts(db, account)).toEqual({ conversation: 2 });
    expect(slackSetAside.list(db, account)).toEqual([
      {
        kind: 'conversation',
        reasonCode: 'slack-forbidden',
        firstFailedAt: NOW,
        nextTryAt: NOW + slackRefusalBackoffMs(1),
      },
      {
        kind: 'conversation',
        reasonCode: 'slack-conversation-unavailable',
        firstFailedAt: NOW + 20,
        nextTryAt: NOW + 20 + slackRefusalBackoffMs(2),
      },
    ]);
  });

  it('counts refused threads as threads, and none after the user gives Slack a fresh chance', () => {
    const { db, account } = workspace();
    markSlackThreadsRefused(db, account, [{ conversationId: 'C3', threadTs: '1700000000.000100', code: 'x' }], NOW);
    expect(slackSetAside.counts(db, account)).toEqual({ thread: 1 });
    expect(slackSetAside.list(db, account)).toEqual([
      { kind: 'thread', reasonCode: 'slack-forbidden', firstFailedAt: NOW, nextTryAt: NOW + slackRefusalBackoffMs(1) },
    ]);
    resetSlackRefusals(db, account);
    expect(slackSetAside.counts(db, account)).toEqual({});
    expect(slackSetAside.list(db, account)).toEqual([]);
  });

  it('is the Slack adapter of the set-aside reads, and adds the messages of the shared table', () => {
    const { db, account } = workspace();
    expect(SOURCE_SET_ASIDE_ADAPTERS.slack).toBe(slackSetAside);
    markSlackConversationRefused(db, account, 'C1', 'slack-conversation-unreadable', NOW);
    recordSetAside(
      db,
      account,
      [{ kind: 'message', key: 'message:C2:1700000000.000100', containerKey: 'C2', code: 'slack-message-unreadable' }],
      NOW - 5,
    );
    expect(sourceSetAsideCounts(db, account, 'slack')).toEqual({ message: 1, conversation: 1 });
    expect(sourceSetAsideList(db, account, 'slack').map((e) => [e.kind, e.reasonCode])).toEqual([
      ['message', 'slack-message-unreadable'],
      ['conversation', 'slack-conversation-unreadable'],
    ]);
  });
});
