/** Graph message → outlook-mail payload (add-microsoft-outlook-mail). The real body, never the preview (D140). */
import { requireSource } from '../../source/checks';
import {
  isSafeHttpsUrl,
  type OutlookMailAttachment,
  type OutlookMailFolderRef,
  type OutlookMailPayload,
} from '../../source/payloads/outlook-mail';
import type { SourceParticipant } from '../../source/payloads/mailFields';
import { classifyParticipants } from '../../index/classify-context';
import type { GraphAttachmentMeta, GraphMessage, GraphRecipient } from './types';

export interface MapOutlookOptions {
  selfEmail: string;
  workDomains: readonly string[];
  ownAddresses: readonly string[];
  personalAddresses: readonly string[];
}
type Mailbox = { address: string; name: string | null };
/** Graph's bodyPreview is at most 255 characters: a body equal to a full-length preview is a fetch that fell back to metadata. */
const PREVIEW_LIMIT = 255;
const time = (iso: string | null): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};
function mailbox(r: GraphRecipient | null | undefined): Mailbox | null {
  const address = r?.emailAddress?.address?.trim().toLowerCase();
  return address && address.includes('@') ? { address, name: r?.emailAddress?.name?.trim() || null } : null;
}
function party(role: SourceParticipant['role'], r: GraphRecipient | null | undefined): SourceParticipant[] {
  const m = mailbox(r);
  return m ? [{ role, kind: 'email', value: m.address, ...(m.name ? { name: m.name } : {}) }] : [];
}
function attachment(a: GraphAttachmentMeta): OutlookMailAttachment | null {
  const type = a['@odata.type'];
  const kind =
    type === '#microsoft.graph.fileAttachment'
      ? 'file'
      : type === '#microsoft.graph.itemAttachment'
        ? 'item'
        : type === '#microsoft.graph.referenceAttachment'
          ? 'reference'
          : null;
  if (!kind) return null;
  // A cloud link is kept as text and never fetched; the payload's own https rule decides, so an unsafe link drops alone.
  const link = kind === 'reference' && isSafeHttpsUrl(a.sourceUrl) ? (a.sourceUrl as string) : null;
  return {
    attachmentId: a.id,
    kind,
    filename: a.name?.trim() || 'Attachment',
    mimeType: a.contentType || (kind === 'item' ? 'message/rfc822' : 'application/octet-stream'),
    size: typeof a.size === 'number' && a.size >= 0 ? a.size : null,
    isInline: !!a.isInline,
    contentId: a.contentId ?? null,
    link,
  };
}
export function mapOutlookMessage(
  msg: GraphMessage,
  folder: OutlookMailFolderRef,
  attachments: readonly GraphAttachmentMeta[],
  o: MapOutlookOptions,
): OutlookMailPayload {
  const receivedAt = time(msg.receivedDateTime);
  requireSource(receivedAt !== null, 'outlook-mail-missing-received-time');
  requireSource(!msg.bodyEvidence || msg.bodyEvidence === 'full', 'outlook-mail-body-fallback');
  const content = msg.body?.content ?? '';
  const preview = msg.bodyPreview ?? '';
  requireSource(!(preview.length >= PREVIEW_LIMIT && content === preview), 'outlook-mail-body-fallback');
  // The sender role is From (Gmail parity); a different Graph `sender` means sent on behalf of From.
  const from = mailbox(msg.from);
  const sender = mailbox(msg.sender);
  const onBehalfOf = from && sender && sender.address !== from.address ? sender : null;
  const replyTo = (msg.replyTo ?? []).map(mailbox).filter((m): m is Mailbox => m !== null);
  const participants = [
    ...party('sender', msg.from ?? msg.sender),
    ...msg.toRecipients.flatMap((r) => party('to', r)),
    ...msg.ccRecipients.flatMap((r) => party('cc', r)),
    ...msg.bccRecipients.flatMap((r) => party('bcc', r)),
  ];
  return {
    source: 'outlook-mail',
    nativeKey: msg.id,
    messageId: msg.id,
    threadId: msg.conversationId || null,
    internetMessageId: msg.internetMessageId || null,
    context: classifyParticipants(
      participants.map((p) => p.value),
      { account: o.selfEmail, addresses: o.ownAddresses, personal: o.personalAddresses },
      o.workDomains,
    ),
    title: msg.subject?.trim() || null,
    timestamp: receivedAt,
    receivedAt,
    sentAt: time(msg.sentDateTime),
    body: content,
    bodyFormat: msg.body?.contentType === 'html' ? 'html' : 'text',
    bodyStatus: content.trim() ? 'ok' : 'source-empty',
    ...(preview ? { preview } : {}),
    ...(isSafeHttpsUrl(msg.webLink) ? { deepLink: msg.webLink as string } : {}),
    ...(msg.changeKey ? { providerRevision: msg.changeKey } : {}),
    participants,
    folder,
    isRead: !!msg.isRead,
    flagged: msg.flag?.flagStatus === 'flagged',
    isDraft: !!msg.isDraft,
    categories: [...new Set(msg.categories ?? [])].sort(),
    headers: (msg.internetMessageHeaders ?? []).map(({ name, value }) => ({ name, value })),
    attachments: attachments.map(attachment).filter((a): a is OutlookMailAttachment => a !== null),
    onBehalfOf,
    replyTo,
  };
}
