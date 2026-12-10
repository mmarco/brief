/**
 * A message as iCloud Mail stores it (add-browser-session-sources task 10.4): the raw RFC 822 message of a draft or a
 * sent message, read into its addresses, its threading headers, its text and HTML bodies and its files with their exact
 * bytes. The compose provider reads a saved draft back from this form, and the stored-MIME fidelity check compares it
 * with what Brief meant to save.
 */
import { createHash } from 'node:crypto';
import { parseAddressList } from '../../gmail/message';
import type { GmailPart } from '../../gmail/mime';
import { parseRawGmailMessage, rawPartBytes } from '../../gmail/browser/rawMessage';
import { parseParams } from '../emlx';

export interface StoredFile {
  name: string;
  mimeType: string;
  size: number;
  sha256: string;
  bytes: Buffer;
}

export interface StoredMessage {
  from: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  messageId: string | null;
  inReplyTo: string | null;
  references: string[];
  html: string;
  text: string;
  files: StoredFile[];
}

const headerOf = (part: GmailPart, name: string): string | null =>
  part.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? null;
const addresses = (value: string | null): string[] => parseAddressList(value ?? '').map((a) => a.email.toLowerCase());

function textOf(part: GmailPart): string {
  const data = part.body?.data;
  if (!data) return '';
  const type = headerOf(part, 'content-type') ?? '';
  const semi = type.indexOf(';');
  const charset = (semi < 0 ? undefined : parseParams(type.slice(semi + 1)).get('charset')) ?? 'utf-8';
  const bytes = Buffer.from(data, 'base64url');
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** Reads a stored message. Text parts inside a file part (a forwarded message) are not bodies. */
export function readStoredMessage(raw: Buffer): StoredMessage {
  const root = parseRawGmailMessage(raw, { id: '', threadId: '', labelIds: [], internalDate: '0' }).payload;
  let html = '';
  let text = '';
  const files: StoredFile[] = [];
  const visit = (part: GmailPart): void => {
    if (part.parts) {
      for (const child of part.parts) visit(child);
      return;
    }
    const attachmentId = part.body?.attachmentId;
    if (attachmentId) {
      const bytes = rawPartBytes(raw, attachmentId) ?? Buffer.alloc(0);
      files.push({
        name: part.filename ?? '',
        mimeType: part.mimeType ?? 'application/octet-stream',
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes,
      });
      return;
    }
    if (part.mimeType === 'text/html' && !html) html = textOf(part);
    else if (part.mimeType === 'text/plain' && !text) text = textOf(part);
  };
  visit(root);
  const references = headerOf(root, 'references');
  return {
    from: addresses(headerOf(root, 'from'))[0] ?? null,
    to: addresses(headerOf(root, 'to')),
    cc: addresses(headerOf(root, 'cc')),
    bcc: addresses(headerOf(root, 'bcc')),
    subject: headerOf(root, 'subject') ?? '',
    messageId: headerOf(root, 'message-id'),
    inReplyTo: headerOf(root, 'in-reply-to'),
    references: references?.match(/<[^<>\s]+>/g) ?? [],
    html,
    text,
    files,
  };
}
