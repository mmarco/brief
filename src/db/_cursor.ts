import { isMeetingSelection } from '../shared/web/meetingSelection';
/**
 * Cursor + limit helpers shared by every read-side query module.
 *
 * Cursor format: `${timestamp}|${id}` (pipe, not colon — Content ids
 * legitimately contain colons like `gmail:abc123`). Opaque to caller.
 *
 * MAX_LIMIT is the IPC trust-boundary cap; every handler that accepts a
 * numeric `limit` from the renderer enforces it through this constant.
 */

export const MAX_LIMIT = 1000;
import { createHash } from 'node:crypto';
import type { RagScope } from '../shared/web/ragSearch';

export class MalformedCursorError extends Error {
  constructor(cursor: string) {
    super(`Malformed cursor: ${JSON.stringify(cursor)}`);
    this.name = 'MalformedCursorError';
  }
}

export function encodeCursor(timestamp: number, id: string): string {
  return `${timestamp}|${id}`;
}

export function decodeCursor(cursor: string): { timestamp: number; id: string } {
  const sep = cursor.indexOf('|');
  if (sep <= 0) throw new MalformedCursorError(cursor);
  const tsStr = cursor.slice(0, sep);
  const id = cursor.slice(sep + 1);
  const timestamp = Number.parseInt(tsStr, 10);
  if (!Number.isFinite(timestamp) || id.length === 0) {
    throw new MalformedCursorError(cursor);
  }
  return { timestamp, id };
}

/**
 * A record listing's scope: the engine's scope plus the filters only the
 * record reads take (add-ask-attention-filters): one Slack reply chain, Inbox
 * members, unread Inbox items (which are Inbox members, so `unread` implies
 * `inbox`) and records that mention the user. Each flag is present only when
 * true; absent, `null` and `false` all mean "not given".
 */
export interface ListScope extends RagScope {
  contactExchanges?: true;
  replyThreadKey?: string;
  inbox?: boolean;
  unread?: boolean;
  mentionsMe?: boolean;
  /** `from` is Ask's default unread window (src/mcp/tools/scope.ts), not a date the model gave. */
  defaultWindow?: boolean;
  unreadDay?: string;
}

/**
 * MCP list cursors bind a keyset position to the exact normalized filters and
 * to whether the page carries whole records. Version 2 (broaden-ask-tools)
 * added the thread and `whole`; version 3 (add-ask-attention-filters) adds the
 * reply chain, `inbox`, `unread` and `mentionsMe`; version 4 (add-contact-management)
 * adds `group` and `relationship`. An older cursor is refused,
 * and the tool says to start again without one.
 */
