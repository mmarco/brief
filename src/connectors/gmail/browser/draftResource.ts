/**
 * The draft of a Gmail API draft resource (`{ id, message: { id, threadId, payload } }`), as the browser writer reads
 * it back from the account's page. A resource without a draft id fails: Brief cannot address that draft again.
 */
import { GmailApiError } from '../errors';
import { headerValue, parseAddressList, type GmailMessage } from '../message';
import { charsetOf, decodeBase64Url, type GmailPart } from '../mime';
import type { GmailDraft, GmailDraftAttachment, GmailDraftRef } from '../draft-writer';

/** Depth guard for a draft's part tree, as in mime.ts. */
const MAX_DEPTH = 20;

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function draftRefOf(json: unknown): GmailDraftRef {
  const message = field(json, 'message');
  const draftId = str(field(json, 'id'));
  if (!draftId) throw new GmailApiError(200, null, 'drafts.get (unparseable draft)');
  return {
    draftId,
    messageId: str(field(message, 'id')) ?? '',
    threadId: str(field(message, 'threadId')) ?? '',
  };
}

export function draftOf(json: unknown): GmailDraft {
  const ref = draftRefOf(json);
  const raw = field(json, 'message');
  const message: GmailMessage =
    raw !== null && typeof raw === 'object' ? (raw as GmailMessage) : { id: ref.messageId, threadId: ref.threadId };
  const addresses = (name: string): string[] => parseAddressList(headerValue(message, name)).map((a) => a.email);
  const content = draftContent(message.payload);
  return {
    ...ref,
    to: addresses('To'),
    cc: addresses('Cc'),
    bcc: addresses('Bcc'),
    subject: headerValue(message, 'Subject') ?? '',
    bodyText: content.text ?? '',
    bodyHtml: content.html ?? '',
    bodyHtmlOnly: content.text === undefined && content.hasHtml,
    attachments: content.attachments,
    from: addresses('From')[0] ?? '',
    inReplyTo: headerValue(message, 'In-Reply-To') ?? null,
    references: (headerValue(message, 'References') ?? '').split(/\s+/).filter(Boolean),
    messageIdHeader: headerValue(message, 'Message-ID') || null,
  };
}

/**
 * The draft's first text/plain body, whether it has an HTML body, and its attached files. Unlike `selectBody`
 * (mime.ts), plain text wins: the composer edits text, and an HTML-only draft is flagged instead.
 */
function draftContent(payload: GmailPart | undefined): {
  text: string | undefined;
  html: string | undefined;
  hasHtml: boolean;
  attachments: GmailDraftAttachment[];
} {
  let text: string | undefined;
  let html: string | undefined;
  let hasHtml = false;
  const attachments: GmailDraftAttachment[] = [];
  const visit = (part: GmailPart, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (typeof part.filename === 'string' && part.filename.length > 0) {
      const attachmentId = part.body?.attachmentId;
      // An inline part (a signature image) belongs to the body, not the attachment list (R29).
      if (typeof attachmentId === 'string' && attachmentId.length > 0 && !isInlinePart(part)) {
        const mimeType = part.mimeType?.toLowerCase();
        attachments.push({
          attachmentId,
          filename: part.filename,
          mimeType:
            mimeType && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mimeType)
              ? mimeType
              : 'application/octet-stream',
          size: part.body?.size ?? 0,
        });
      }
      return;
    }
    const mime = (part.mimeType ?? '').toLowerCase();
    if (mime === 'text/plain' && text === undefined && typeof part.body?.data === 'string') {
      text = decodeBase64Url(part.body.data, charsetOf(part));
    } else if (mime === 'text/html') {
      hasHtml = true;
      if (html === undefined && typeof part.body?.data === 'string')
        html = decodeBase64Url(part.body.data, charsetOf(part));
    }
    for (const child of part.parts ?? []) visit(child, depth + 1);
  };
  if (payload) visit(payload, 0);
  return { text, html, hasHtml, attachments };
}

/** `Content-Disposition: inline`, or a Content-ID without `Content-Disposition: attachment`. */
function isInlinePart(part: GmailPart): boolean {
  const header = (name: string): string | undefined =>
    part.headers
      ?.find((h) => h.name.toLowerCase() === name)
      ?.value.trim()
      .toLowerCase();
  const disposition = header('content-disposition')?.split(';')[0]?.trim();
  if (disposition === 'inline') return true;
  return disposition !== 'attachment' && (header('content-id') ?? '').length > 0;
}
