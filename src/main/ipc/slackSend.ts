import type { Db } from '../../db';
import { slackSendAttemptAccount, slackSendDraftAccount } from '../../db/slack/slackSendAttempts';
import { requireChatAccount } from '../../db/chat/chatLocalState';
import type { SlackSendAction, SlackSendAttempt } from '../../shared/web/slackSend';
import type { ReaderPort } from '../workers/reader-protocol';
import type { DomainHandlers } from './registry';
import { fencedRead } from './accountFence';

export function createSlackSendIpc(deps: {
  db: () => Db | undefined;
  reader: () => ReaderPort;
  action: (action: SlackSendAction) => Promise<SlackSendAttempt>;
}) {
  const need = () => {
    const db = deps.db();
    if (!db) throw new Error('slack-send-unavailable');
    return db;
  };
  const check = (ids: Array<string | null>) => {
    for (const id of ids) if (id) requireChatAccount(need(), 'slack', id);
  };
  const fence = { need, reader: deps.reader, check, removing: 'chat-account-removing' };
  return {
    slackSendDraftAttempt: async (_e, draftId) => {
      const account = slackSendDraftAccount(need(), draftId);
      if (!account) return null;
      return fencedRead(fence, [account], 'getSlackSendDraftAttempt', draftId);
    },
    slackSendAction: (_e, action) => deps.action(action),
    slackSendAttempt: async (_e, id) => {
      const account = slackSendAttemptAccount(need(), id);
      if (!account) return null;
      return fencedRead(fence, [account], 'getSlackSendAttempt', id);
    },
    slackSendAttempts: (_e, request) => fencedRead(fence, [request.accountId], 'listSlackSendAttempts', request),
    slackMentionSuggestions: (_e, request) =>
      fencedRead(fence, [request.accountId], 'slackMentionSuggestions', request),
    slackEmojiCatalog: (_e, request) => fencedRead(fence, [request.accountId], 'slackEmojiCatalog', request),
  } satisfies DomainHandlers;
}