const LIST_CURSOR_VERSION = 4;
export interface ScopedListCursor {
  timestamp: number;
  id: string;
  scope: ListScope;
  whole?: boolean;
}
export function canonicalListScope(scope: ListScope): ListScope {
  return {
    ...(scope.meetings ? { meetings: scope.meetings } : {}),
    ...(scope.sources?.length ? { sources: [...new Set(scope.sources)].sort() } : {}),
    ...(scope.from !== undefined ? { from: scope.from, allDayFrom: scope.allDayFrom } : {}),
    ...(scope.to !== undefined ? { to: scope.to, allDayTo: scope.allDayTo } : {}),
    ...(scope.contactId ? { contactId: scope.contactId, role: scope.role ?? 'any' } : {}),
    ...(scope.contactId && scope.contactExchanges ? { contactExchanges: true } : {}),
    ...(scope.group !== undefined ? { group: scope.group } : {}),
    ...(scope.relationship !== undefined ? { relationship: scope.relationship } : {}),
    ...(!scope.contactId && (scope.group !== undefined || scope.relationship !== undefined)
      ? { role: scope.role ?? 'any' }
      : {}),
    ...(scope.threadKey ? { threadKey: scope.threadKey } : {}),
    ...(scope.replyThreadKey ? { replyThreadKey: scope.replyThreadKey } : {}),
    ...(scope.mediaKind ? { mediaKind: scope.mediaKind } : {}),
    ...(scope.inbox === true || scope.unread === true ? { inbox: true } : {}),
    ...(scope.unread === true ? { unread: true } : {}),
    ...(scope.unreadDay ? { unreadDay: scope.unreadDay } : {}),
    ...(scope.mentionsMe === true ? { mentionsMe: true } : {}),
    ...(scope.defaultWindow === true && scope.from !== undefined ? { defaultWindow: true } : {}),
  };
}
export function sameListScope(a: ListScope, b: ListScope): boolean {
  return JSON.stringify(canonicalListScope(a)) === JSON.stringify(canonicalListScope(b));
}
const digest = (body: string): string => createHash('sha256').update(body).digest('base64url').slice(0, 22);
/** Chat preserves exact provider order strings and binds every window to its account/native target. */
export function encodeChatCursor(scope: string, order: string, id: string): string {
  const body = Buffer.from(JSON.stringify({ v: 1, s: scope, o: order, i: id })).toString('base64url');
  return `bc1.${body}.${digest(body)}`;
}
export function decodeChatCursor(cursor: string, scope: string): { order: string; id: string } {
  if (cursor.length > 4096) throw new Error('invalid-chat-cursor');
  const parts = /^bc1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(cursor);
  if (!parts || digest(parts[1]!) !== parts[2]) throw new Error('invalid-chat-cursor');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid-chat-cursor');
  }
  if (!value || typeof value !== 'object') throw new Error('invalid-chat-cursor');
  const p = value as Record<string, unknown>;
  if (
    p.v !== 1 ||
    p.s !== scope ||
    typeof p.o !== 'string' ||
    !p.o ||
    p.o.length > 512 ||
    typeof p.i !== 'string' ||
    !p.i ||
    p.i.length > 1024
  )
    throw new Error('invalid-chat-cursor');
  return { order: p.o, id: p.i };
}
/** Inbox generation vectors can cover many accounts; bind their digest, not a large cursor body. */
export function encodeAttentionCursor(scope: string, position: { timestamp: number; id: string }): string {
  return encodeChatCursor(`inbox:${digest(scope)}`, String(position.timestamp), position.id);
}
export function decodeAttentionCursor(cursor: string, scope: string): { timestamp: number; id: string } {
  const value = decodeChatCursor(cursor, `inbox:${digest(scope)}`),
    timestamp = Number(value.order);
  if (!Number.isSafeInteger(timestamp) || String(timestamp) !== value.order) throw new MalformedCursorError(cursor);
  return { timestamp, id: value.id };
}
/** Inbox Drafts and Sent: one merged (timestamp DESC, id DESC) position, bound to its tab and source choice. */
export function encodeOutboxCursor(scope: string, position: { timestamp: number; key: string }): string {
  return encodeChatCursor(`outbox:${digest(scope)}`, String(position.timestamp), position.key);
}
export function decodeOutboxCursor(cursor: string, scope: string): { timestamp: number; key: string } {
  const value = decodeChatCursor(cursor, `outbox:${digest(scope)}`),
    timestamp = Number(value.order);
  if (!Number.isSafeInteger(timestamp) || String(timestamp) !== value.order) throw new MalformedCursorError(cursor);
  return { timestamp, key: value.id };
}
export function encodeScopedListCursor(cursor: ScopedListCursor): string {
  const body = Buffer.from(
    JSON.stringify({
      v: LIST_CURSOR_VERSION,
      t: cursor.timestamp,
      i: cursor.id,
      s: canonicalListScope(cursor.scope),
      ...(cursor.whole ? { w: 1 } : {}),
    }),
  ).toString('base64url');
  return `br1.${body}.${digest(body)}`;
}
export function decodeScopedListCursor(cursor: string): ScopedListCursor {
  const parts = /^br1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(cursor);
  if (!parts || digest(parts[1]!) !== parts[2]) throw new MalformedCursorError(cursor);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    throw new MalformedCursorError(cursor);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new MalformedCursorError(cursor);
  const o = parsed as Record<string, unknown>;
  if (
    o.v !== LIST_CURSOR_VERSION ||
    (o.w !== undefined && o.w !== 1) ||
    typeof o.t !== 'number' ||
    !Number.isSafeInteger(o.t) ||
    o.t < -1 ||
    typeof o.i !== 'string' ||
    !o.i ||
    !o.s ||
    typeof o.s !== 'object' ||
    Array.isArray(o.s)
  )
    throw new MalformedCursorError(cursor);
  const s = o.s as Record<string, unknown>;
  if (s.meetings !== undefined && !isMeetingSelection(s.meetings)) throw new MalformedCursorError(cursor);
  if (s.sources !== undefined && (!Array.isArray(s.sources) || s.sources.some((x) => typeof x !== 'string')))
    throw new MalformedCursorError(cursor);
  for (const key of ['from', 'to', 'allDayFrom', 'allDayTo'])
    if (s[key] !== undefined && (typeof s[key] !== 'number' || !Number.isSafeInteger(s[key])))
      throw new MalformedCursorError(cursor);
  if ((s.from === undefined) !== (s.allDayFrom === undefined) || (s.to === undefined) !== (s.allDayTo === undefined))
    throw new MalformedCursorError(cursor);
  if (s.contactId !== undefined && (typeof s.contactId !== 'string' || !s.contactId))
    throw new MalformedCursorError(cursor);
  if (s.contactExchanges !== undefined && (s.contactExchanges !== true || !s.contactId))
    throw new MalformedCursorError(cursor);
  if (s.group !== undefined && (typeof s.group !== 'string' || !s.group || s.group.length > 2000))
    throw new MalformedCursorError(cursor);
  if (
    s.relationship !== undefined &&
    (typeof s.relationship !== 'string' || !s.relationship || s.relationship.length > 60)
  )
    throw new MalformedCursorError(cursor);
  // A role belongs to a Contact, or (add-contact-management) to the people a group or relationship names.
  if (
    s.role !== undefined &&
    (typeof s.role !== 'string' ||
      !['sender', 'recipient', 'any', 'organizer', 'attendee'].includes(s.role) ||
      (s.contactId === undefined && s.group === undefined && s.relationship === undefined))
  )
    throw new MalformedCursorError(cursor);
  if (s.threadKey !== undefined && (typeof s.threadKey !== 'string' || !s.threadKey))
    throw new MalformedCursorError(cursor);
  if (
    s.mediaKind !== undefined &&
    (typeof s.mediaKind !== 'string' ||
      !['image', 'sticker', 'video', 'audio', 'document', 'other'].includes(s.mediaKind))
  )
    throw new MalformedCursorError(cursor);
  if (s.replyThreadKey !== undefined && (typeof s.replyThreadKey !== 'string' || !s.replyThreadKey))
    throw new MalformedCursorError(cursor);
  if (s.unreadDay !== undefined && typeof s.unreadDay !== 'string') throw new MalformedCursorError(cursor);
  for (const key of ['inbox', 'unread', 'mentionsMe', 'defaultWindow'])
    if (s[key] !== undefined && s[key] !== true) throw new MalformedCursorError(cursor);
  const scope = canonicalListScope(s as ListScope);
  if (!sameListScope(s as ListScope, scope)) throw new MalformedCursorError(cursor);
  return { timestamp: o.t, id: o.i, scope, ...(o.w === 1 ? { whole: true } : {}) };
}

