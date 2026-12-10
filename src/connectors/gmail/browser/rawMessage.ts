/**
 * The raw Gmail message as the Gmail resource (add-browser-session-sources D5). The browser client downloads the
 * RFC 822 message that Gmail's web app offers, and this module builds the `payload` part tree that the Gmail API
 * gives for the same message: Gmail's part ids (`''` for the root, `0`, `1`, `0.1` and so on), the header list,
 * decoded inline text as base64url `data`, and an `attachmentId` with the decoded size for each file. The existing
 * resource validator and MIME parser (`source-mapper.ts`, `mime.ts`) then read it as they read gog's resource.
 *
 * An attachment id names its part (`bp-<part id>`), so `rawPartBytes` finds the part again in the raw message for
 * a file download.
 */
import { requireSource } from '../../../source/contract';
import { decodeTransferEncoding, parseParams, splitMultipart } from '../../apple-mail/emlx';
import type { GmailPart } from '../mime';
import type { GmailSourceMessage } from '../source-mapper';

const MAX_DEPTH = 20;
const MAX_PARTS = 10_000;

export interface RawMessageMeta {
  id: string;
  threadId: string;
  labelIds: readonly string[];
  internalDate: string;
  snippet?: string | undefined;
}

interface Entity {
  headers: Array<{ name: string; value: string }>;
  body: Buffer;
}

function splitEntity(buf: Buffer): Entity {
  let end = buf.indexOf('\r\n\r\n');
  let sep = 4;
  const lf = buf.indexOf('\n\n');
  if (end < 0 || (lf >= 0 && lf < end)) {
    end = lf;
    sep = 2;
  }
  const headText = (end < 0 ? buf : buf.subarray(0, end)).toString('latin1');
  const body = end < 0 ? Buffer.alloc(0) : buf.subarray(end + sep);
  const headers: Array<{ name: string; value: string }> = [];
  for (const line of headText.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      const last = headers[headers.length - 1]!;
      last.value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() });
  }
  return { headers: headers.map((h) => ({ name: h.name, value: decodeHeaderValue(h.value) })), body };
}

/** Header bytes are latin1 in transit; real UTF-8 bytes become text again, and RFC 2047 encoded words are decoded. */
export function decodeHeaderValue(latin1: string): string {
  const bytes = Buffer.from(latin1, 'latin1');
  const text = /[\x80-\xff]/.test(latin1) ? new TextDecoder('utf-8').decode(bytes) : latin1;
  return text.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=(?:\s+(?==\?))?/g,
    (whole, charset: string, kind: string, data: string) => {
      try {
        const raw =
          kind.toUpperCase() === 'B'
            ? Buffer.from(data, 'base64')
            : Buffer.from(
                data
                  .replace(/_/g, ' ')
                  .replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
                'latin1',
              );
        return new TextDecoder(charset.replace(/\*.*$/, '')).decode(raw);
      } catch {
        return whole;
      }
    },
  );
}

const header = (e: Entity, name: string): string | undefined =>
  e.headers.find((h) => h.name.toLowerCase() === name)?.value;

function typeOf(e: Entity): { mimeType: string; params: Map<string, string> } {
  const raw = header(e, 'content-type') ?? 'text/plain';
  const semi = raw.indexOf(';');
  const mimeType = (semi < 0 ? raw : raw.slice(0, semi)).trim().toLowerCase() || 'text/plain';
  return { mimeType, params: parseParams(semi < 0 ? '' : raw.slice(semi + 1)) };
}

function dispositionOf(e: Entity): { attachment: boolean; filename: string | undefined } {
  const raw = header(e, 'content-disposition') ?? '';
  const semi = raw.indexOf(';');
  const kind = (semi < 0 ? raw : raw.slice(0, semi)).trim().toLowerCase();
  return {
    attachment: kind === 'attachment',
    filename: parseParams(semi < 0 ? '' : raw.slice(semi + 1)).get('filename'),
  };
}

/** The attachment id of a part: `bp-` and the part id with dots as underscores. */
export function attachmentIdOf(partId: string): string {
  return `bp-${partId === '' ? 'root' : partId.replace(/\./g, '_')}`;
}

function partIdOf(attachmentId: string): string | null {
  const m = /^bp-(root|\d+(?:_\d+)*)$/.exec(attachmentId);
  if (!m) return null;
  return m[1] === 'root' ? '' : m[1]!.replace(/_/g, '.');
}

const childId = (parent: string, index: number): string => (parent === '' ? String(index) : `${parent}.${index}`);

function walk(
  buf: Buffer,
  partId: string,
  depth: number,
  count: { n: number },
  visit?: (partId: string, decoded: Buffer) => void,
): GmailPart {
  requireSource(depth <= MAX_DEPTH && ++count.n <= MAX_PARTS, 'gmail-mime-complexity');
  const entity = splitEntity(buf);
  const { mimeType, params } = typeOf(entity);
  const disposition = dispositionOf(entity);
  const filename = disposition.filename ?? params.get('name') ?? '';
  const part: GmailPart = { partId, mimeType, filename, headers: entity.headers };
  const boundary = params.get('boundary');
  if (mimeType.startsWith('multipart/') && boundary) {
    part.body = { size: 0 };
    part.parts = splitMultipart(entity.body, boundary).map((child, i) =>
      walk(child, childId(partId, i), depth + 1, count, visit),
    );
    return part;
  }
  const decoded = decodeTransferEncoding(
    entity.body,
    (header(entity, 'content-transfer-encoding') ?? '').trim().toLowerCase(),
  );
  visit?.(partId, decoded);
  const isFile = disposition.attachment || filename !== '';
  part.body = isFile
    ? { size: decoded.length, attachmentId: attachmentIdOf(partId) }
    : { size: decoded.length, data: decoded.toString('base64url') };
  return part;
}

/** The Gmail resource of a raw message, with the message facts that the raw text does not hold. */
export function parseRawGmailMessage(raw: Buffer, meta: RawMessageMeta): GmailSourceMessage {
  const payload = walk(raw, '', 0, { n: 0 });
  requireSource(
    (payload.headers ?? []).some((h) => /^(from|date|message-id|subject)$/i.test(h.name)),
    'gmail-raw-not-a-message',
  );
  return {
    id: meta.id,
    threadId: meta.threadId,
    labelIds: [...meta.labelIds],
    internalDate: meta.internalDate,
    ...(meta.snippet !== undefined ? { snippet: meta.snippet } : {}),
    payload,
  };
}

/** The decoded bytes of the part that `attachmentId` names, or null when the message has no such part. */
export function rawPartBytes(raw: Buffer, attachmentId: string): Buffer | null {
  const wanted = partIdOf(attachmentId);
  if (wanted === null) return null;
  let found: Buffer | null = null;
  walk(raw, '', 0, { n: 0 }, (partId, decoded) => {
    if (partId === wanted) found = decoded;
  });
  return found;
}
