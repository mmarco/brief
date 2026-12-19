/** Provider conversations. Legacy ChatView/ChatSummary continue to mean saved Ask. */
import type { ContentContext } from './context';
import type { InspectionDetail, InspectionSummary, RowPerson, WhatsappDetail } from './sourceInspection';
import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS } from './sourceDescriptors';
import type { ChatRecipient, ChatSource, SourceConversationRef } from './chatRecipient';
export type { ChatRecipient, ChatSource, SourceConversationRef } from './chatRecipient';

const CHAT_SOURCE_ORDER = { slack: 0, teams: 1, whatsapp: 2, imessage: 3 } satisfies Record<ChatSource, number>;
export const CHAT_SOURCES: ChatSource[] = SOURCE_DESCRIPTOR_KINDS.filter(
  (kind): kind is ChatSource => SOURCE_DESCRIPTORS[kind].chat,
).sort((a, b) => CHAT_SOURCE_ORDER[a] - CHAT_SOURCE_ORDER[b]);
export const CHAT_PAGE_SIZE = 50;
/** Rows per Chat Unread page and messages per Chat history window (speed-inbox-and-unread). CHAT_PAGE_SIZE stays the bound. */
export const CHAT_WINDOW_SIZE = 25;
export const CHAT_THREAD_PAGE_SIZE = 20;
export const CHAT_THREAD_EXCERPT_BATCH = 16;
export const CHAT_RECENT_DIRECT_LIMIT = 15;
export const CHAT_DRAFT_TEXT_BYTES = 1024 * 1024;
export const CHAT_DRAFT_FILE_LIMIT = 20;
export const CHAT_CAPABILITIES = {
  slack: { channels: true, discussions: true, quotes: false, sending: true, reactions: true },
  whatsapp: { channels: false, discussions: false, quotes: true, sending: true, reactions: true },
  imessage: { channels: false, discussions: true, quotes: true, sending: false, reactions: false },
  // Teams sends, reacts and changes read state only through its own verified action owner (teamsAction in main, with
  // teams_attempts). Its reactions stay on the Teams entry of the toolbar, which offers only the held choices of the
  // exact revision; the shared reaction requests have no Teams writer. Its message star is the shared Brief star.
  teams: { channels: true, discussions: true, quotes: false, sending: true, reactions: false },
} as const satisfies Record<ChatSource, unknown>;

/**
 * A hidden send part (messaging-polish D9). `user`: the user dismissed it. `upgrade`: it existed before conversations
 * showed sends, so it never shows.
 */
export interface ChatSendDismissal {
  operationId: string;
  reason: 'user' | 'upgrade';
}
export interface SourceDiscussionRef extends SourceConversationRef {
  parentId: string;
}
export interface ChatRecordTarget {
  whatsappQuote?: import('./whatsappSend').WhatsappQuoteRef | null;
  conversation: SourceConversationRef;
  messageId: string;
  parentId: string | null;
}
export interface ChatScope {
  sources: ChatSource[];
  accountIds: string[];
}
/**
 * What the user chose for the Chat rail (fix-chat-hidden-accounts): the selected sources and the accounts they hid.
 * Every other account of a selected source shows, including one connected later.
 */
export interface ChatNavigationChoice {
  mode: 'chat' | 'brief';
  sources: ChatSource[];
  hiddenAccountIds: string[];
}
/**
 * The saved choice as main answers it, which is also the rail's read scope. `accountIds` is derived, never saved:
 * empty while nothing is hidden (every account of the selected sources), else the shown accounts.
 */
export interface ChatNavigationState extends ChatScope {
  mode: 'chat' | 'brief';
  hiddenAccountIds: string[];
}
export interface ChatThreadCountRequest {
  scope: ChatScope;
  /** Count only destinations with an unread held reply (Inbox's Threads filter). */
  unreadReplies?: boolean;
}
export interface ChatPageRequest {
  scope: ChatScope;
  cursor?: string;
  limit?: number;
}
export interface ChatConversationPageRequest extends ChatPageRequest {
  kinds?: SourceConversation['kind'][];
  order?: 'recent' | 'alphabetical';
}
export interface ChatPage<T> {
  items: T[];
  nextCursor: string | null;
  total: number;
}
export type ChatMute =
  { state: 'unknown' | 'unsupported' | 'unmuted' | 'permanent' } | { state: 'until'; until: number };
export function chatMuted(mute: ChatMute | undefined, now = Date.now()): boolean {
  return mute?.state === 'permanent' || (mute?.state === 'until' && mute.until > now);
}
export interface DmHeadingParticipant {
  /** Exact source identity. Never infer this from the visible name. */
  identity: string;
  text: string;
  contact?: { id: string; name: string | null; verified: boolean } | null;
}

