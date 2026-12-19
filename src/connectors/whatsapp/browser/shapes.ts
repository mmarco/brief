import { z } from 'zod';

// Pairing indicators plus the legacy diagnostic selectors used by the check runner.
// Message and composer operations use only WA-JS.
export const WHATSAPP_WEB = Object.freeze({
  chatList: '#pane-side',
  chatRow: '#pane-side [role="row"]',
  chatRowCell: '[data-testid="cell-frame-container"], [data-testid="message-yourself-row"]',
  pairingCode: 'canvas[aria-label*="QR"], [data-ref]',
  messageRow: '#main [data-testid="conversation-panel-messages"] [data-id]',
  ownLidKey: 'WALid',
  reactFiberPrefix: '__reactFiber$',
});
/** A bare WhatsApp message id, the id part of `DATA_ID`. */
const messageIdShape = z.string().regex(/^[A-Za-z0-9]{4,128}$/);
/** A JID as WhatsApp Web shows it. */
const pageJid = z.string().regex(/^[0-9A-Za-z.:-]{1,64}@(c\.us|g\.us|lid|s\.whatsapp\.net|newsletter|broadcast)$/);

export const chatRowShape = z.object({
  id: pageJid,
  name: z.string().max(500),
  mark: z.string().max(2_000),
  /** The row shows an unread count. */
  unread: z.boolean(),
  unreadCount: z.number().int().nullable(),
  readBoundary: messageIdShape.nullable(),
  readBoundaryAt: z.number().int().nullable(),
  coveredIncomingIds: z.array(messageIdShape).max(200),
  /** The user's own "message yourself" chat. */
  self: z.boolean(),
  /**
   * The chat's mute expiration from the chat model that a React parent of the row holds (`mute.expiration`, or
   * `muteExpiration`): Unix seconds, -1 for always, 0 for not muted. Null when the page does not show it in this form:
   * the stored mute then stays as it is.
   */
  mute: z.number().int().nullable().optional(),
  /**
   * The star of each message that the chat model holds as loaded (`msgs`), read with no chat opened: the message id
   * from the message's own key, and its `star`. Null when the model holds no such list.
   */
  stars: z
    .array(z.object({ id: messageIdShape, star: z.boolean() }))
    .max(200)
    .nullable()
    .optional(),
});
export type WhatsappChatRow = z.infer<typeof chatRowShape>;
export const chatListShape = z.array(chatRowShape).max(5_000);

/** The most linked ids that 1 read of the page's contact table takes. */
export const LID_PHONES_MAX = 50_000;
/**
 * The phone number of each linked id in the page's own contact table: `[<digits>@lid, <phone digits>]` (probe of
 * 2026-12-08, `docs/validation/browser-session-slack-whatsapp.md`).
 */
export const lidPhonesShape = z
  .array(z.tuple([z.string().regex(/^\d{1,24}@lid$/), z.string().regex(/^\d{6,16}$/)]))
  .max(LID_PHONES_MAX);

const reactionShape = z.object({ emoji: z.string().min(1).max(32), from: z.string().min(1).max(80) });

