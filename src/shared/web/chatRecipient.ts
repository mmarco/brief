import { SOURCE_DESCRIPTORS, type SourceKind } from './sourceDescriptors';

/** Renderer-safe recipient identity shared by Chat and WhatsApp preparation. */
export type ChatSource = {
  [K in SourceKind]: (typeof SOURCE_DESCRIPTORS)[K]['chat'] extends true ? K : never;
}[SourceKind];

export interface ChatRecipient {
  source: ChatSource;
  accountId: string;
  nativeId: string;
  kind: 'slack-user' | 'phone' | 'email' | 'handle';
  label: string;
  contactId: string | null;
}

/** One provider conversation. Here, beside ChatSource, so the shared Contact types can name it without importing chat.ts. */
export interface SourceConversationRef {
  source: ChatSource;
  accountId: string;
  nativeConversationId: string;
}

/** Current local account-owned fact, checked again before a held recipient is used. */
export interface RecipientWitness {
  kind: 'profile' | 'catalog' | 'member' | 'record';
  id: string;
  ordinal: number;
  revision: number;
}
