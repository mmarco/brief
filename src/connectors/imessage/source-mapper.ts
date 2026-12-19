import { SourceItemError } from '../../source/itemErrors';
import { observeSourceRead, SourceReadIncompatibleError } from '../../shared/node/sourceReadTrace';
/**
 * The imsg v0.8.1 row boundary for the source path. Validates exactly what the
 * helper returns (RPCPayloads.swift / OutputModels.swift at the pinned tag) and
 * maps it into the typed payload. Nothing is invented, and nothing touches the
 * Address Book: handles are normalized through shared/node/phone.ts only.
 *
 *   chats.list      -> validateImsgChats    -> ImsgSourceChat[]
 *   messages.history-> validateImsgMessages -> ImsgSourceMessage[] (for one chat)
 *                   -> mapImessageSource    -> SourcePayloads['imessage']
 *
 * Known v0.8.1 facts this relies on: history is newest first, `start` is
 * inclusive and `end` exclusive, tapbacks arrive inside `reactions` rather than
 * as rows, an outgoing row's `sender` is not a reliable sender (the real-store
 * probe saw the receiving handle or the chat identifier), and there is no
 * edit/unsend field and no attachment GUID.
 */
import { createHash } from 'node:crypto';
import {
  requireSource,
  SourceContractError,
  type ImessageAttachment,
  type ImessageHandle,
  type ImessageParticipant,
  type ImessageReaction,
  type JsonValue,
  type SourcePayloads,
} from '../../source/contract';
import { canonical } from '../../source/fingerprint';
import { normalizeHandleToE164 } from './normalize';

export interface ImsgSourceChat {
  id: number;
  guid: string;
  identifier: string;
  name: string;
  service: string;
  /** Null when the helper's date does not parse; such a chat is always read. */
  lastMessageAt: number | null;
  participants: string[];
  isGroup: boolean;
}
export interface ImsgSourceAttachment {
  filename: string;
  transferName: string;
  uti: string;
  mimeType: string;
  totalBytes: number;
  isSticker: boolean;
  originalPath: string;
  missing: boolean;
}
export interface ImsgSourceReaction {
  id: number;
  type: string;
  emoji: string;
  sender: string;
  isFromMe: boolean;
  createdAt: number;
}
export interface ImsgSourceMessage {
  id: number;
  chatId: number;
  guid: string;
  sender: string;
  isFromMe: boolean;
  read?: boolean;
  text: string;
  createdAt: number;
  attachments: ImsgSourceAttachment[];
  reactions: ImsgSourceReaction[];
  destinationCallerId: string | null;
  replyToGuid: string | null;
  threadOriginatorGuid: string | null;
  chatGuid: string;
  chatIdentifier: string;
  chatName: string;
  participants: string[];
  isGroup: boolean;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
function row(value: unknown): asserts value is Record<string, unknown> {
  requireSource(value !== null && typeof value === 'object' && !Array.isArray(value), 'imessage-invalid-row');
}
function str(value: unknown): string {
  requireSource(typeof value === 'string', 'imessage-invalid-row');
  return value;
}
function key(value: unknown): string {
  const s = str(value);
  requireSource(s.length > 0, 'imessage-invalid-row');
  return s;
}
function int(value: unknown): number {
  requireSource(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0, 'imessage-invalid-row');
  return value;
}
function bool(value: unknown): boolean {
  requireSource(typeof value === 'boolean', 'imessage-invalid-row');
  return value;
}
function strings(value: unknown): string[] {
  requireSource(Array.isArray(value) && value.every((v) => typeof v === 'string'), 'imessage-invalid-row');
  return value as string[];
}
function optional(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return str(value);
}
/** ISO-8601 from the helper to epoch ms. A missing or odd date fails the page. */
export function imsgDate(value: unknown): number {
  requireSource(typeof value === 'string' && ISO.test(value), 'imessage-invalid-date');
  const ms = Date.parse(value);
  requireSource(Number.isSafeInteger(ms), 'imessage-invalid-date');
  return ms;
}

function chatRow(c: unknown): ImsgSourceChat {
  row(c);
  let lastMessageAt: number | null = null;
  try {
    lastMessageAt = imsgDate(c.last_message_at);
  } catch {
    lastMessageAt = null;
  }
  return {
    id: int(c.id),
    guid: key(c.guid),
    identifier: str(c.identifier),
    name: str(c.name),
    service: str(c.service),
    lastMessageAt,
    participants: strings(c.participants),
    isGroup: bool(c.is_group),
  };
}

export function validateImsgChats(result: unknown): ImsgSourceChat[] {
  row(result);
  requireSource(Array.isArray(result.chats), 'imessage-invalid-row');
  return result.chats.map(chatRow);
}

export function validateImsgMessages(result: unknown, chatId: number): ImsgSourceMessage[] {
  row(result);
  requireSource(Array.isArray(result.messages), 'imessage-invalid-row');
  return result.messages.map((m: unknown) => messageRow(m, chatId));
}

/** 1 row of a helper answer, read on its own (make-source-imports-resilient 15.3). */
export type ImsgRowRead<T> =
  | { ok: true; value: T }
  /**
   * `key`: the row's own id when the row gives one. `code`: the item code of its fault. `digest`: a digest of the raw
   * row, the same each time the helper gives that row (review S5).
   */
  | { ok: false; key: string | null; code: string; digest: string };

/** Validate the helper list and record which operation can prove a later recovery. */
function answerList(result: unknown, field: 'chats' | 'messages', chatId?: number): unknown[] {
  const list =
    result !== null && typeof result === 'object' && !Array.isArray(result)
      ? (result as Record<string, unknown>)[field]
      : undefined;
  const operation = `imessage.${field}`;
  if (!Array.isArray(list)) {
    if (chatId !== undefined) throw new SourceItemError('imessage-chat-unreadable', 'chat', String(chatId));
    throw new SourceReadIncompatibleError(operation);
  }
  observeSourceRead(operation);
  return list;
}

/** Reads 1 row. A fault of the row's form gives its code; any other error is a fault of Brief and is thrown. */
function readRow<T>(raw: unknown, read: (raw: unknown) => T, key: (raw: unknown) => string | null): ImsgRowRead<T> {
  try {
    return { ok: true, value: read(raw) };
  } catch (error) {
    if (!(error instanceof SourceContractError)) throw error;
    const digest = createHash('sha256')
      .update(canonical((raw ?? null) as JsonValue))
      .digest('hex')
      .slice(0, 16);
    return { ok: false, key: key(raw), code: error.code, digest };
  }
}

const field = (raw: unknown, name: string): unknown =>
  raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)[name] : undefined;

