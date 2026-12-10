/** The error codes of WhatsApp acquisition, sends and reactions through WhatsApp Web (add-browser-session-sources). */
export type WhatsappErrorCode =
  | 'whatsapp-unreachable'
  | 'whatsapp-not-linked'
  | 'whatsapp-cancelled'
  | 'whatsapp-media-over-limit'
  | 'whatsapp-media-expired'
  | 'whatsapp-operation-refused'
  | 'whatsapp-history-unavailable'
  /** The page holds no bytes of this media now (a document, or a load that did not finish); the account goes on. */
  | 'whatsapp-media-unavailable'
  /** The page could not read the bytes of 1 file; the other files go on (make-source-imports-resilient 16.2). */
  | 'whatsapp-media-read-failed'
  // The chat list shows an unread count for the chat: acquisition does not open it (it would mark messages read).
  | 'whatsapp-chat-unread';

/** The set-aside reason of 1 message row of another form (make-source-imports-resilient 10.2). */
export const WHATSAPP_MESSAGE_UNREADABLE = 'whatsapp-message-unreadable';

export class WhatsappError extends Error {
  constructor(
    readonly code: WhatsappErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'WhatsappError';
  }
}
