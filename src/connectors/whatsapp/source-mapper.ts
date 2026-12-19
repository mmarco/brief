/**
 * WhatsApp message rows → the `whatsapp` source payload (add-whatsapp-source).
 *
 * Pure: every lookup (chat, group members, names, reactions) is handed in by
 * the connector, which reads them from the source once per page.
 *
 *   row ──importable?──▶ message | reaction (folded onto its target) | skip
 *   message ──▶ parties (JID → E.164 phone via shared/node/phone.ts; a linked
 *               id → the phone the source knows for it, else an unresolved
 *               `lid:` handle) ──▶ participants, reactions,
 *               attachment, body, deleted state
 *
 * Body rules: a media message's body is its CAPTION, a plain message's body is
 * its `text`. A row with neither text nor media is a payload the source could
 * not decode: kept, with a `failed` body.
 */
import { toE164 } from '../../shared/node/phone.js';
import {
  whatsappNativeKey,
  type SourcePayloads,
  type WhatsappAttachment,
  type WhatsappDeletionReason,
  type WhatsappParticipant,
  type WhatsappParty,
  type WhatsappReaction,
} from '../../source/contract.js';
import type { WhatsappMessageRow, WhatsappReactionRow } from './rows.js';

type Payload = SourcePayloads['whatsapp'];

/** Media types imported as an attachment; locations are not imported at all. */
export const WHATSAPP_MEDIA_TYPES = ['image', 'video', 'gif', 'audio', 'document', 'sticker'] as const;
const EXCLUDED_MEDIA = new Set(['location', 'live_location']);

export type RowKind = 'message' | 'reaction' | 'skip';

/** What Brief does with a stored row: import it, fold it onto its target, or leave it. */
export function rowKind(
  row: Pick<WhatsappMessageRow, 'chat_kind' | 'is_poll' | 'media_type' | 'reaction_to_id'>,
): RowKind {
  if (row.chat_kind !== 'dm' && row.chat_kind !== 'group') return 'skip';
  if (row.is_poll) return 'skip';
  if (row.media_type && EXCLUDED_MEDIA.has(row.media_type)) return 'skip';
  if (row.reaction_to_id) return 'reaction';
  return 'message';
}

/** `user@server`, device suffix removed (`user:12@server` → `user@server`). */
export function bareJid(jid: string): string {
  const at = jid.indexOf('@');
  if (at < 0) return jid;
  const user = jid.slice(0, at).split(':')[0] ?? '';
  return `${user}${jid.slice(at)}`;
}

/** A person JID as a party identifier; null for group, broadcast or malformed JIDs. */
export function partyIdentifier(jid: string, region: string): { kind: 'phone' | 'handle'; value: string } | null {
  const bare = bareJid(jid.trim());
  const [user, server] = bare.split('@') as [string, string | undefined];
  if (!user || !server) return null;
  if (server === 's.whatsapp.net') {
    const phone = /^\d{5,20}$/.test(user) ? toE164(`+${user}`, region) : null;
    return phone ? { kind: 'phone', value: phone } : { kind: 'handle', value: `wa:${user}` };
  }
  if (server === 'lid') return { kind: 'handle', value: `lid:${user}` };
  return null;
}

export interface WhatsappMapContext {
  region: string;
  /** The linked account, `<digits>@s.whatsapp.net`. */
  ownJid: string;
  ownLid?: string | null;
  chatName: string | null;
  /** Group chat members as stored now (group chats only). */
  members: readonly string[];
  /** The name WhatsApp shows the user for a JID, or null. */
  name(jid: string): string | null;
  /** The phone JID (`<digits>@s.whatsapp.net`) that the source knows for a linked id, or null. */
  phone?(jid: string): string | null;
  /** Every reaction row that targets this message. */
  reactions: readonly WhatsappReactionRow[];
}

const DELETION_REASONS: Record<string, WhatsappDeletionReason> = {
  'whatsapp-revoke': 'sender-deleted',
  'whatsapp-delete-for-me': 'deleted-for-me',
};
export function deletionReason(raw: string | null): WhatsappDeletionReason {
  return (raw && DELETION_REASONS[raw]) || 'deleted';
}

const seconds = (s: number): number => s * 1000;

