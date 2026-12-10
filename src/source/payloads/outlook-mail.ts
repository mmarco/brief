/** outlook-mail source payloads and their validator (add-microsoft-outlook-mail). */
import { requireSource, object, text, key, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
import { validateMailFields, validateMailParticipants, type MailFields } from './mailFields';

export const OUTLOOK_FOLDER_ROLES = [
  'inbox',
  'sentitems',
  'drafts',
  'archive',
  'junkemail',
  'deleteditems',
  'outbox',
  'syncissues',
] as const;
export type OutlookFolderRole = (typeof OUTLOOK_FOLDER_ROLES)[number];
/** Roles whose folder, and every folder under it, Brief does not hold (spec: every folder except junk and trash). */
export const OUTLOOK_EXCLUDED_ROLES: ReadonlySet<OutlookFolderRole> = new Set([
  'junkemail',
  'deleteditems',
  'outbox',
  'syncissues',
]);
export interface OutlookMailFolderRef {
  id: string;
  role: OutlookFolderRole | null;
  name: string;
  held: boolean;
}
/**
 * One folder of Graph's tree as the connector reports it, and the stored view it gets back (D142, D143).
 * Defined here, not in src/db, because connectors may not import src/db (tests/architecture/rules.ts);
 * `src/db/outlook-mail/outlookMailFolders.ts` re-exports both.
 */
export interface OutlookFolderInput {
  id: string;
  parentId: string | null;
  name: string;
  role: OutlookFolderRole | null;
}
export interface OutlookFolderView {
  id: string;
  role: OutlookFolderRole | null;
  name: string;
  held: boolean;
  deltaLink: string | null;
}
export interface OutlookMailAttachment {
  attachmentId: string;
  kind: 'file' | 'item' | 'reference';
  filename: string;
  mimeType: string;
  size: number | null;
  isInline: boolean;
  contentId: string | null;
  /** Cloud links only: an https address, never downloaded. */
  link: string | null;
}
export type OutlookMailPayload = BasePayload &
  MailFields & {
    source: 'outlook-mail';
    internetMessageId: string | null;
    folder: OutlookMailFolderRef;
    isRead: boolean;
    flagged: boolean;
    isDraft: boolean;
    categories: string[];
    headers: Array<{ name: string; value: string }>;
    attachments: OutlookMailAttachment[];
    /** Graph's `sender` when it differs from `from` (sent on behalf); the `sender` participant is always From. */
    onBehalfOf: { address: string; name: string | null } | null;
    /** Graph's `replyTo`, kept apart from the shared participant roles. */
    replyTo: Array<{ address: string; name: string | null }>;
  };
const KINDS: ReadonlySet<unknown> = new Set(['file', 'item', 'reference']);
/** An https address on a named host with no credentials, checked as the URL parser reads it (as Slack's links are). */
export function isSafeHttpsUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !url.username && !url.password && url.hostname.includes('.');
}
/** A mailbox: a non-empty address with an `@`, and a name or null. */
function mailbox(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const { address, name } = value as Record<string, unknown>;
  return (
    typeof address === 'string' &&
    address.trim().length > 0 &&
    address.includes('@') &&
    (name === null || typeof name === 'string')
  );
}

/** The `outlook-mail` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateOutlookMailPayload(value: PayloadFields): asserts value is PayloadFields & OutlookMailPayload {
  validateMailParticipants(value);
  validateMailFields(value);
  // The key is the id that the message was first imported under. On the Outlook web app path a move gives a message a
  // new id (review 14.1, finding 4): `messageId` is its id now, and the record keeps its key.
  key(value.messageId);
  nullableText(value.internetMessageId);
  object(value.folder);
  key(value.folder.id);
  requireSource(
    value.folder.role === null || (OUTLOOK_FOLDER_ROLES as readonly unknown[]).includes(value.folder.role),
    'invalid-folder-role',
  );
  text(value.folder.name);
  requireSource(typeof value.folder.held === 'boolean', 'invalid-folder-held');
  for (const flag of ['isRead', 'flagged', 'isDraft'] as const)
    requireSource(typeof value[flag] === 'boolean', 'invalid-flag');
  list(value.categories);
  value.categories.forEach(text);
  list(value.headers);
  for (const header of value.headers) {
    object(header);
    text(header.name);
    text(header.value);
  }
  list(value.attachments);
  const ids = new Set<string>();
  for (const a of value.attachments) {
    object(a);
    key(a.attachmentId);
    text(a.attachmentId);
    requireSource(!ids.has(a.attachmentId), 'duplicate-attachment-id');
    ids.add(a.attachmentId);
    requireSource(KINDS.has(a.kind), 'invalid-attachment-kind');
    text(a.filename);
    text(a.mimeType);
    requireSource(
      a.size === null || (typeof a.size === 'number' && Number.isSafeInteger(a.size) && a.size >= 0),
      'invalid-attachment-size',
    );
    requireSource(typeof a.isInline === 'boolean', 'invalid-attachment-inline');
    nullableText(a.contentId);
    nullableText(a.link);
    requireSource(a.link === null || (a.kind === 'reference' && isSafeHttpsUrl(a.link)), 'invalid-attachment-link');
  }
  requireSource(value.onBehalfOf === null || mailbox(value.onBehalfOf), 'invalid-on-behalf-of');
  requireSource(Array.isArray(value.replyTo), 'invalid-reply-to');
  for (const address of value.replyTo) requireSource(mailbox(address), 'invalid-reply-to');
  requireSource(value.deepLink === undefined || isSafeHttpsUrl(value.deepLink), 'invalid-deep-link');
}
