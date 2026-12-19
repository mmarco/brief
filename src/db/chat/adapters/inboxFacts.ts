import type { ChatSource } from '../../../shared/web/chat';
import type { ChatSourceAdapter } from './types';
import { imessageInboxFacts } from './imessageInbox';
import { whatsappInboxFacts } from './whatsappInbox';
import { slackInboxFacts } from './slackInbox';
import { teamsInboxFacts } from './teamsInbox';

/** The adapter's SQL facts can load before the heavier Chat reader modules. */
export const CHAT_ADAPTERS: Record<
  ChatSource,
  Pick<
    ChatSourceAdapter,
    | 'unreadSql'
    | 'providerUnreadSql'
    | 'inboxWhere'
    | 'messageFacts'
    | 'attentionIncomingSql'
    | 'attentionIncompleteSql'
    | 'outgoingWhere'
  >
> = {
  imessage: imessageInboxFacts,
  whatsapp: whatsappInboxFacts,
  slack: slackInboxFacts,
  teams: teamsInboxFacts,
};
