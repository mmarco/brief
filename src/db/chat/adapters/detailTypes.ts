import type { Db } from '../../index';
import type { SourceAccount } from '../../source/sourceAccounts';
import type { RecordContacts } from '../../contacts/recordContacts';
import type { ChatMessage, SourceConversation } from '../../../shared/web/chat';
import type {
  ImessageDetail,
  MessageAttachment,
  SlackAttachmentItem,
  SlackDetail,
  WhatsappAttachmentItem,
  WhatsappDetail,
} from '../../../shared/web/sourceInspection';
import type { SlackReaction } from '../../../source/contract';
import type { SourceEmojiMap } from '../../../shared/web/sourceEmoji';
import type { ReactionRequestRow } from '../../reactions/reactionRequests';

export type ChatFileRow = (SlackAttachmentItem | WhatsappAttachmentItem | MessageAttachment) & { record_id: string };
export interface ChatPartyRow {
  record_id: string;
  role: 'sender' | 'to';
  self: number;
  name: string | null;
  value: string | null;
  handle: string | null;
}
export interface ChatReactionRow {
  record_id: string;
  emoji: string;
  self: number;
  name: string | null;
  value: string | null;
  timestamp: number;
  type: string;
  direction: 'incoming' | 'outgoing';
  sender: string | null;
}
export interface ChatFactsRow {
  record_id: string;
  bodyFormat: ImessageDetail['bodyFormat'];
  bodyStatus: ImessageDetail['bodyStatus'];
  editedAt: number | null;
  deletedAt: number | null;
  deletionReason: NonNullable<WhatsappDetail['deleted']>['reason'];
  forwarded: number;
  quotedId: string | null;
  participants: string;
  reactions: string;
  system: number;
  mentionsSelf: number;
  deepLink: string | null;
  service: string;
  receivingHandle: string | null;
  replyTo: string | null;
  kind: SlackDetail['conversation']['kind'];
  chatName: string;
  identifier: string;
  isGroup: number;
  /** Teams: the stored payload (null when deleted) and the native conversation. */
  payload?: string | null;
  teamsConversation?: string;
  teamsRevision?: number;
  /** WhatsApp: the album and HD links (messaging-polish D2). */
  albumKey?: string | null;
  hdOfKey?: string | null;
}
export interface ChatQuoteRow {
  record_id: string;
  source_id: string;
  preview: string;
  deleted: number;
  sender: string | null;
  senderValue: string | null;
}
export interface ChatDetailBase {
  id: string;
  accountId: string;
  accountLabel: string;
  timestamp: number;
  context: ChatMessage['context'];
  title: null;
  preview: string;
  bodyMd: string | null;
  bodyFormat: ChatFactsRow['bodyFormat'];
  bodyStatus: ChatFactsRow['bodyStatus'];
  direction: ChatMessage['direction'];
  enabled: boolean;
  fields: Array<{ label: string; value: string }>;
}
export interface ChatDetailContext {
  db: Db;
  account: SourceAccount;
  conversation: SourceConversation;
  message: ChatMessage;
  m: ChatFactsRow;
  people: RecordContacts | undefined;
  sourceFiles: ChatFileRow[];
  parties: ChatPartyRow[];
  reactions: ChatReactionRow[];
  quotes: ChatQuoteRow[];
  quoteContacts: Map<string, RecordContacts>;
  chat: Pick<ChatFactsRow, 'chatName' | 'identifier' | 'isGroup' | 'service'> | null;
  slackReactions: Map<string, SlackReaction[]>;
  reactionNames: { me: string | null; names: Map<string, string | null> } | undefined;
  /** The page's resolved custom emoji (Slack only): one lookup for the page, each message takes its own names. */
  pageEmoji: SourceEmojiMap;
  /** The page's reaction requests by record (Slack and WhatsApp), read in one statement. */
  reactionRequests: ReadonlyMap<string, ReactionRequestRow[]>;
  base: ChatDetailBase;
}
export interface ChatDetailAdapter {
  /** The body format column, or a constant for a source that stores none (Teams: plain text). Default `body_format`. */
  bodyFormatSql?: string;
  attachmentsSql: string;
  partiesSql: string | null;
  reactionsSql: string | null;
  factsExtraSql: string;
  chatSql: string | null;
  quotesSql: string | null;
  prepareSlackReactions(
    db: Db,
    accountId: string,
    facts: Map<string, ChatFactsRow[]>,
  ): {
    reactions: Map<string, SlackReaction[]>;
    names: ChatDetailContext['reactionNames'];
  };
  /** Slack only: resolve the custom emoji of a whole page in one call (add-slack-custom-emoji-images D4). */
  preparePageEmoji?(
    db: Db,
    accountId: string,
    messages: readonly ChatMessage[],
    reactions: Map<string, SlackReaction[]>,
  ): SourceEmojiMap;
  buildDetail(context: ChatDetailContext): ChatMessage['detail'];
}
