/** whatsapp source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import {
  requireSource,
  object,
  text,
  key,
  date,
  optionalDate,
  nullableText,
  list,
  type PayloadFields,
} from '../checks';
import type { BasePayload } from './base';
/**
 * One WhatsApp party as the helper stored it: the raw JID plus its identifier.
 * A `@s.whatsapp.net` user is a phone (E.164 from shared/node/phone.ts); a
 * LID the helper could not resolve stays a `handle` (`lid:<user>`), never a
 * phone. `name` is what WhatsApp shows the user for that party (an observed
 * record name: the user's own contact name, else business or profile name).
 */
export interface WhatsappParty {
  jid: string;
  kind: 'phone' | 'handle';
  value: string;
  name: string | null;
}
/**
 * Sender and recipients of one message. The user appears exactly once, marked
 * `self`: the sender of an outgoing message, a recipient of an incoming one.
 * Group recipients are the group chat's members as the helper reported them
 * when the message was imported, never a delivery list.
 */
export interface WhatsappParticipant {
  role: 'sender' | 'to';
  self: boolean;
  party: WhatsappParty;
}
export interface WhatsappAttachment {
  /** Stable within its message (one media item per WhatsApp message). */
  key: string;
  /** The media type: image, video, gif, audio, document, sticker. */
  mediaType: string;
  mimeType: string | null;
  filename: string | null;
  size: number | null;
  caption: string | null;
  /** WhatsApp gave the helper what a download needs. */
  downloadable: boolean;
  /** When the helper learned WhatsApp no longer serves it. */
  unavailableAt: number | null;
}
export interface WhatsappReaction {
  emoji: string;
  sender: WhatsappParty;
  self: boolean;
  createdAt: number;
}
export const WHATSAPP_DELETION_REASONS = ['sender-deleted', 'deleted-for-me', 'deleted'] as const;
export type WhatsappDeletionReason = (typeof WHATSAPP_DELETION_REASONS)[number];
/**
 * One WhatsApp message. `nativeKey` is `whatsappNativeKey(chatJid,
 * messageId)`: a message ID is unique within its chat. A message marked
 * `deleted` keeps its parties and times but carries no text, quote,
 * reactions or attachments (D89).
 */
export type WhatsappPayload = BasePayload & {
  source: 'whatsapp';
  chatKey: string;
  messageId: string;
  chat: { kind: 'direct' | 'group'; name: string; members: WhatsappParty[] };
  participants: WhatsappParticipant[];
  direction: 'incoming' | 'outgoing';
  quotedMessageId: string | null;
  forwarded: boolean;
  editedAt: number | null;
  deleted: { at: number; reason: WhatsappDeletionReason } | null;
  attachments: WhatsappAttachment[];
  reactions: WhatsappReaction[];
  /**
   * WhatsApp's own album link (messaging-polish D2): the bare message id of the album message, on each photo or video
   * of the album. Absent when WhatsApp gives none. Display data only.
   */
  album?: WhatsappLink;
  /** WhatsApp's HD link: the bare message id of the first copy, on the HD copy of a photo or video. Display data only. */
  hdOf?: WhatsappLink;
};
/** A link to another message of the same chat, by its bare WhatsApp message id. */
export interface WhatsappLink {
  key: string;
}
/** A bare WhatsApp message id: the id part of a message key. */
const WHATSAPP_MESSAGE_ID = /^[A-Za-z0-9]{4,128}$/;
export function whatsappNativeKey(chatJid: string, messageId: string): string {
  return JSON.stringify([chatJid, messageId]);
}
/** The chat and the message id of a `whatsappNativeKey`, or null for a key of another form. */
export function parseWhatsappNativeKey(key: string): { chatJid: string; messageId: string } | null {
  let value: unknown;
  try {
    value = JSON.parse(key);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [chatJid, messageId] = value as unknown[];
  return typeof chatJid === 'string' && typeof messageId === 'string' ? { chatJid, messageId } : null;
}
/** The `whatsapp` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateWhatsappPayload(value: PayloadFields): asserts value is PayloadFields & WhatsappPayload {
  const party = (p: unknown): void => {
    object(p);
    key(p.jid);
    requireSource(p.kind === 'phone' || p.kind === 'handle', 'invalid-identifier');
    key(p.value);
    nullableText(p.name);
  };
  const direction = value.direction;
  requireSource(direction === 'incoming' || direction === 'outgoing', 'invalid-direction');
  key(value.chatKey);
  key(value.messageId);
  requireSource(
    value.nativeKey === whatsappNativeKey(value.chatKey as string, value.messageId as string),
    'whatsapp-native-key',
  );
  date(value.timestamp);
  object(value.chat);
  requireSource(value.chat.kind === 'direct' || value.chat.kind === 'group', 'invalid-chat');
  text(value.chat.name);
  list(value.chat.members);
  value.chat.members.forEach(party);
  list(value.participants);
  const parties = new Set<string>();
  let senders = 0,
    selves = 0;
  for (const participant of value.participants) {
    object(participant);
    requireSource(participant.role === 'sender' || participant.role === 'to', 'invalid-role');
    requireSource(typeof participant.self === 'boolean', 'invalid-participant');
    party(participant.party);
    if (participant.role === 'sender') senders++;
    if (participant.self) {
      selves++;
      requireSource(participant.role === (direction === 'outgoing' ? 'sender' : 'to'), 'participant-direction');
    } else {
      const id = `${participant.role}:${(participant.party as unknown as WhatsappParty).value}`;
      requireSource(!parties.has(id), 'duplicate-participant');
      parties.add(id);
    }
  }
  requireSource(senders <= 1 && selves === 1, 'invalid-participants');
  nullableText(value.quotedMessageId);
  requireSource(typeof value.forwarded === 'boolean', 'invalid-forwarded');
  optionalDate(value.editedAt);
  if (value.deleted !== null) {
    object(value.deleted);
    date(value.deleted.at);
    requireSource(
      WHATSAPP_DELETION_REASONS.some((r) => r === (value.deleted as Record<string, unknown>).reason),
      'invalid-deletion',
    );
  }
  list(value.attachments);
  list(value.reactions);
  for (const field of ['album', 'hdOf'] as const) {
    const link = value[field];
    if (link === undefined) continue;
    object(link);
    requireSource(typeof link.key === 'string' && WHATSAPP_MESSAGE_ID.test(link.key), 'invalid-whatsapp-link');
  }
  if (value.deleted !== null)
    requireSource(
      value.body === '' &&
        value.attachments.length === 0 &&
        value.reactions.length === 0 &&
        value.quotedMessageId === null &&
        value.album === undefined &&
        value.hdOf === undefined,
      'whatsapp-deleted-carries-content',
    );
  const keys = new Set<string>();
  for (const a of value.attachments) {
    object(a);
    key(a.key);
    const attachmentKey = a.key as string;
    requireSource(!keys.has(attachmentKey), 'duplicate-attachment-key');
    keys.add(attachmentKey);
    key(a.mediaType);
    for (const field of ['mimeType', 'filename', 'caption']) nullableText(a[field]);
    requireSource(
      a.size === null || (typeof a.size === 'number' && Number.isSafeInteger(a.size) && a.size >= 0),
      'invalid-attachment-size',
    );
    requireSource(typeof a.downloadable === 'boolean', 'invalid-attachment');
    optionalDate(a.unavailableAt);
  }
  for (const r of value.reactions) {
    object(r);
    key(r.emoji);
    party(r.sender);
    requireSource(typeof r.self === 'boolean', 'invalid-reaction');
    date(r.createdAt);
  }
}
