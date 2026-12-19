/**
 * The Outlook Mail acquisition seam (add-browser-session-sources D14). `runOutlookMailSource` reads Outlook Mail only
 * through this interface. The browser-session client (`createOutlookBrowserClient`, browser/client.ts) implements it.
 * The Outlook web app gives no change list for a folder, so the driver walks each folder's conversations from the
 * newest (source-sync "Outlook Mail walks a fixed window and catches up from the newest conversations").
 *
 * Its value types are the mapper's input types (`GraphMessage`, `GraphAttachmentMeta`, `GraphFolder`), so payloads,
 * mappers and repositories do not change.
 */
import type { SourceItemError } from '../../source/itemErrors';
import type { OutlookFolderRole } from '../../source/payloads/outlook-mail';
import type { GraphAttachmentMeta, GraphFolder, GraphMe, GraphMessage } from './types';

/** The reads of a mailbox. `message` and `messageFolder` return null only on Microsoft's proof (D137). */
export interface OutlookMailReadBase {
  me(): Promise<GraphMe>;
  wellKnownFolderIds(): Promise<Partial<Record<OutlookFolderRole, string>>>;
  folders(): Promise<GraphFolder[]>;
  /** null only on Microsoft's `ErrorItemNotFound` (D137). */
  message(id: string): Promise<GraphMessage | null>;
  /** The message's parentFolderId; null only on Microsoft's `ErrorItemNotFound` (D137). */
  messageFolder(id: string): Promise<string | null>;
  attachments(messageId: string): Promise<GraphAttachmentMeta[]>;
  downloadAttachment(
    messageId: string,
    attachmentId: string,
    kind: 'file' | 'item',
    path: string,
    signal: AbortSignal,
    maxBytes?: number,
  ): Promise<number | { preview: true; bytes: number }>;
}

/** The most message ids of 1 folder read (`messageFolders`). */
export const OWA_FOLDER_BATCH = 25;

/** One conversation of a folder listing, as the Outlook web app lists it, newest first. */
export interface OwaConversation {
  /** The conversation id. */
  id: string;
  /** The time of the conversation's newest delivery in this folder, in milliseconds. */
  lastDeliveryMs: number;
}

/** One page of a folder's conversations, newest first. */
export interface OwaConversationPage {
  conversations: OwaConversation[];
  /** The cursor of the next page, or null when this page is the last. */
  next: string | null;
  /**
   * The conversation entries of another form on the page, each with its conversation id or null
   * (make-source-imports-resilient 8.2). The connector sets them aside.
   */
  bad?: Array<string | null>;
}

/** One message of a conversation, with the metadata of its attachments. */
export interface OwaConversationItem {
  message: GraphMessage;
  attachments: GraphAttachmentMeta[];
}

/**
 * What Outlook gave for 1 asked conversation (make-source-imports-resilient 8.2): its messages in every folder, or the
 * fault of this 1 conversation. A conversation that no longer exists has no messages.
 */
export type OwaConversationRead =
  | {
      id: string;
      items: OwaConversationItem[];
      /** The messages of another form, each with its id or null. The connector sets them aside. */
      bad: Array<string | null>;
    }
  | { id: string; error: SourceItemError };

export interface OutlookMailSourceClient extends OutlookMailReadBase {
  /**
   * One page of a folder's conversations, newest first. A null cursor reads the first page. A refusal of the folder's
   * list is a `SourceItemError` of the folder.
   */
  conversationPage(folderId: string, cursor: string | null): Promise<OwaConversationPage>;
  /** What Outlook gave for each conversation, in the asked order. Nothing of 1 conversation fails the others. */
  conversationItems(conversationIds: readonly string[]): Promise<OwaConversationRead[]>;
  /**
   * The folder of each message in 1 read, at most `OWA_FOLDER_BATCH` ids. Null only on Microsoft's proof that the
   * message no longer exists (D137). An id whose answer failed is not in the map.
   */
  messageReadFlags?(ids: readonly string[]): Promise<Map<string, { parentFolderId: string; isRead: boolean }>>;
  messageFolders(ids: readonly string[]): Promise<Map<string, string | null>>;
  /**
   * The ids of the messages with this Internet Message-ID in these folders (review 14.1, finding 4): a move gives a
   * message a new id on this path, and this search finds it again. A failed search throws.
   */
  findByInternetMessageId(internetMessageId: string, folderIds: readonly string[]): Promise<string[]>;
}
