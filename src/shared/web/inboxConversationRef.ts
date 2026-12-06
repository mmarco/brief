import type { InboxSource } from './types/sourceInspection';

/** A native key is meaningful only in its exact source/account. */
export interface InboxConversationRef {
  source: InboxSource;
  accountId: string;
  identity: { kind: 'native' | 'record'; id: string };
}
export type StarOrigin = 'gmail' | 'apple-mail' | 'outlook-mail' | 'slack' | 'whatsapp' | 'brief';
