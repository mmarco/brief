import { useMemo, type MutableRefObject } from 'react';
import type { HeldThreadSelection, ThreadChatWindow, ThreadEmailWindow } from '../../../../shared/web/askThreadReader';
import type {
  InboxChatHistory,
  InboxEmailHistory,
  InboxTargetRequest,
} from '../../../../shared/web/inboxConversations';
import type { InspectionDetail, InspectionItem, MailParticipant } from '../../../../shared/web/sourceInspection';
import type { DmHeadingParticipant, SourceConversation } from '../../../../shared/web/chat';
import { brief } from '../../lib/brief';
import { freshInboxRead } from '../../hooks/useInboxConversationPages';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';

export interface ConversationReaderPort {
  readChat(window: ThreadChatWindow, lane?: 'foreground' | 'background'): Promise<InboxChatHistory>;
  readEmail(window: ThreadEmailWindow, lane?: 'foreground' | 'background'): Promise<InboxEmailHistory>;
  inspect(recordId: string, lane?: 'foreground' | 'background'): Promise<InspectionDetail | null>;
}
export interface ReaderHeading {
  recordId: string;
  title: string;
  headingParticipants?: DmHeadingParticipant[] | undefined;
  headingTail?: string | undefined;
  source: SourceKind;
  accountLabel: string | null;
  /** Native chat kind for the Messages reader's subordinate source context. */
  conversationKind?: 'direct' | 'group' | 'channel' | 'private' | undefined;
  timestamp: number | null;
  mail?:
    | {
        origin?: { source: SourceKind; accountId?: string | null | undefined };
        participants: MailParticipant[];
        accountAddress: string | null;
      }
    | undefined;
}
interface ReaderCallbacks {
  onHeading?: ((header: ReaderHeading | null) => void) | undefined;
  sessionKey?: string | undefined;
  onRecord(row: InspectionItem): void;
  onDisplayed(id: string): void;
  onReadChoice(id: string): void | ((saved: boolean) => void);
  /** Holds the target pin's stop while it runs; the reader's reply box calls it on its first edit (useTargetPin). */
  stopRef?: MutableRefObject<(() => void) | null> | undefined;
  /** Chat: the open conversation as its history read it, and the thread parent when the target is a reply. */
  onConversation?: ((opened: ReaderConversation) => void) | undefined;
  /** Email: the thread's held rows as the history read them, for the reader's reply box (its target and drafts). */
  onThread?: ((thread: ReaderThread) => void) | undefined;
}
export interface ReaderThread {
  accountId: string;
  /** The held messages in the history's window, oldest first. */
  rows: InspectionItem[];
  /** The reader's own detail read, for telling the user's drafts from sent mail. */
  inspect: ConversationReaderPort['inspect'];
}
export interface ReaderConversation {
  conversation: SourceConversation;
  threadParent: string | null;
}
export interface ConversationReaderProps extends ReaderCallbacks {
  selection: HeldThreadSelection;
  port: ConversationReaderPort;
  contextLabel?: string | undefined;
  /** Open the selected chat original with its replies disclosed (Inbox Threads; consolidate-inbox-filters). */
  discloseReplies?: boolean | undefined;
}
export interface InboxReaderProps extends ReaderCallbacks {
  request: InboxTargetRequest;
}
/** Keep Inbox's qualifier boundary while both hosts use the same presentation. */
export function useConversationReaderProps(props: ConversationReaderProps | InboxReaderProps): ConversationReaderProps {
  const key = 'request' in props ? JSON.stringify(props.request) : null;
  const port = useMemo<ConversationReaderPort | null>(() => {
    if (key === null) return null;
    const request = JSON.parse(key) as InboxTargetRequest;
    return {
      readChat: (window, lane = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).inboxChatHistory({ ...request, ...window }),
      readEmail: (window, lane = 'foreground') =>
        (lane === 'background' ? brief('background') : brief()).inboxEmailHistory({ ...request, ...window }),
      inspect: (recordId, lane = 'foreground') =>
        freshInboxRead(() =>
          (lane === 'background' ? brief('background') : brief()).inspectInboxContext({
            ...request,
            recordId,
            context: true,
          }),
        ),
    };
  }, [key]);
  if (!('request' in props)) return props;
  return {
    ...props,
    selection: { recordId: props.request.recordId, conversation: props.request.conversation! },
    port: port!,
    sessionKey: `inbox:${props.sessionKey ?? ''}`,
    contextLabel: props.request.context ? 'context' : 'Inbox',
    discloseReplies: props.request.scope.view === 'threads',
  };
}
