import type { Db } from '../../index';
import type {
  ChatMute,
  ChatRecipient,
  ChatSource,
  SourceConversation,
  SourceConversationRef,
  SourceDiscussionRef,
} from '../../../shared/web/chat';
import type { InspectionSummary } from '../../../shared/web/sourceInspection';
import type { RecipientWitness } from '../../../shared/web/chatRecipient';
export type { RecipientWitness } from '../../../shared/web/chatRecipient';
import type { RecordContacts, DmHeadingData } from '../../contacts/recordContacts';
import type { ChatDetailAdapter } from './detailTypes';
import type { MessageAttentionType } from '../../../shared/web/attention';

export interface ChatCatalogRow {
  label: string;
  kind: SourceConversation['kind'] | 'im' | 'mpim';
  archived: number;
  selected: number;
  unavailable: number | null;
  muted?: number;
  acquired?: number | null;
  mute_state?: 'unmuted' | 'until' | 'permanent' | null;
  mute_until?: number | null;
  display_name?: string;
  identifier?: string;
  /** Teams: 1 for a meeting chat. */
  meeting?: number;
}
export interface ThreadRootRow {
  nativeConversationId: string;
  parentId: string;
  newest: number;
  members?: string[];
}
export interface ThreadMember {
  id: string;
  native: string;
  order: string;
  revision: number;
}

export interface ChatDiscussionQuery {
  clause: string;
  args: Array<string | number>;
  parentImported: boolean;
  incomplete: boolean;
}

/** Native SQL and catalog facts consumed by the shared Chat reads. */
export interface ChatSourceAdapter {
  source: ChatSource;
  details: ChatDetailAdapter;
  table: string;
  conversation: string;
  native: string;
  order: string;
  parent: string;
  parentColumn: string;
  replyCount: string;
  deleted: string;
  unreadSql: string;
  providerUnreadSql: string;
  inboxWhere: string;
  messageFacts: Partial<Record<MessageAttentionType, string>>;
  attentionIncomingSql: string;
  attentionIncompleteSql: readonly string[];
  directionSql: string;
  outgoingWhere: string;
  liveSystemWhere: string;
  catalogTable: string;
  catalogNative: string;
  catalogLabel: string;
  catalogKind: string;
  recentKind: string;
  recentOrder: string;
  catalogSignatureSql: string;
  recipientIdentitiesSql: string;
  recipientMembersSql: string;
  recipientMembersArgs(accountId: string): string[];
  recipientOwnSql: string;
  recipientOwnArgs(accountId: string): string[];
  recipientNativeColumn: string;
  recipientChatColumn: string;
  recipientStoreOwn(db: Db, accountId: string, nativeId: string): boolean;
  recipientProof(db: Db, recipient: ChatRecipient): RecipientWitness | undefined;
  recipientProofValid(db: Db, recipient: ChatRecipient, witness: RecipientWitness): boolean;
  threadCountSql: string | null;
  threadRoots(db: Db, accountId: string): ThreadRootRow[];
  threadPageDetailSql: string;
  threadPageSubscribedSql: string;
  threadPageSystemSql: string;
  /**
   * Per bound root (`j.value`), why it is listed beyond a Brief follow: `json_array(mention, broadcastMask, replied,
   * authored)`, or `NULL` for a source whose membership is the follow alone. Page rows only, never counts.
   */
  threadPageReasonsSql: string;
  threadFollowTarget: boolean;
  threadMentionCoverage(db: Db, accountId: string): { accountId: string; unknown: number; pending: boolean } | null;
  threadMembers(db: Db, ref: SourceDiscussionRef): { rows: ThreadMember[]; root: string; incomplete: boolean };
  /**
   * Whether Threads shows this discussion (its membership, Brief's Follow/Unfollow included). A source without it
   * (iMessage: membership is the follow itself) reads the local choice, else the provider's subscription.
   */
  threadShown?(db: Db, ref: SourceDiscussionRef): boolean;
  threadCompareOrder(a: ThreadMember, b: ThreadMember): number;
  descriptorSql: string;
  descriptorUsesParties: boolean;
  descriptorLabel(
    db: Db,
    ref: SourceConversationRef,
    row: ChatCatalogRow,
    parties: RecordContacts | undefined,
    heading: DmHeadingData,
  ): string;
  descriptorMute(row: ChatCatalogRow): ChatMute;
  historyMainClause(excludeReplies: boolean): string;
  historyCursorValid(order: string): boolean;
  historyCursorValue(order: string): string | number;
  discussion(db: Db, ref: SourceConversationRef, parentId: string): ChatDiscussionQuery;
  discussionSupported: boolean;
  discussionRoot(db: Db, ref: SourceConversationRef, parentId: string): string;
  threadSubscribed(db: Db, ref: SourceConversationRef, parentId: string): number | undefined;
  followHeld(db: Db, ref: SourceConversationRef, parentId: string): boolean;
  coverage(db: Db, now: number): InspectionSummary[];
  refusal(db: Db, ref: SourceConversationRef): SourceConversation['refusal'] | undefined;
}