export interface SourceConversation extends SourceConversationRef {
  /** Acquired native service only; null means Brief cannot authorize a send. */
  imessageService?: 'imessage' | 'sms' | null;
  label: string;
  /** Ordered people represented by a generated DM label. Absent for custom titles and channels. */
  headingParticipants?: DmHeadingParticipant[];
  headingTail?: string;
  kind: 'channel' | 'private' | 'direct' | 'group';
  newest: number | null;
  count: number;
  unread: number;
  archived: boolean;
  selected: boolean;
  /** A Teams meeting chat, listed as a group: its header names it a meeting chat. Absent for every other conversation. */
  meeting?: true;
  /** The catalog marks the conversation gone at the source: set for Slack only today; WhatsApp/iMessage deletion shows as a missing conversation. */
  unavailable: boolean;
  enabled: boolean;
  coverage: InspectionSummary | null;
  mute?: ChatMute;
  refusal?: { code: string; at: number };
}
/**
 * A WhatsApp message as the chat reader shows it: the reader always sets the album and HD links (messaging-polish D2),
 * null when WhatsApp gives none. Content and Ask detail leave them absent.
 */
export type ChatWhatsappDetail = WhatsappDetail & { albumKey: string | null; hdOfKey: string | null };
/** The source evidence of one chat message. */
export type ChatMessageDetail =
  Exclude<Extract<InspectionDetail, { source: ChatSource }>, { source: 'whatsapp' }> | ChatWhatsappDetail;
export interface ChatMessage {
  id: string;
  nativeId: string;
  conversation: SourceConversationRef;
  timestamp: number;
  order: string;
  direction: 'incoming' | 'outgoing';
  context: ContentContext;
  preview: string;
  bodyMd: string | null;
  abbreviated: boolean;
  deleted: boolean;
  unread: boolean;
  who: RowPerson | null;
  parentId: string | null;
  replyCount: number | null;
  slackThread?: SlackThreadSummary;
  /** Source-specific evidence: no fabricated universal reaction, delivery or edit facts. */
  detail: ChatMessageDetail | null;
}
export interface SlackThreadSummary {
  held: number;
  people: string[];
  lastReplyAt: number | null;
}
export interface ChatHistoryRequest {
  conversation: SourceConversationRef;
  cursor?: string;
  limit?: number;
  aroundId?: string;
  parentId?: string;
  direction?: 'older' | 'newer';
}
export interface ChatHistory {
  conversation: SourceConversation;
  messages: ChatMessage[];
  olderCursor: string | null;
  newerCursor: string | null;
  total: number;
  parentImported: boolean;
  incompleteContext: boolean;
}
export interface ChatThreadPage extends ChatPage<ChatThread> {
  mentionCoverage: Array<{ accountId: string; unknown: number; pending: boolean }>;
}
export interface ChatThreadExcerptsRequest {
  scope: ChatScope;
  discussions: SourceDiscussionRef[];
}
export interface ChatThreadExcerpt {
  discussion: SourceDiscussionRef;
  original: ChatMessage | null;
  latest: ChatMessage[];
  hidden: number;
  replies: number;
  generation: string;
  incomplete: boolean;
}
export interface ChatThreadRepliesRequest {
  scope: ChatScope;
  discussion: SourceDiscussionRef;
  excerptGeneration: string;
  cursor?: string;
  limit?: number;
}
export interface ChatThreadReplies {
  messages: ChatMessage[];
  olderCursor: string | null;
  total: number;
}
/**
 * Why a discussion is in Threads (complete-uat-ws03-chat-threads-stars D3), in this order: followed in Brief, a
 * direct mention, an acquired @channel/@here/@everyone, the user's own reply, the user's original someone answered.
 */
export type ThreadReason =
  'followed' | 'mention' | 'broadcast-channel' | 'broadcast-here' | 'broadcast-everyone' | 'replied' | 'authored';