export const messageRowShape = z.object({
  /** The message key, `<fromMe>_<chat>_<message id>[_<participant>]`. */
  dataId: z.string().min(5).max(300),
  /** The message time in Unix seconds, from the key's message. Null when the page does not show it. */
  ts: z.number().int().positive().nullable(),
  pre: z.string().max(600).nullable(),
  text: z.string().max(200_000).nullable(),
  evidence: z.enum(['field', 'rendered', 'empty-caption', 'absent', 'incomplete']),
  deleted: z.boolean(),
  edited: z.boolean(),
  editTime: z.number().int().positive().nullable(),
  forwarded: z.boolean(),
  historyNotice: z.boolean().optional(),
  skipped: z.boolean(),
  /** An own message that WhatsApp has not acknowledged yet (the clock icon). */
  pending: z.boolean(),
  quoted: z.string().max(200).nullable(),
  /** The message's star (`msg.star`). Null when the page does not show it as a boolean: the stored star then stays. */
  star: z.boolean().nullable().optional(),
  reactions: z.array(reactionShape).max(200),
  media: z
    .object({
      type: z.enum(['image', 'document', 'audio', 'video']),
      mime: z.string().max(200).nullable(),
      filename: z.string().max(500).nullable(),
      size: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
  /** The album message's bare id, for a photo or video of a WhatsApp album (messaging-polish D2). */
  album: messageIdShape.nullable().optional(),
  /** The first copy's bare id, for the HD copy of a photo or video. */
  hdOf: messageIdShape.nullable().optional(),
});
export type WhatsappMessageRaw = z.infer<typeof messageRowShape>;
export const messageListShape = z.object({
  title: z.string().max(500).nullable(),
  rows: z.array(messageRowShape).max(20_000),
  start: z.boolean(),
});
/**
 * The frame of the same list, for a read that checks each row on its own (`parseItems`, make-source-imports-resilient
 * D2): a row of another form is 1 set-aside message, and a frame of another form is a changed page.
 */
export const messageListFrame = z.object({
  partial: z.boolean().optional(),
  title: z.string().max(500).nullable(),
  rows: z.array(z.unknown()).max(20_000),
  start: z.boolean(),
});
/** The key of a raw message row for a set-aside entry, or null. */
export function rawMessageKey(raw: unknown): string | null {
  const dataId = raw !== null && typeof raw === 'object' ? (raw as { dataId?: unknown }).dataId : undefined;
  return typeof dataId === 'string' ? dataId : null;
}

/** The kind of a chat by its JID: only direct and group chats are imported. */
export function chatKindOf(jid: string): 'dm' | 'group' | 'skip' {
  if (jid.endsWith('@g.us')) return 'group';
  if (jid === 'status@broadcast' || jid.endsWith('@broadcast') || jid.endsWith('@newsletter')) return 'skip';
  if (jid.endsWith('@c.us') || jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) return 'dm';
  return 'skip';
}

/** The page's user JID in the form Brief's records use (`@c.us` is `@s.whatsapp.net`). */
export function recordJid(jid: string): string {
  return jid.endsWith('@c.us') ? `${jid.slice(0, -'@c.us'.length)}@s.whatsapp.net` : jid;
}

const DATA_ID =
  /^(true|false)_([^_\s]+@(?:c\.us|g\.us|lid|s\.whatsapp\.net))_([A-Za-z0-9]{4,128})(?:_([^_\s]+@(?:c\.us|lid|s\.whatsapp\.net)))?$/;

/** The parts of a message row's `data-id`, or null when it has another form. */
export function parseDataId(
  dataId: string,
): { fromMe: boolean; chat: string; id: string; participant: string | null } | null {
  // A self-chat key carries a direction suffix. It is part of the provider
  // key for lookups, but never part of Brief's existing native message ID.
  const m = DATA_ID.exec(dataId.replace(dataId.startsWith('true_') ? /_out$/ : /_in$/, ''));
  if (!m) return null;
  return { fromMe: m[1] === 'true', chat: m[2]!, id: m[3]!, participant: m[4] ?? null };
}

const PRE = /^\[(\d{1,2}):(\d{2})(?:\s?([AaPp][Mm]))?, (\d{1,2})\/(\d{1,2})\/(\d{4})\] (.{0,200}?): $/s;

/**
 * The time (Unix seconds, local time as the page shows it) and the sender name of `data-pre-plain-text`, or null when
 * it has another form. Fixture design: the US date order of the spike's account; tasks 15.x confirm the form.
 */
export function parsePrePlainText(pre: string): { ts: number; name: string } | null {
  const m = PRE.exec(pre);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half === 'pm' && hour < 12) hour += 12;
  if (half === 'am' && hour === 12) hour = 0;
  const month = Number(m[4]);
  const day = Number(m[5]);
  const year = Number(m[6]);
  if (hour > 23 || minute > 59 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const at = new Date(year, month - 1, day, hour, minute).getTime();
  if (!Number.isFinite(at)) return null;
  return { ts: Math.floor(at / 1000), name: m[7]!.trim() };
}

const PRE_NAME = /^\[[^\]]{1,60}\] (.{0,200}?): $/s;

/** The sender name of `data-pre-plain-text` in any date order, or null when it has another form. */
export function preName(pre: string): string | null {
  return PRE_NAME.exec(pre)?.[1]?.trim() ?? null;
}

/** The `data-pre-plain-text` of a time and a name, as WhatsApp Web writes it (the fixture pages use it). */
export function prePlainText(atMs: number, name: string): string {
  const d = new Date(atMs);
  return `[${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}, ${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}] ${name}: `;
}
