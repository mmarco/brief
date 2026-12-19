/**
 * The WhatsApp acquisition seam (add-browser-session-sources D14). The WhatsApp driver (src/main/whatsappSourceDriver.ts)
 * reads an account only through this interface. `createWhatsappBrowserClient` (browser/client.ts) implements it over the
 * rendered WhatsApp Web page in the account's signed-in page; tests give a fake. The view holds what the reads of this
 * worker brought into memory. No store is written.
 *
 * The interface is stated in source terms: a sync, older history of one chat, chat spans, group names, chat
 * preferences, starred messages, the user's own identity, and messages with their reactions, deletions and edits. The
 * value types are the mapper's input types (rows.ts).
 */
import type { WhatsappChatPreference } from '../../shared/node/whatsappChatPreferences';
import type { SetAsideItem } from '../../source/itemErrors';
import type { ItemFaultTally } from '../shared/itemGuard';
import type {
  HistoryResult,
  WhatsappGroupNameRow,
  WhatsappMessageReader,
  WhatsappMessageRow,
  WhatsappStarredRow,
} from './rows';

export interface WhatsappReadOptions {
  signal?: AbortSignal;
  /**
   * The chat marks of the last committed check (a chat's mark says whether it changed), and the chats a bounded
   * reconciliation reads again.
   */
  historyAnchor?: string;
  marks?: ReadonlyMap<string, string>;
  revisit?: readonly string[];
  /**
   * The start of the history window (ms). The chat list is ordered by last activity, so the chats below 4 opened
   * chats in a row with no message since then are not opened.
   */
  since?: number;
}

/** One chat as the chat list shows it. */
export interface WhatsappPageChat {
  /** The chat's JID as Brief's records use it. */
  jid: string;
  /** The chat's JID as the page shows it. */
  pageJid: string;
  name: string;
  /** What the chat list shows of the chat's last activity. A changed mark is a changed chat. */
  mark: string;
  kind: 'dm' | 'group' | 'skip';
  /** When the reads last brought this chat's messages (ms), or undefined when no read opened it. */
  readAt?: number;
  /** A read still found an unacknowledged outgoing message; the committed mark must stay due after a restart. */
  historyPartial?: boolean;
  historyAnchor?: string;
  pendingAck?: boolean;
  /** The chat list shows an unread count for the chat (browser source only). */
  unread?: boolean;
  /** Exact count, including zero and manual negative marks; null when unavailable. */
  unreadCount?: number | null;
  /** A verified incoming message through which the zero count covers read state. */
  readBoundary?: { msgId: string; at: number };
  coveredIncomingIds?: string[];
  /** The user's own "message yourself" chat (browser source only). */
  self?: boolean;
  /**
   * The chat's mute expiration as the page showed it (browser source only): Unix seconds, -1 for always, 0 for not
   * muted. Undefined when the page did not show it.
   */
  mute?: number;
  /**
   * The star of each message that the page's chat model holds as loaded, read with no chat opened (browser source
   * only). Undefined when the page did not show them.
   */
  stars?: Array<{ msgId: string; starred: boolean }>;
}

/** The oldest and newest message time of one imported chat, in Unix seconds. */
export interface WhatsappChatSpan {
  chat_jid: string;
  oldest: number;
  newest: number;
}

/** What a source holds from its reads. Synchronous. `close` ends the view. */
export interface WhatsappSourceView extends WhatsappMessageReader {
  close(): void;
  /** The user's own LID when the source shows it, else null. */
  ownLid(): string | null;
  /** The oldest and newest held message of each imported chat. */
  chatSpans(): WhatsappChatSpan[];
  /** Native chat preferences in chat order after `afterJid`. An omitted chat is never unmute evidence. */
  chatPreferences(afterJid: string, limit: number): WhatsappChatPreference[];
  /** Group subjects in chat order after `afterJid`. */
  groupNames(afterJid: string, limit: number): WhatsappGroupNameRow[];
  /** False when the source cannot tell starred messages: stars then stay unknown. */
  readonly starsAvailable: boolean;
  /** Starred messages in (chat, message) order after `after`; null when the source cannot tell. */
  starredMessages(after: { chatJid: string; msgId: string } | null, limit: number): WhatsappStarredRow[] | null;
  /**
   * The star of each message that reads brought, when the source shows stars only on read messages (the browser
   * source). A message that is not listed keeps its stored star.
   */
  starObservations?(): Array<{ chatJid: string; msgId: string; starred: boolean; heldOnly?: boolean }>;
  /** Each chat's messages that the reads brought, oldest first. */
  chatMessages(chatJid: string): WhatsappMessageRow[];
  /** Only repair a matching legacy import. Never import a notice as a new message. */
  historyNotices?(chatJid: string): { id: string; ts: number; fromMe: boolean }[];
  /** The chat list, in its order (newest activity first). */
  pageChats(): WhatsappPageChat[];
  /**
   * The due chats that the last read left for a next read of the check (0 when that read opened no chat). The walk
   * completes only when this is 0. Without it, only the first walk stays open.
   */
  dueLeft?(): number;
  /**
   * What the last read of a chat set aside (make-source-imports-resilient 10.2, 10.3): the chat itself when it did not
   * open, else each message row of another form. Empty for a chat that no read of this worker reached.
   */
  setAside?(chatJid: string): SetAsideItem[];
  /**
   * Of `keys`, the native keys of set-aside messages of a chat, those whose rows a read of this worker gave in the
   * expected form and the last read did not set aside again (make-source-imports-resilient 10.4).
   */
  restored?(chatJid: string, keys: readonly string[]): string[];
}

/** What one page read reached: the chats it opened, and the due chats left for a next read. */
export interface WhatsappSyncResult {
  opened: number;
  more: number;
}

/** One WhatsApp account as the driver reads it. One operation at a time: the driver's run slot wraps every call. */
export interface WhatsappSourceClient {
  /** Opens a view of what the source holds. Throws `SourceContractError` when the source cannot be read. */
  view(): WhatsappSourceView;
  /**
   * Brings what changed since the last read into the source. It opens at most `maxChats` due chats and says how many
   * due chats it did not reach (`more`) and how many it opened.
   */
  sync(
    o?: WhatsappReadOptions & {
      maxChats?: number;
      tally?: ItemFaultTally;
      /** Only chats that this accepts are opened. Default: every due chat. */
      open?: (chat: { jid: string }) => boolean;
    },
  ): Promise<WhatsappSyncResult>;
  /** Asks for older messages of one chat, up to `requests` pages. */
  olderHistory(chatJid: string, requests: number, o?: WhatsappReadOptions): Promise<HistoryResult>;
  /** The media of held messages, downloaded into a Brief-chosen path. */
  readonly media: {
    mediaDownload(chatJid: string, msgId: string, target: string, o?: WhatsappReadOptions): Promise<void>;
    mediaRerequest(chatJid: string, msgId: string, target: string, o?: WhatsappReadOptions): Promise<void>;
  };
}
