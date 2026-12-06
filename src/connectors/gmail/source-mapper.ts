/** Lossless Gmail resource boundary. No curated row synthesis or invented identity. */
import {
  requireSource,
  type GmailAttachment,
  type SourcePayloads,
  type SourceParticipant,
} from '../../source/contract';
import { selectBody, charsetOf, type GmailPart } from './mime';
import { decodeSnippet, parseAddressList, type MapGmailOptions } from './message';
import { classifyParticipants } from '../../index/classify-context';

export interface GmailSourceMessage {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  payload: GmailPart;
}
function object(v: unknown): asserts v is Record<string, unknown> {
  requireSource(v !== null && typeof v === 'object' && !Array.isArray(v), 'invalid-gmail-resource');
}
export function validateGmailResource(value: unknown, requestedId: string): GmailSourceMessage {
  object(value);
  requireSource(value.id === requestedId && /^[A-Za-z0-9_-]+$/.test(requestedId), 'gmail-message-id-mismatch');
  for (const key of ['threadId', 'snippet', 'historyId', 'internalDate'])
    requireSource(value[key] === undefined || typeof value[key] === 'string', 'invalid-gmail-field');
  requireSource(
    value.labelIds === undefined ||
      (Array.isArray(value.labelIds) && value.labelIds.every((x) => typeof x === 'string')),
    'invalid-gmail-labels',
  );
  let count = 0;
  function part(p: unknown, depth: number): void {
    requireSource(depth <= 20 && ++count <= 10000, 'gmail-mime-complexity');
    object(p);
    for (const key of ['partId', 'mimeType', 'filename'])
      requireSource(p[key] === undefined || typeof p[key] === 'string', 'invalid-gmail-part');
    if (p.headers !== undefined) {
      requireSource(Array.isArray(p.headers), 'invalid-gmail-headers');
      for (const h of p.headers) {
        object(h);
        requireSource(typeof h.name === 'string', 'invalid-gmail-header-name');
        requireSource(h.value === undefined || typeof h.value === 'string', 'invalid-gmail-header-value');
        // gog's typed Gmail JSON omits empty header values. Preserve the header itself.
        if (h.value === undefined) h.value = '';
      }
    }
    if (p.body !== undefined) {
      object(p.body);
      requireSource(
        p.body.size === undefined ||
          (typeof p.body.size === 'number' && Number.isSafeInteger(p.body.size) && p.body.size >= 0),
        'invalid-gmail-size',
      );
      for (const k of ['data', 'attachmentId'])
        requireSource(p.body[k] === undefined || typeof p.body[k] === 'string', 'invalid-gmail-body');
    }
    if (p.parts !== undefined) {
      requireSource(Array.isArray(p.parts), 'invalid-gmail-parts');
      for (const c of p.parts) part(c, depth + 1);
    }
  }
  part(value.payload, 0);
  return value as unknown as GmailSourceMessage;
}
/** Gmail's internalDate in ms. A time before 1970 is negative, and valid (the `date` check of src/source/checks.ts). */
function validDate(value: string | undefined): number | null {
  if (!value || !/^-?\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && Math.abs(n) <= 8640000000000000 ? n : null;
}
export function mapGmailSource(msg: GmailSourceMessage, opts: MapGmailOptions): SourcePayloads['gmail'] {
  const headers = msg.payload.headers ?? [];
  const header = (name: string): string | undefined => headers.find((h) => h.name.toLowerCase() === name)?.value;
  const participants: SourceParticipant[] = [];
  for (const [name, role] of [
    ['from', 'sender'],
    ['to', 'to'],
    ['cc', 'cc'],
    ['bcc', 'bcc'],
  ] as const)
    for (const h of headers.filter((h) => h.name.toLowerCase() === name))
      for (const a of parseAddressList(h.value))
        participants.push({ role, kind: 'email', value: a.email, ...(a.name ? { name: a.name } : {}) });
  const leaves: Array<{ part: GmailPart; key: string; bodyCandidate: boolean }> = [];
  const keys = new Set<string>();
  function visit(p: GmailPart, isRoot: boolean, attachedParent: boolean): void {
    const disposition = p.headers?.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? null;
    const attached = attachedParent || Boolean(p.filename) || /^attachment(?:;|$)/i.test(disposition ?? '');
    // Gmail's root ID is empty; gog omits empty string fields in its JSON output.
    // Only the uniquely located root can use this identity. Child IDs remain required.
    const key = isRoot && (p.partId === '' || p.partId === undefined) ? 'root' : p.partId;
    if (!p.parts?.length) {
      requireSource(typeof key === 'string' && key.length > 0, 'missing-gmail-part-id');
      requireSource(!keys.has(key), 'duplicate-gmail-part-id');
      keys.add(key);
      leaves.push({
        part: p,
        key,
        bodyCandidate: !attached && ['text/plain', 'text/html'].includes((p.mimeType ?? '').toLowerCase()),
      });
    } else if (!attached) for (const child of p.parts) visit(child, false, false);
    else {
      requireSource(typeof key === 'string' && key.length > 0, 'missing-gmail-part-id');
      leaves.push({ part: p, key, bodyCandidate: false });
    }
  }
  visit(msg.payload, true, false);
  const selected =
    leaves.find((x) => x.bodyCandidate && x.part.mimeType?.toLowerCase() === 'text/html') ??
    leaves.find((x) => x.bodyCandidate);
  let body = '';
  let bodyStatus: SourcePayloads['gmail']['bodyStatus'] = 'source-empty';
  if (selected) {
    const ref = selected.part.body;
    if (ref?.attachmentId && !ref.data) bodyStatus = 'not-downloaded';
    else if (ref?.data) {
      const data = ref.data;
      if (!/^[A-Za-z0-9_-]*={0,2}$/.test(data) || data.replace(/=+$/, '').length % 4 === 1) bodyStatus = 'failed';
      else {
        body = selectBody(selected.part).body;
        bodyStatus = body ? 'ok' : 'failed';
      }
    } else if ((ref?.size ?? 0) > 0) bodyStatus = 'not-downloaded';
  }
  const encrypted = (p: GmailPart): boolean =>
    ['multipart/encrypted', 'application/pkcs7-mime', 'application/x-pkcs7-mime', 'application/pgp-encrypted'].includes(
      p.mimeType ?? '',
    ) || (p.parts ?? []).some(encrypted);
  if (encrypted(msg.payload) && !body) bodyStatus = 'encrypted';
  // Multiple same-format inline sections cannot be presented as a complete body
  // when only the preferred section is selected.
  if (
    bodyStatus === 'ok' &&
    leaves.filter((x) => x.bodyCandidate && x.part.mimeType === selected?.part.mimeType).length > 1
  )
    bodyStatus = 'partial';
  const attachments: GmailAttachment[] = [];
  for (const leaf of leaves) {
    const p = leaf.part,
      ref = p.body;
    // Inline alternate text is already represented by the selected body. Deferred selected text needs a job.
    if (leaf.bodyCandidate && (leaf !== selected || !ref?.attachmentId || ref.data)) continue;
    if (!leaf.bodyCandidate && !ref?.attachmentId && ref?.data === undefined && !p.filename) continue;
    const h = (name: string) => p.headers?.find((x) => x.name.toLowerCase() === name)?.value ?? null;
    attachments.push({
      partKey: leaf.key,
      attachmentId: ref?.attachmentId ?? null,
      filename: p.filename ?? '',
      mimeType: p.mimeType ?? 'application/octet-stream',
      disposition: h('content-disposition'),
      contentId: h('content-id'),
      size: ref?.size ?? null,
      bodyFormat: leaf === selected ? (p.mimeType?.toLowerCase() === 'text/html' ? 'html' : 'text') : null,
      charset: charsetOf(p) ?? null,
      inlineData: ref?.data ?? null,
    });
  }
  const receivedAt = validDate(msg.internalDate);
  const sent = Date.parse(header('date') ?? '');
  return {
    source: 'gmail',
    nativeKey: msg.id,
    messageId: msg.id,
    threadId: msg.threadId || null,
    timestamp: receivedAt,
    receivedAt,
    sentAt: Number.isFinite(sent) ? sent : null,
    title: header('subject') ?? null,
    context:
      opts.contextOverride ??
      classifyParticipants(
        participants.map((p) => p.value),
        { account: opts.selfEmail, addresses: opts.ownAddresses ?? [], personal: opts.personalAddresses ?? [] },
        opts.workDomains,
      ),
    body,
    bodyFormat: selected?.part.mimeType?.toLowerCase() === 'text/html' ? 'html' : 'text',
    bodyStatus,
    headers,
    participants,
    labels: [...new Set(msg.labelIds ?? [])].sort(),
    attachments,
    preview: decodeSnippet(msg.snippet),
    // Gmail's /mail/u/N/ takes an account index only (an address there is a 404); `authuser` names it by address.
    deepLink: `https://mail.google.com/mail/${opts.selfEmail ? `?authuser=${encodeURIComponent(opts.selfEmail)}` : 'u/0/'}#all/${encodeURIComponent(msg.id)}`,
    ...(msg.historyId ? { providerRevision: msg.historyId } : {}),
  };
}
