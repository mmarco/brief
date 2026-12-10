/** What every screen's frame reads: the sidebar's Inbox counts, saved navigation and the boot banner. */
import type { PreviewHandlers } from '../bridge.js';
import { ACCOUNTS } from './cast.js';

export const shellHandlers: PreviewHandlers = {
  getBootBanner: () => null,
  // The browser session (add-browser-session-sources): no upgrade notice and no account that needs sign-in.
  browserUpgradeNotice: () => null,
  browserRepairCandidates: () => ({ count: 0, candidates: [] }),
  // No signed-in account waits for the user's choice (D3).
  browserSignedInChoices: () => [],
  // No sign-in runs: each connect block shows its first state (clarify-source-connection-settings D1).
  browserSignInProgress: () => [],
  inboxNavigation: () => ({ choice: { kind: 'all' }, filtersShown: false, filtersRowShown: true, sort: 'newest' }),
  accountMode: () => ({ mode: 'all', kinds: [] }),
  chatNavigation: () => ({ mode: 'brief', sources: [], accountIds: [], hiddenAccountIds: [] }),
  listChats: () => ({ rows: [], nextCursor: null }),
  inboxFilterCounts: () => [
    {
      accountId: ACCOUNTS.gmail.id,
      source: 'gmail',
      all: 184,
      unread: 7,
      threadsWithNewReplies: 2,
      starred: 5,
      drafts: 1,
      sent: 62,
    },
    {
      accountId: ACCOUNTS.slack.id,
      source: 'slack',
      all: 96,
      unread: 4,
      threadsWithNewReplies: 3,
      starred: 1,
      drafts: 0,
      sent: 40,
    },
    {
      accountId: ACCOUNTS.imessage.id,
      source: 'imessage',
      all: 58,
      unread: 2,
      threadsWithNewReplies: 0,
      starred: 0,
      drafts: 0,
      sent: 21,
    },
  ],
};