/**
 * The chat list, entry by entry. An entry of another form is `imessage-chat-unreadable`, with the chat's row id as its
 * key when the entry gives one. The list itself of another form fails the source.
 */
export function readImsgChats(result: unknown): Array<ImsgRowRead<ImsgSourceChat>> {
  return answerList(result, 'chats').map((raw) => {
    const read = readRow(raw, chatRow, (c) => {
      const id = field(c, 'id');
      return typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 ? String(id) : null;
    });
    return read.ok ? read : { ...read, code: 'imessage-chat-unreadable' };
  });
}

/**
 * The rows of 1 history page, row by row, in the helper's order (newest first). A row of another form gives its own
 * item code (`imessage-invalid-row`, `imessage-invalid-date`, `imessage-wrong-chat`), with its guid as its key when the
 * row gives one. The page itself of another form fails the source.
 */
export function readImsgMessages(result: unknown, chatId: number): Array<ImsgRowRead<ImsgSourceMessage>> {
  return answerList(result, 'messages', chatId).map((raw) =>
    readRow(
      raw,
      (m) => messageRow(m, chatId),
      (m) => {
        const guid = field(m, 'guid');
        return typeof guid === 'string' && guid.length > 0 ? guid : null;
      },
    ),
  );
}

function messageRow(m: unknown, chatId: number): ImsgSourceMessage {
  row(m);
  requireSource(m.chat_id === chatId, 'imessage-wrong-chat');
  requireSource(Array.isArray(m.attachments) && Array.isArray(m.reactions), 'imessage-invalid-row');
  return {
    id: int(m.id),
    chatId,
    guid: key(m.guid),
    sender: str(m.sender),
    isFromMe: bool(m.is_from_me),
    ...(typeof m.is_read === 'boolean' ? { read: m.is_read } : {}),
    text: str(m.text),
    createdAt: imsgDate(m.created_at),
    attachments: m.attachments.map((a: unknown): ImsgSourceAttachment => {
      row(a);
      return {
        filename: str(a.filename),
        transferName: str(a.transfer_name),
        uti: str(a.uti),
        mimeType: str(a.mime_type),
        totalBytes: int(a.total_bytes),
        isSticker: bool(a.is_sticker),
        originalPath: str(a.original_path),
        missing: bool(a.missing),
      };
    }),
    reactions: m.reactions.map((r: unknown): ImsgSourceReaction => {
      row(r);
      return {
        id: int(r.id),
        type: str(r.type),
        emoji: str(r.emoji),
        sender: str(r.sender),
        isFromMe: bool(r.is_from_me),
        createdAt: imsgDate(r.created_at),
      };
    }),
    destinationCallerId: optional(m.destination_caller_id),
    replyToGuid: optional(m.reply_to_guid),
    threadOriginatorGuid: optional(m.thread_originator_guid),
    chatGuid: str(m.chat_guid),
    chatIdentifier: str(m.chat_identifier),
    chatName: str(m.chat_name),
    participants: strings(m.participants),
    isGroup: bool(m.is_group),
  };
}