export function mapWhatsappMessage(row: WhatsappMessageRow, ctx: WhatsappMapContext): Payload | null {
  if (rowKind(row) !== 'message') return null;
  const group = row.chat_kind === 'group';
  const own = new Set([bareJid(ctx.ownJid), ...(ctx.ownLid ? [bareJid(ctx.ownLid)] : [])]);
  const party = (jid: string): WhatsappParty | null => {
    let id = partyIdentifier(jid, ctx.region);
    if (!id) return null;
    const bare = bareJid(jid);
    // A linked id whose number the source knows is that phone, so the person matches a Contact and the same person in
    // other sources. The party keeps the linked id as its JID: the page names the chat and the member by it.
    if (bare.endsWith('@lid')) {
      const known = ctx.phone?.(bare);
      const phone = known ? partyIdentifier(known, ctx.region) : null;
      if (phone?.kind === 'phone') id = phone;
    }
    return { jid: bare, kind: id.kind, value: id.value, name: own.has(bare) ? null : ctx.name(bare) };
  };
  const selfParty = party(ctx.ownJid);
  if (!selfParty) return null;
  const members: WhatsappParty[] = [];
  const memberJids = group ? ctx.members : [row.chat_jid];
  const seen = new Set<string>();
  for (const jid of memberJids) {
    const p = party(jid);
    if (!p || own.has(p.jid) || seen.has(p.value)) continue;
    seen.add(p.value);
    members.push(p);
  }
  const outgoing = row.from_me === 1;
  let participants: WhatsappParticipant[];
  if (outgoing) {
    participants = [
      { role: 'sender', self: true, party: selfParty },
      ...members.map((p): WhatsappParticipant => ({ role: 'to', self: false, party: p })),
    ];
  } else {
    const senderJid = row.sender_jid && row.sender_jid.trim() ? row.sender_jid : group ? null : row.chat_jid;
    const sender = senderJid ? party(senderJid) : null;
    const fromSelf = sender !== null && own.has(sender.jid);
    const others = members.filter((p) => !sender || p.value !== sender.value);
    participants = [
      ...(sender && !fromSelf ? [{ role: 'sender' as const, self: false, party: sender }] : []),
      { role: 'to', self: true, party: selfParty },
      ...others.map((p): WhatsappParticipant => ({ role: 'to', self: false, party: p })),
    ];
  }
  const chatName = (ctx.chatName ?? '').trim() || (group ? '' : (members[0]?.name ?? members[0]?.value ?? ''));
  const base = {
    source: 'whatsapp' as const,
    nativeKey: whatsappNativeKey(row.chat_jid, row.msg_id),
    chatKey: row.chat_jid,
    messageId: row.msg_id,
    chat: { kind: group ? ('group' as const) : ('direct' as const), name: chatName, members },
    participants,
    direction: outgoing ? ('outgoing' as const) : ('incoming' as const),
    forwarded: row.is_forwarded === 1,
    editedAt: row.edited === 1 && row.edited_ts > 0 ? seconds(row.edited_ts) : null,
    context: 'personal' as const,
    title: null,
    timestamp: seconds(row.ts),
    bodyFormat: 'text' as const,
  };
  if (row.deleted_at !== null) {
    // D89: the record stays, marked, without any of its content.
    return {
      ...base,
      body: '',
      bodyStatus: 'source-empty',
      quotedMessageId: null,
      attachments: [],
      reactions: [],
      deleted: { at: seconds(row.deleted_at), reason: deletionReason(row.deletion_reason) },
    };
  }
  const media =
    row.media_type && (WHATSAPP_MEDIA_TYPES as readonly string[]).includes(row.media_type) ? row.media_type : null;
  const body = media ? (row.media_caption ?? '') : (row.text ?? '');
  const attachments: WhatsappAttachment[] = media
    ? [
        {
          key: 'media',
          mediaType: media,
          mimeType: row.mime_type || null,
          filename: row.filename || null,
          size:
            row.file_length !== null && Number.isSafeInteger(row.file_length) && row.file_length > 0
              ? row.file_length
              : null,
          caption: row.media_caption || null,
          downloadable: row.downloadable === 1,
          unavailableAt: row.media_unavailable_at === null ? null : seconds(row.media_unavailable_at),
        },
      ]
    : [];
  return {
    ...base,
    body,
    bodyStatus: body.trim() ? 'ok' : media || (row.evidence === 'field' && row.text === '') ? 'source-empty' : 'failed',
    quotedMessageId: row.quoted_msg_id || null,
    attachments,
    reactions: foldReactions(ctx.reactions, row.msg_id, party, own),
    deleted: null,
    // messaging-polish D2: absent, not null, without a link, so an earlier import keeps its fingerprint.
    ...(row.album_key ? { album: { key: row.album_key } } : {}),
    ...(row.hd_of_key ? { hdOf: { key: row.hd_of_key } } : {}),
  };
}

