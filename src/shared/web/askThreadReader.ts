import type {
  InboxConversationRef,
  InboxChatHistoryRequest,
  InboxEmailHistoryRequest,
  InboxTargetRequest,
} from './inboxConversations';
import type { SourceKind } from './sourceDescriptors';
import type { AppleSourceCardDetail } from './appleSourceCards';
import type { GoogleSourceCardDetail } from './googleSourceCards';
import type { SourceLifecycleStatus } from './sourceLifecycle';

export type ThreadChatWindow = Omit<InboxChatHistoryRequest, keyof InboxTargetRequest>;
export type ThreadEmailWindow = Omit<InboxEmailHistoryRequest, keyof InboxTargetRequest>;
export type AskThreadChatHistoryRequest = AskThreadSelection & ThreadChatWindow;
export type AskThreadEmailHistoryRequest = AskThreadSelection & ThreadEmailWindow;
export type AskThreadInspectionRequest = AskThreadSelection & { recordId: string };

export interface AskThreadSelection {
  chatId: string;
  itemId: string;
  headMessageId: string;
  recordId?: string;
}
export interface HeldThreadSelection {
  recordId: string;
  conversation: InboxConversationRef;
}
export interface HeldThreadTarget extends HeldThreadSelection {
  key: string;
  previousId: string | null;
  nextId: string | null;
  latestId: string;
  messageCount: number;
  accountLabel: string;
}
export interface ContactEmailThreadTarget extends HeldThreadTarget {
  generation?: number;
}
export interface AskContentTarget {
  sourceStatus?: SourceLifecycleStatus;
  recordId: string;
  source: SourceKind;
  accountId: string;
  accountLabel: string;
  card?:
    | { source: 'apple-contacts'; detail: AppleSourceCardDetail; contactId: string | null }
    | { source: 'google-contacts'; detail: GoogleSourceCardDetail; contactId: string | null }
    | {
        source: 'slack';
        detail: { id: string; displayName: string; nativeKey: string; fields: Array<{ label: string; value: string }> };
        contactId: string | null;
      };
}
export type AskThreadTargetResult =
  | { kind: 'thread'; target: HeldThreadTarget }
  | { kind: 'content'; target: AskContentTarget }
  | { kind: 'copy' }
  | {
      kind: 'unavailable';
      /** `record-purged`: the cited record is Deleted from Brief; the pane offers no live or saved-copy fallback. */
      reason: 'selection-unavailable' | 'source-unavailable' | 'record-unavailable' | 'record-purged';
    };
