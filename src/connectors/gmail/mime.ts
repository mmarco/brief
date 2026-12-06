/**
 * MIME part selection for a Gmail `users.messages.get?format=full` payload.
 * Pure — no I/O, no Electron, no network.
 *
 * Gmail hands back the message as a tree of parts. The body we want is the
 * first *displayable* leaf, preferring `text/html` over `text/plain` (HTML is
 * the richer original; the markdown derivation downstream handles the tags):
 *
 *   multipart/mixed
 *     ├─ multipart/alternative
 *     │    ├─ text/plain      ← fallback
 *     │    └─ text/html       ← preferred
 *     └─ application/pdf (filename set)   ← attachment, never a body
 *
 * Two shapes exist for a part's bytes:
 *   body.data          base64url of the content  → decode
 *   body.attachmentId  content lives behind a second fetch; Gmail does this
 *                      for large bodies. We do NOT chase it in this lane, so
 *                      the row is honestly marked `not-downloaded` rather
 *                      than silently empty.
 *
 * The returned `body` is RAW — the selected part's bytes, decoded from
 * base64url to UTF-8 and nothing more. Per the Content contract, `bodyMd` is
 * derived centrally elsewhere; this module never produces markdown.
 */

import { decodeCharset } from '../apple-mail/emlx.js';
import type { ContentBodyStatus } from '../../shared/web/types.js';

export interface GmailBodyRef {
  size?: number;
  data?: string;
  attachmentId?: string;
}

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: Array<{ name: string; value: string }>;
  body?: GmailBodyRef;
  parts?: GmailPart[];
}

export interface SelectedBody {
  /** Decoded bytes of the selected part. '' when nothing was selectable. */
  body: string;
  /** MIME type of the part `body` came from; null when none was selected. */
  mimeType: string | null;
  status: ContentBodyStatus;
}

/** Depth guard: a hostile or pathological message must not blow the stack. */
const MAX_DEPTH = 20;

/**
 * base64url → UTF-8. Gmail uses the URL-safe alphabet with padding stripped.
 * Node's 'base64url' decoder handles both alphabets and absent padding, so
 * this is a one-liner with a guard: a malformed blob must not abort a page of
 * 500 messages.
 */
export function decodeBase64Url(data: string, charset?: string): string {
  try {
    // Gmail hands back the part's own bytes and does NOT transcode them, so
    // the part's declared charset decides how to read them. Decoding
    // everything as UTF-8 turned every windows-1252 / iso-8859-1 / Shift_JIS
    // message into U+FFFD while still reporting bodyStatus 'ok'. Shares the
    // Apple Mail decoder so both connectors agree on charset handling.
    return decodeCharset(Buffer.from(data, 'base64url'), charset);
  } catch {
    return '';
  }
}

/** `Content-Type: text/html; charset="iso-8859-1"` → `iso-8859-1`. */
export function charsetOf(part: GmailPart): string | undefined {
  for (const h of part.headers ?? []) {
    if ((h.name ?? '').toLowerCase() !== 'content-type') continue;
    const m = /;\s*charset\s*=\s*("[^"]*"|'[^']*'|[^;\s]+)/i.exec(h.value ?? '');
    if (m?.[1]) return m[1].replace(/^["']|["']$/g, '');
  }
  return undefined;
}

interface Candidate {
  text: string;
  mimeType: string;
}

/**
 * Walk the part tree and pick a body.
 *
 * `deferred` records that we *found* a text part but its bytes live behind an
 * attachmentId — the difference between "this message has no body" and "we
 * did not download the body", which is exactly the distinction
 * ContentBodyStatus exists to preserve.
 */
export function selectBody(payload: GmailPart | undefined): SelectedBody {
  if (!payload) return { body: '', mimeType: null, status: 'source-empty' };

  // Collected rather than tracked in two `let`s: TypeScript's control-flow
  // analysis does not follow assignments made inside the visit() closure, so
  // `html ?? plain` would narrow to `never` at the pick site.
  const candidates: Candidate[] = [];
  let deferred = false;

  const visit = (part: GmailPart, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    const mime = (part.mimeType ?? '').toLowerCase();

    // An attached file is never the message body, even when it is text/*
    // (a forwarded .txt, an .ics invite). Gmail sets `filename` on exactly
    // those parts and leaves it empty on inline body parts.
    const isAttachment = typeof part.filename === 'string' && part.filename.length > 0;

    // An attached part's SUBTREE is not the message body either. Gmail sets
    // `filename` on a message/rfc822 wrapper but not on the parts inside it,
    // so recursing past this guard let a forwarded .eml's text/html surface
    // as a candidate — and text/html outranks the real message's text/plain
    // at the pick below. The result was Brief indexing, filing and
    // summarizing the attachment instead of the mail, silently, at the
    // sender's choosing.
    if (isAttachment) return;

    if (mime === 'text/html' || mime === 'text/plain') {
      const data = part.body?.data;
      if (typeof data === 'string' && data.length > 0) {
        const text = decodeBase64Url(data, charsetOf(part));
        if (text.length > 0) candidates.push({ text, mimeType: mime });
      } else if (typeof part.body?.attachmentId === 'string' && part.body.attachmentId.length > 0) {
        deferred = true;
      }
    }

    for (const child of part.parts ?? []) visit(child, depth + 1);
  };

  visit(payload, 0);

  // First text/html wins; first text/plain is the fallback.
  const picked = candidates.find((c) => c.mimeType === 'text/html') ?? candidates[0];
  if (picked) return { body: picked.text, mimeType: picked.mimeType, status: 'ok' };
  if (deferred) return { body: '', mimeType: null, status: 'not-downloaded' };
  return { body: '', mimeType: null, status: 'source-empty' };
}

/**
 * Inverse of the decode, used by the fixtures and by the normalizer that
 * folds gogcli's flattened message rows into the API-resource shape so there
 * is exactly ONE body-selection code path.
 */
export function encodeBase64Url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}
