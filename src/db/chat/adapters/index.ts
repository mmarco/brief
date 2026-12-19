import type { ChatSource } from '../../../shared/web/chat';
import type { ChatSourceAdapter } from './types';
import { slackChatAdapter } from './slack';
import { whatsappChatAdapter } from './whatsapp';
import { imessageChatAdapter } from './imessage';
import { teamsChatAdapter } from './teams';

export const CHAT_ADAPTERS: Record<ChatSource, ChatSourceAdapter> = {
  slack: slackChatAdapter,
  whatsapp: whatsappChatAdapter,
  imessage: imessageChatAdapter,
  teams: teamsChatAdapter,
};
