/**
 * The Gmail compose seam (add-browser-session-sources D14). The compose provider (`src/main/emailCompose/gmail.ts`)
 * writes Gmail drafts only through this interface. The browser writer (`createGmailBrowserWriter`, browser/writer.ts)
 * implements it.
 */
/** What the send check reads of one sent message: its id, its labels and its RFC Message-ID. Nothing else. */
export interface GmailSentMessageRead {
  id: string;
  labelIds: string[];
  messageIdHeader: string | null;
}

export interface GmailDraftFields {
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  body: string;
  html?: string;
  text?: string;
  /**
   * updateDraft only: pass `--quote`. Every reply update sets it, since an
   * update without it drops the reply's quote (probe 2026-10-16).
   */
  quote?: boolean;
  /** undefined keeps the draft's attachments; [] clears them; otherwise replaces the set. */
  attachPaths?: readonly string[];
}
export interface GmailDraftRef {
  draftId: string;
  messageId: string;
  threadId: string;
}
export interface GmailDraftAttachment {
  attachmentId: string;
  filename: string;
  /** Validated MIME type carried by Gmail's actual message part. */
  mimeType: string;
  size: number;
}
export interface GmailDraft extends GmailDraftRef {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  bodyHtmlOnly: boolean;
  attachments: GmailDraftAttachment[];
  from: string;
  inReplyTo: string | null;
  references: string[];
  /** The draft message's RFC Message-ID header, when Gmail holds one; drafts.send keeps it on the sent message. */
  messageIdHeader: string | null;
}
/** The recipients of a send attempt. */
export interface GmailSendRecipients {
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
}

export interface GmailDraftWriter {
  /** The send check's one read outside the drafts: one message's identity and labels. */
  readSentMessage(messageId: string): Promise<GmailSentMessageRead | 'gone'>;
  replyDraft(messageId: string, fields: GmailDraftFields): Promise<GmailDraftRef>;
  forwardDraft(messageId: string, fields: GmailDraftFields): Promise<GmailDraftRef>;
  createDraft(fields: GmailDraftFields): Promise<GmailDraftRef>;
  updateDraft(draftId: string, fields: GmailDraftFields): Promise<GmailDraftRef>;
  getDraft(draftId: string): Promise<GmailDraft | 'gone'>;
  findDraftByMessageId(messageId: string): Promise<string | undefined>;
  /**
   * The id under which this writer holds the draft that a binding names by `draftId` and its current `messageId`, or
   * undefined when the writer holds no such draft. A binding of the removed Gmail API path names the draft by its API
   * id; the browser writer finds that draft again by its message (task 17.13). A writer without it takes `draftId`.
   */
  currentDraftId?(draftId: string, messageId: string): Promise<string | undefined>;
  /**
   * Sends the draft once. `expected` is the attempt's own recipients: a writer that reads the recipients back from the
   * provider's form compares them with `expected`, in the same page lease just before the Send press, and refuses a
   * mismatch before dispatch.
   */
  sendDraft(draftId: string, expected?: GmailSendRecipients): Promise<{ messageId: string; threadId: string }>;
  deleteDraft(draftId: string): Promise<void>;
}

/**
 * A write that stopped before it changed anything at Gmail (add-browser-session-sources D6): the session needs a
 * sign-in, the page changed, the draft is gone, or the compose form did not match the attempt. The compose provider
 * reports it as not sent or unavailable with `code`, never as an unknown outcome.
 */
export class GmailWriteNotStartedError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'GmailWriteNotStartedError';
  }
}

/** A send that was dispatched once and that Gmail's state did not confirm in time. It is never sent again. */
export class GmailSendOutcomeUnknownError extends Error {
  constructor() {
    super('send-outcome-unknown');
    this.name = 'GmailSendOutcomeUnknownError';
  }
}