/** The raw handle plus its identifier from the one phone formatter. */
export function sourceHandle(raw: string, region: string): ImessageHandle | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = normalizeHandleToE164(trimmed, region);
  return n.kind === 'unknown'
    ? { handle: raw, kind: 'handle', value: trimmed }
    : { handle: raw, kind: n.kind, value: n.value };
}

function attachmentKey(a: ImsgSourceAttachment, ordinal: number): string {
  // chat.db stores one path per attachment, under a per-attachment GUID folder.
  return a.filename
    ? 'path:' + createHash('sha256').update(a.filename).digest('hex').slice(0, 32)
    : `ordinal:${ordinal}`;
}

/**
 * Sender and recipients of one message. Messages records no recipient list per
 * message, so recipients are the chat's members as reported now: all of them
 * for an outgoing message, the user plus everyone but the sender for an
 * incoming one. The user appears once, marked `self`, never inferred from a
 * member handle.
 */
export function messageParticipants(
  direction: 'incoming' | 'outgoing',
  sender: ImessageHandle | null,
  self: ImessageHandle | null,
  members: readonly ImessageHandle[],
): ImessageParticipant[] {
  const others: ImessageParticipant[] = [];
  const seen = new Set<string>([
    ...(self ? [self.value] : []),
    ...(direction === 'incoming' && sender ? [sender.value] : []),
  ]);
  for (const handle of members)
    if (!seen.has(handle.value)) {
      seen.add(handle.value);
      others.push({ role: 'to', self: false, handle });
    }
  if (direction === 'outgoing') return [{ role: 'sender', self: true, handle: self }, ...others];
  return [
    ...(sender ? [{ role: 'sender' as const, self: false, handle: sender }] : []),
    { role: 'to', self: true, handle: self },
    ...others,
  ];
}

export interface MapImessageOptions {
  /** The Mac's region for local-format phones (app.getLocaleCountryCode()). */
  region: string;
}

export function mapImessageSource(
  m: ImsgSourceMessage,
  chat: ImsgSourceChat,
  opts: MapImessageOptions,
): SourcePayloads['imessage'] {
  const chatKey = m.chatGuid || chat.guid;
  requireSource(chatKey.length > 0, 'imessage-invalid-row');
  const members: ImessageHandle[] = [];
  const seen = new Set<string>();
  for (const raw of m.participants) {
    const h = sourceHandle(raw, opts.region);
    if (h && !seen.has(h.handle)) {
      seen.add(h.handle);
      members.push(h);
    }
  }
  const keys = new Set<string>();
  const attachments = m.attachments.map((a, i): ImessageAttachment => {
    let k = attachmentKey(a, i);
    if (keys.has(k)) k = `${k}#${i}`;
    keys.add(k);
    return {
      key: k,
      filename: a.filename,
      transferName: a.transferName,
      uti: a.uti || null,
      mimeType: a.mimeType || null,
      size: a.totalBytes,
      sticker: a.isSticker,
      originalPath: a.originalPath || null,
      missing: a.missing || !a.originalPath,
    };
  });
  const reactions = m.reactions.map((r): ImessageReaction => ({
    rowId: r.id,
    type: r.type,
    emoji: r.emoji,
    sender: r.isFromMe ? null : sourceHandle(r.sender, opts.region),
    direction: r.isFromMe ? 'outgoing' : 'incoming',
    createdAt: r.createdAt,
  }));
  return {
    source: 'imessage',
    nativeKey: m.guid,
    rowId: m.id,
    chatKey,
    chat: {
      rowId: chat.id,
      identifier: m.chatIdentifier || chat.identifier,
      name: m.chatName,
      isGroup: m.isGroup,
      service: chat.service,
      members,
    },
    // An outgoing row's `sender` is unreliable (the probe saw the receiving
    // handle or the chat identifier), so the user is the sender there instead.
    participants: messageParticipants(
      m.isFromMe ? 'outgoing' : 'incoming',
      m.isFromMe ? null : sourceHandle(m.sender, opts.region),
      m.destinationCallerId === null ? null : sourceHandle(m.destinationCallerId, opts.region),
      members,
    ),
    direction: m.isFromMe ? 'outgoing' : 'incoming',
    service: chat.service,
    receivingHandle: m.destinationCallerId,
    replyToGuid: m.replyToGuid,
    threadOriginatorGuid: m.threadOriginatorGuid,
    context: 'personal',
    title: null,
    timestamp: m.createdAt,
    // Attachment names never join the body; they live in `attachments`.
    body: m.text,
    bodyFormat: 'text',
    bodyStatus: m.text.trim() ? 'ok' : 'source-empty',
    attachments,
    reactions,
  };
}