/** Convert the helper's ack-bound protojson into the same source shape as acquired messages. */
export function mapWhatsappSendEnvelope(input: unknown, ctx: WhatsappMapContext): Payload | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const e = input as Record<string, unknown>;
  if (
    typeof e.nativeId !== 'string' ||
    !e.nativeId ||
    typeof e.chatJid !== 'string' ||
    !e.chatJid ||
    typeof e.senderJid !== 'string' ||
    !e.senderJid ||
    typeof e.serverTimestamp !== 'string' ||
    !Number.isFinite(Date.parse(e.serverTimestamp)) ||
    !e.wireMessage ||
    typeof e.wireMessage !== 'object' ||
    Array.isArray(e.wireMessage)
  )
    return null;
  const wire = e.wireMessage as Record<string, unknown>;
  const media = e.kind === 'image' || e.kind === 'video' || e.kind === 'audio' || e.kind === 'document' ? e.kind : null;
  if (e.kind !== 'text' && !media) return null;
  const message = media ? wire[`${media}Message`] : null;
  if (media && (!message || typeof message !== 'object' || Array.isArray(message))) return null;
  const body = media ? (message as Record<string, unknown>) : wire;
  const extended =
    wire.extendedTextMessage && typeof wire.extendedTextMessage === 'object'
      ? (wire.extendedTextMessage as Record<string, unknown>)
      : null;
  const text =
    typeof wire.conversation === 'string'
      ? wire.conversation
      : typeof extended?.text === 'string'
        ? extended.text
        : null;
  if (!media && text === null) return null;
  const context = media ? body.contextInfo : extended?.contextInfo;
  const quote =
    context && typeof context === 'object' && !Array.isArray(context)
      ? (context as Record<string, unknown>).stanzaId
      : null;
  const sizeValue = body.fileLength;
  const size = typeof sizeValue === 'string' || typeof sizeValue === 'number' ? Number(sizeValue) : null;
  if (size !== null && (!Number.isSafeInteger(size) || size < 0)) return null;
  const filename = typeof body.fileName === 'string' ? body.fileName : null;
  const caption = typeof body.caption === 'string' ? body.caption : null;
  const row: WhatsappMessageRow = {
    rowid: 0,
    chat_jid: e.chatJid,
    chat_kind: e.chatJid.endsWith('@g.us') ? 'group' : 'dm',
    chat_name: ctx.chatName,
    msg_id: e.nativeId,
    sender_jid: e.senderJid,
    sender_name: null,
    ts: Math.floor(Date.parse(e.serverTimestamp) / 1_000),
    from_me: 1,
    text: media ? null : text,
    quoted_msg_id: typeof quote === 'string' ? quote : null,
    is_forwarded: 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: media,
    media_caption: caption,
    filename,
    mime_type: typeof body.mimetype === 'string' ? body.mimetype : null,
    downloadable: media && typeof body.directPath === 'string' && typeof body.mediaKey === 'string' ? 1 : 0,
    file_length: size,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: 0,
    edited_ts: 0,
    is_poll: 0,
  };
  return mapWhatsappMessage(row, ctx);
}

/**
 * A sender's latest reaction to a message wins; an empty emoji is a removal.
 * Rows arrive in (ts, rowid) order.
 */
export function foldReactions(
  rows: readonly WhatsappReactionRow[],
  targetId: string,
  party: (jid: string) => WhatsappParty | null,
  own: ReadonlySet<string>,
): WhatsappReaction[] {
  const latest = new Map<string, WhatsappReactionRow>();
  for (const r of rows) {
    if (r.reaction_to_id !== targetId) continue;
    const who = r.from_me === 1 ? '@self' : bareJid(r.sender_jid ?? '');
    if (!who) continue;
    latest.set(who, r);
  }
  const out: WhatsappReaction[] = [];
  for (const [who, r] of latest) {
    if (!r.emoji) continue;
    const self = who === '@self' || own.has(who);
    const sender = self ? party([...own][0] ?? '') : party(who);
    if (!sender) continue;
    out.push({ emoji: r.emoji, sender, self, createdAt: seconds(r.ts) });
  }
  return out.sort((a, b) => a.createdAt - b.createdAt || a.sender.value.localeCompare(b.sender.value));
}

/** The deleted version of a message (D89): same identity, parties and times; no content. */
export function deletedWhatsappPayload(p: Payload, deleted: { at: number; reason: WhatsappDeletionReason }): Payload {
  const { preview: _preview, album: _album, hdOf: _hdOf, ...rest } = p;
  return {
    ...rest,
    body: '',
    bodyStatus: 'source-empty',
    quotedMessageId: null,
    attachments: [],
    reactions: [],
    deleted,
  };
}
