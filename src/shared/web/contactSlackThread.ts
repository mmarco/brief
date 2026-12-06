import type { ChatHistory, ChatMessage, SourceDiscussionRef } from './chat.js';

export interface ContactSlackThreadRequest {
  contactId: string;
  recordId: string;
  generation?: number | undefined;
  cursor?: string | undefined;
  direction?: 'older' | 'newer' | undefined;
  limit: number;
}

export interface ContactSlackThread {
  discussion: SourceDiscussionRef;
  generation: number;
  history: ChatHistory;
  original: ChatMessage | null;
  focusedRecordId: string;
}