/**
 * `list_threads` cursors (broaden-ask-tools): a keyset position over threads
 * (newest record time, thread key) bound to the normalized scope and the
 * folded query words of the first page.
 */
export interface ThreadListCursor {
  newest: number;
  threadKey: string;
  scope: RagScope;
  query: string;
}
export function encodeThreadListCursor(cursor: ThreadListCursor): string {
  const body = Buffer.from(
    JSON.stringify({
      v: 1,
      t: cursor.newest,
      k: cursor.threadKey,
      s: canonicalListScope(cursor.scope),
      q: cursor.query,
    }),
  ).toString('base64url');
  return `bt1.${body}.${digest(body)}`;
}
export function decodeThreadListCursor(cursor: string): ThreadListCursor {
  const parts = /^bt1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(cursor);
  if (!parts || digest(parts[1]!) !== parts[2]) throw new MalformedCursorError(cursor);
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    throw new MalformedCursorError(cursor);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new MalformedCursorError(cursor);
  const o = parsed as Record<string, unknown>;
  // Any safe integer: a thread's newest record can predate 1970 (an imported archive); -1 also marks undated.
  if (
    o.v !== 1 ||
    typeof o.t !== 'number' ||
    !Number.isSafeInteger(o.t) ||
    typeof o.k !== 'string' ||
    !o.k ||
    typeof o.q !== 'string' ||
    !o.s ||
    typeof o.s !== 'object' ||
    Array.isArray(o.s)
  )
    throw new MalformedCursorError(cursor);
  const scope = canonicalListScope(o.s as RagScope);
  if (!sameListScope(o.s as RagScope, scope)) throw new MalformedCursorError(cursor);
  return { newest: o.t, threadKey: o.k, scope, query: o.q };
}

/**
 * The Identities page's keyset cursor (add-contact-management): identity kind
 * then value, bound to the list's filter so a cursor from another tab is
 * refused (MalformedCursorError).
 */
export function encodeIdentityCursor(filter: string, kind: string, value: string): string {
  return encodeChatCursor(`identities:${filter}`, kind, value);
}
export function decodeIdentityCursor(cursor: string, filter: string): { kind: string; value: string } {
  try {
    const { order, id } = decodeChatCursor(cursor, `identities:${filter}`);
    return { kind: order, value: id };
  } catch {
    throw new MalformedCursorError(cursor);
  }
}

