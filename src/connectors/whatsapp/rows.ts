/**
 * The WhatsApp row shapes that the mapper, the page source and the composer port share (add-browser-session-sources).
 * The page source reads WhatsApp Web into these rows; the mapper turns them into source payloads. Timestamps are Unix
 * SECONDS, as the page's message key holds them; the mapper converts.
 */

export interface WhatsappMessageRow {
  rowid: number;
  chat_jid: string;
  chat_kind: string | null;
  chat_name: string | null;
  msg_id: string;
  sender_jid: string | null;
  sender_name: string | null;
  ts: number;
  from_me: number;
  text: string | null;
  /** Page-only observation, never part of the stored message. */
  evidence?: 'field' | 'rendered' | 'empty-caption' | 'absent' | 'incomplete';
  quoted_msg_id: string | null;
  is_forwarded: number;
  reaction_to_id: string | null;
  reaction_emoji: string | null;
  media_type: string | null;
  media_caption: string | null;
  filename: string | null;
  mime_type: string | null;
  /** 1 when WhatsApp holds what it needs to download the media. */
  downloadable: number;
  file_length: number | null;
  media_unavailable_at: number | null;
  revoked: number;
  deleted_for_me: number;
  deleted_at: number | null;
  deletion_reason: string | null;
  payload_purged_at: number | null;
  edited: number;
  edited_ts: number;
  /** 1 when the row is a poll or a poll vote (not imported). */
  is_poll: number;
  /** WhatsApp's album link: the album message's bare id, on each photo or video of the album (messaging-polish D2). */
  album_key?: string | null;
  /** WhatsApp's HD link: the first copy's bare id, on the HD copy of a photo or video. */
  hd_of_key?: string | null;
}

export interface WhatsappTombstone {
  chat_jid: string;
  msg_id: string;
  deleted_at: number;
  deletion_reason: string | null;
}

export interface WhatsappReactionRow {
  msg_id: string;
  reaction_to_id: string;
  sender_jid: string | null;
  from_me: number;
  emoji: string;
  ts: number;
  rowid: number;
}

export interface WhatsappContactName {
  jid: string;
  full_name: string | null;
  first_name: string | null;
  business_name: string | null;
  push_name: string | null;
}

/** A group chat's subject; null when blank or missing. */
export interface WhatsappGroupNameRow {
  jid: string;
  name: string | null;
}

/** One message the user starred in WhatsApp. */
export interface WhatsappStarredRow {
  chat_jid: string;
  msg_id: string;
  /** Unix SECONDS. */
  starred_at: number;
}

/** The message reads of a source: what the mapper, its reconciliation and a reaction's read-back use. */
export interface WhatsappMessageReader {
  message(chatJid: string, msgId: string): WhatsappMessageRow | undefined;
  tombstones(): WhatsappTombstone[];
  edited(): Array<{ chat_jid: string; msg_id: string; edited_ts: number }>;
  reactions(chatJid: string): WhatsappReactionRow[];
  groupMembers(groupJid: string): string[];
  contactName(jid: string): WhatsappContactName | undefined;
  /**
   * The phone JID (`<digits>@s.whatsapp.net`) that the source knows for a linked id (`<digits>@lid`), else null.
   * WhatsApp Web names most people by a linked id; without this their party is a `lid:` handle.
   */
  phoneOf?(jid: string): string | null;
}

export type HistoryStop = 'start-of-history' | 'no-older-messages' | 'no-messages-returned';
export interface HistoryResult {
  stop?: HistoryStop;
  requestsSent: number;
  messagesAdded: number;
}
