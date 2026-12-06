/** imessage source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import { requireSource, object, text, key, date, nullableText, list, type PayloadFields } from '../checks';
import type { BasePayload } from './base';
/** A handle as imsg reported it plus its identifier from shared/node/phone.ts. */
export interface ImessageHandle {
  handle: string;
  kind: 'email' | 'phone' | 'handle';
  value: string;
}
/**
 * One party to one message, as mail records them. `self` is the user of this
 * Mac, whose handle is the receiving handle when the helper reported one.
 * Messages keeps no per-message recipient list, so recipients are the chat's
 * members as the helper reported them when the message was imported.
 */
export interface ImessageParticipant {
  role: 'sender' | 'to';
  self: boolean;
  /** Null only for the user when the helper reported no receiving handle. */
  handle: ImessageHandle | null;
}
export interface ImessageAttachment {
  /** Stable within its message: derived from the stored path, else the ordinal. */
  key: string;
  filename: string;
  transferName: string;
  uti: string | null;
  mimeType: string | null;
  size: number | null;
  sticker: boolean;
  /** The helper-resolved original under ~/Library/Messages/Attachments; read only. */
  originalPath: string | null;
  missing: boolean;
}
export interface ImessageReaction {
  rowId: number;
  type: string;
  emoji: string;
  /** Null for the user's own reactions. */
  sender: ImessageHandle | null;
  direction: 'incoming' | 'outgoing';
  createdAt: number;
}
export type ImessagePayload = BasePayload & {
  source: 'imessage';
  /** Helper row number: an ordering hint, never identity. */
  rowId: number;
  /** Chat GUID; the chat's identity within its account. */
  chatKey: string;
  /** The chat as the helper reports it now; stored once per chat. */
  chat: {
    rowId: number;
    identifier: string;
    name: string;
    isGroup: boolean;
    service: string;
    members: ImessageHandle[];
  };
  /**
   * Sender and recipients. The user appears exactly once, as the sender of
   * an outgoing message or a recipient of an incoming one. An incoming
   * sender the helper did not report stays absent.
   */
  participants: ImessageParticipant[];
  direction: 'incoming' | 'outgoing';
  service: string;
  receivingHandle: string | null;
  replyToGuid: string | null;
  threadOriginatorGuid: string | null;
  attachments: ImessageAttachment[];
  reactions: ImessageReaction[];
};
/** The `imessage` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateImessagePayload(value: PayloadFields): asserts value is PayloadFields & ImessagePayload {
  const handle = (h: unknown): void => {
    object(h);
    key(h.handle);
    requireSource(typeof h.kind === 'string' && ['email', 'phone', 'handle'].includes(h.kind), 'invalid-identifier');
    key(h.value);
  };
  const direction = (d: unknown): void => requireSource(d === 'incoming' || d === 'outgoing', 'invalid-direction');
  const rowId = (n: unknown): void =>
    requireSource(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0, 'invalid-row-id');
  rowId(value.rowId);
  key(value.chatKey);
  object(value.chat);
  rowId(value.chat.rowId);
  text(value.chat.identifier);
  text(value.chat.name);
  text(value.chat.service);
  requireSource(typeof value.chat.isGroup === 'boolean', 'invalid-chat');
  list(value.chat.members);
  value.chat.members.forEach(handle);
  direction(value.direction);
  list(value.participants);
  const parties = new Set<string>();
  let senders = 0,
    selves = 0;
  for (const participant of value.participants) {
    object(participant);
    requireSource(participant.role === 'sender' || participant.role === 'to', 'invalid-role');
    requireSource(typeof participant.self === 'boolean', 'invalid-participant');
    const party = participant.handle;
    if (party === null) requireSource(participant.self, 'invalid-participant');
    else handle(party);
    if (participant.role === 'sender') senders++;
    if (participant.self) {
      selves++;
      // The user sends outgoing messages and receives incoming ones.
      requireSource(participant.role === (value.direction === 'outgoing' ? 'sender' : 'to'), 'participant-direction');
    } else {
      const id = `${participant.role}:${(party as unknown as ImessageHandle).value}`;
      requireSource(!parties.has(id), 'duplicate-participant');
      parties.add(id);
    }
  }
  requireSource(senders <= 1 && selves === 1, 'invalid-participants');
  text(value.service);
  for (const field of ['receivingHandle', 'replyToGuid', 'threadOriginatorGuid']) nullableText(value[field]);
  list(value.attachments);
  const keys = new Set<string>();
  for (const attachment of value.attachments) {
    object(attachment);
    key(attachment.key);
    text(attachment.key);
    requireSource(!keys.has(attachment.key), 'duplicate-attachment-key');
    keys.add(attachment.key);
    text(attachment.filename);
    text(attachment.transferName);
    for (const field of ['uti', 'mimeType', 'originalPath']) nullableText(attachment[field]);
    requireSource(
      attachment.size === null ||
        (typeof attachment.size === 'number' && Number.isSafeInteger(attachment.size) && attachment.size >= 0),
      'invalid-attachment-size',
    );
    requireSource(
      typeof attachment.sticker === 'boolean' && typeof attachment.missing === 'boolean',
      'invalid-attachment',
    );
  }
  list(value.reactions);
  for (const reaction of value.reactions) {
    object(reaction);
    rowId(reaction.rowId);
    text(reaction.type);
    text(reaction.emoji);
    if (reaction.sender !== null) handle(reaction.sender);
    direction(reaction.direction);
    date(reaction.createdAt);
  }
}