/** Grouped Inbox has three order fields and distinguishes stale generations from bad scopes. */
export interface InboxGroupPosition {
  timestamp: number;
  micro: number;
  key: string;
}
/** Unread first's part (harmonize-inbox-view-controls D4): groups with an unread qualifying message, then the others. */
export type InboxGroupPhase = 'unread' | 'read';
/**
 * The parts that lead the time position: the priority group's rank while Needs your attention is grouped
 * (add-inbox-priorities D7), then Unread first's part. Each is absent when the list has no such part.
 */
export interface InboxGroupParts {
  group?: number;
  phase?: InboxGroupPhase;
}
export function encodeInboxGroupCursor(
  scope: string,
  generation: string,
  position: InboxGroupPosition & InboxGroupParts,
): string {
  const { group, ...rest } = position;
  const body = Buffer.from(
    JSON.stringify({ v: 1, s: scope, g: generation, ...(group !== undefined ? { group } : {}), ...rest }),
  ).toString('base64url');
  return `bi1.${body}.${digest(body)}`;
}
export function decodeInboxGroupCursor(
  cursor: string,
  scope: string,
  generation: string,
): InboxGroupPosition & InboxGroupParts {
  if (cursor.length > 262_144) throw new Error('invalid-inbox-conversation-cursor');
  const parts = /^bi1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(cursor);
  if (!parts || digest(parts[1]!) !== parts[2]) throw new Error('invalid-inbox-conversation-cursor');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid-inbox-conversation-cursor');
  }
  if (!value || typeof value !== 'object') throw new Error('invalid-inbox-conversation-cursor');
  const p = value as Record<string, unknown>;
  if (
    p.v !== 1 ||
    p.s !== scope ||
    typeof p.g !== 'string' ||
    typeof p.timestamp !== 'number' ||
    !Number.isSafeInteger(p.timestamp) ||
    typeof p.micro !== 'number' ||
    !Number.isInteger(p.micro) ||
    p.micro < 0 ||
    p.micro > 999 ||
    typeof p.key !== 'string' ||
    !p.key ||
    (p.phase !== undefined && p.phase !== 'unread' && p.phase !== 'read') ||
    (p.group !== undefined && (typeof p.group !== 'number' || !Number.isSafeInteger(p.group) || p.group < 0))
  )
    throw new Error('invalid-inbox-conversation-cursor');
  if (p.g !== generation) throw new Error('inbox-conversations-changed');
  return {
    ...(typeof p.group === 'number' ? { group: p.group } : {}),
    timestamp: p.timestamp,
    micro: p.micro,
    key: p.key,
    ...(p.phase ? { phase: p.phase } : {}),
  };
}

/**
 * Mark all read's Unread snapshot: the (account id, record id) position plus the watermark fixed by its first page,
 * the newest `source_records` row then (its rowid and id), so a later page never reaches a record that arrived since.
 */
export interface UnreadSnapshotPosition {
  accountId: string;
  recordId: string;
  watermark: number;
  watermarkId: string;
}
export function encodeUnreadSnapshotCursor(scope: string, position: UnreadSnapshotPosition): string {
  const body = Buffer.from(JSON.stringify({ v: 1, s: scope, ...position })).toString('base64url');
  return `bu1.${body}.${digest(body)}`;
}
export function decodeUnreadSnapshotCursor(cursor: string, scope: string): UnreadSnapshotPosition {
  if (cursor.length > 8192) throw new Error('invalid-inbox-snapshot-cursor');
  const parts = /^bu1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{22})$/.exec(cursor);
  if (!parts || digest(parts[1]!) !== parts[2]) throw new Error('invalid-inbox-snapshot-cursor');
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  } catch {
    throw new Error('invalid-inbox-snapshot-cursor');
  }
  if (!value || typeof value !== 'object') throw new Error('invalid-inbox-snapshot-cursor');
  const p = value as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1024;
  if (
    p.v !== 1 ||
    p.s !== scope ||
    !text(p.accountId) ||
    !text(p.recordId) ||
    !text(p.watermarkId) ||
    typeof p.watermark !== 'number' ||
    !Number.isSafeInteger(p.watermark) ||
    p.watermark < 1
  )
    throw new Error('invalid-inbox-snapshot-cursor');
  return { accountId: p.accountId, recordId: p.recordId, watermark: p.watermark, watermarkId: p.watermarkId };
}
