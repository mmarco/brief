/**
 * The value types and errors of Outlook Mail (add-microsoft-outlook-mail, add-browser-session-sources). The browser
 * client turns the Outlook web app's answers into these message shapes, so payloads, mappers and repositories keep
 * their input types. They keep the field names of Microsoft's REST message form.
 */
import type { VerifiedComposeFile } from '../../shared/node/emailComposeProvider';
import type { StarFailure } from '../../shared/web/messageStars.js';

/** The signed-in user's profile. */
export interface GraphMe {
  id: string;
  userPrincipalName: string;
  mail: string | null;
  proxyAddresses: string[];
}
export interface GraphFolder {
  id: string;
  parentFolderId: string | null;
  displayName: string;
}
export interface GraphRecipient {
  emailAddress?: { name?: string; address?: string };
}
export interface GraphMessage {
  truncatedBody?: string;
  bodyEvidence?: 'missing' | 'truncated' | 'full';
  id: string;
  changeKey: string | null;
  conversationId: string | null;
  internetMessageId: string | null;
  parentFolderId: string;
  subject: string | null;
  bodyPreview: string;
  body: { contentType: 'html' | 'text'; content: string };
  receivedDateTime: string | null;
  sentDateTime: string | null;
  isRead: boolean;
  isDraft: boolean;
  flag: { flagStatus: 'notFlagged' | 'flagged' | 'complete' };
  categories: string[];
  webLink: string | null;
  from: GraphRecipient | null;
  sender: GraphRecipient | null;
  toRecipients: GraphRecipient[];
  ccRecipients: GraphRecipient[];
  bccRecipients: GraphRecipient[];
  replyTo: GraphRecipient[];
  internetMessageHeaders: Array<{ name: string; value: string }> | null;
  hasAttachments: boolean;
}
export interface GraphAttachmentMeta {
  id: string;
  '@odata.type': string;
  name: string | null;
  contentType: string | null;
  size: number | null;
  isInline: boolean;
  contentId?: string | null;
  sourceUrl?: string | null;
}

/** A failed Outlook call, by its allowlisted code (never the provider's own text). */
export class OutlookGraphError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null,
    readonly retryAfterMs: number | null,
  ) {
    super(code);
    this.name = 'OutlookGraphError';
  }
}

export interface OutlookDraftFields {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly subject: string;
  /** Full safe HTML including a quote, when applicable. */
  readonly html: string;
}

/** The recipients that an explicit send binds, for the read-back before the send (add-browser-session-sources D6). */
export interface OutlookSendCheck {
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly bcc: readonly string[];
  readonly stillMatchesDraft?: (message: GraphMessage, attachments: readonly GraphAttachment[]) => boolean;
}

/**
 * The result of a send: Microsoft accepted it, or Sent Items shows the sent message (the browser path confirms it
 * there, add-browser-session-sources D6).
 */
export type OutlookSendResult = 'accepted' | { sentMessageId: string };

/**
 * A write that stopped before anything changed at Outlook (add-browser-session-sources D6): a lost session, a changed
 * page, or a read-back that does not match. The compose provider reports it as not sent.
 */
export class OutlookWriteNotStartedError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'OutlookWriteNotStartedError';
  }
}

export interface OutlookDraftWriter {
  verifyAccount(): Promise<GraphMe>;
  message(id: string): Promise<GraphMessage | null>;
  attachments(id: string): Promise<readonly GraphAttachment[]>;
  create(
    fields: OutlookDraftFields,
    parent: { id: string; kind: 'reply' | 'reply-all' | 'forward' } | null,
  ): Promise<GraphMessage>;
  update(id: string, fields: OutlookDraftFields): Promise<GraphMessage>;
  addFile(id: string, file: VerifiedComposeFile): Promise<void>;
  removeAttachment(id: string, attachmentId: string): Promise<void>;
  discard(id: string): Promise<void>;
  /** `expected` is the attempt's recipients; a writer that reads them back refuses a mismatch before it sends. */
  send(id: string, expected?: OutlookSendCheck): Promise<OutlookSendResult>;
}

export interface GraphAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
}

/** Native reply/forward creation succeeded, but its follow-up body replacement did not settle. */
export class OutlookCreatedDraftError extends Error {
  constructor(
    readonly messageId: string,
    cause: unknown,
  ) {
    super('outlook-mail-created-draft-uncertain', { cause });
    this.name = 'OutlookCreatedDraftError';
  }
}

/** The one message a star write targets: Outlook's message id. */
export interface OutlookStarTarget {
  nativeMessageId: string;
}

export type OutlookStarResult = { ok: true } | { ok: false; failure: StarFailure };