export const THREAD_REASON_LABELS: Record<ThreadReason, string> = {
  followed: 'Followed in Brief',
  mention: 'Mentions you',
  'broadcast-channel': '@channel',
  'broadcast-here': '@here',
  'broadcast-everyone': '@everyone',
  replied: 'You replied',
  authored: 'You started this discussion',
};
export interface ChatThread extends SourceDiscussionRef {
  conversation: SourceConversation;
  preview: string;
  newest: number;
  replies: number;
  unread: number;
  followed: boolean;
  /** The Brief-local choice alone (no Slack subscription): null when the user made none. */
  followState: 'followed' | 'unfollowed' | null;
  /** Why it is listed; read for the listed page only, never by counts. */
  reasons: ThreadReason[];
  parentImported: boolean;
  followTargetId?: string;
}
export interface ChatDraftTarget {
  source: ChatSource;
  accountId: string;
  nativeConversationId: string | null;
  parentId: string | null;
  recipients: ChatRecipient[];
}
export interface ChatDraftFile {
  id: string;
  draftId: string;
  filename: string;
  bytes: number | null;
  state: 'pending' | 'ready' | 'missing' | 'failed';
  error: string | null;
}
export interface ChatDraft extends ChatDraftTarget {
  id: string;
  body: string;
  slackComposition?: import('./slackCompose').SlackComposition | null;
  whatsappPreparation?: import('./whatsappSend').WhatsappDraftPreparation | null;
  imessagePreparation?: import('./imessageSend').ImessageDraftPreparation | null;
  revision: number;
  createdAt: number;
  updatedAt: number;
  files: ChatDraftFile[];
}
export interface ChatLocalChange {
  sequence: number;
  kind: 'navigation' | 'drafts' | 'favorites' | 'follow' | 'read' | 'files';
  accountIds: string[];
  readJob?: ChatReadJob;
  fileProgress?: {
    fileId: string;
    draftId: string;
    accountId: string;
    copied: number;
    total: number;
    state: 'pending' | 'ready' | 'failed';
  };
}
export interface SaveChatDraft {
  id?: string;
  revision: number;
  target: ChatDraftTarget;
  body: string;
  slackComposition?: import('./slackCompose').SlackComposition | null;
  whatsappPreparation?: import('./whatsappSend').WhatsappDraftPreparation | null;
  imessagePreparation?: import('./imessageSend').ImessageDraftPreparation | null;
}
export type ChatFavoriteTarget =
  | { kind: 'conversation'; conversation: SourceConversationRef }
  | { kind: 'contact'; contactId: string }
  | { kind: 'search'; query: string; contactId?: string | undefined };
export interface ChatFavorite {
  id: string;
  target: ChatFavoriteTarget;
  label: string;
  available: boolean;
  createdAt: number | null;
  origins?: Array<'local' | 'provider'>;
  localId?: string;
  mute?: ChatMute;
  conversationKind?: SourceConversation['kind'];
}
export interface ChatFavoritesRequest {
  scope?: ChatScope;
  cursor?: string;
  limit?: number;
}
export type ChatFavoritesPage = ChatPage<ChatFavorite>;
export interface ChatReadJob {
  id: string;
  state: 'preparing' | 'running' | 'paused' | 'cancelled' | 'complete' | 'failed';
  total: number;
  processed: number;
  skipped: number;
  error: string | null;
}

export function isChatSource(value: unknown): value is ChatSource {
  return typeof value === 'string' && (CHAT_SOURCES as readonly string[]).includes(value);
}
const nativeText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
/** Structural validation plus optional authoritative account binding, used before any DB lookup. */
export function validConversationRef(
  value: unknown,
  account?: { id: string; source: string },
): value is SourceConversationRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const ref = value as Record<string, unknown>;
  if (!isChatSource(ref.source) || !nativeText(ref.accountId) || !nativeText(ref.nativeConversationId)) return false;
  if (account && (ref.accountId !== account.id || ref.source !== account.source)) return false;
  return ref.source !== 'slack' || /^[A-Z][A-Z0-9]+$/.test(ref.nativeConversationId);
}
export function validRecipient(value: ChatRecipient, account: { id: string; source: string }): boolean {
  return (
    value.source === account.source &&
    value.accountId === account.id &&
    nativeText(value.nativeId) &&
    (value.source === 'slack'
      ? value.kind === 'slack-user' && /^U[A-Z0-9]+$/.test(value.nativeId)
      : value.source === 'imessage'
        ? value.kind === 'phone' || value.kind === 'email'
        : value.source === 'teams'
          ? value.kind === 'email'
          : value.kind === 'phone' || value.kind === 'handle')
  );
}
export function conversationHref(ref: SourceConversationRef, messageId?: string, parentId?: string): string {
  const query = new URLSearchParams({ source: ref.source });
  if (messageId) query.set('message', messageId);
  if (parentId) query.set('parent', parentId);
  return `/chat/conversation/${encodeURIComponent(ref.accountId)}/${encodeURIComponent(ref.nativeConversationId)}?${query}`;
}

export interface ChatCatalogChange {
  sequence: number;
  kind: 'catalog' | 'names';
  accountIds: string[];
}
