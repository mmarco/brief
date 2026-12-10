/**
 * The forms of the rendered WhatsApp Web page that the browser client reads (add-browser-session-sources D5, D7).
 * WhatsApp Web keeps its local store encrypted, so Brief reads the rendered page. A chat list or message row without
 * these forms throws `BrowserNeedsUpdateError` through `parseShape`: nothing from it is stored, and a short or
 * malformed read never counts as evidence of deletion.
 *
 * The spike proved the chat list, the rendered messages, media bytes, a send and a reaction through the page. The
 * selectors marked "real" were confirmed on the real page on 2026-12-06 (read check, hidden, 1 account). The others
 * are still the fixture design of this change.
 *
 * The real page shows no chat JID and no message key in its markup: a chat list row has no `data-id`, and a message
 * row's `data-id` is the bare message id. WhatsApp Web's own React properties of these elements hold them: `chatId`
 * of a chat list row, and `msg` (its key, time and type) of a message row. The client reads only these properties of
 * the rendered elements, in the page; a page without them throws `BrowserNeedsUpdateError`.
 */
import { z } from 'zod';

/** Where the client finds each part of the page. One table, so a changed page changes one place. */
export const WHATSAPP_WEB = Object.freeze({
  /** The chat list. Its presence means a paired session (real). */
  chatList: '#pane-side',
  /**
   * A loaded chat list with no row: its grid declares 0 rows. A list that shows no row without this marker is a page
   * of another form, never an empty account (review 14.1, finding 9). Fixture design: an account with no chat was not
   * seen on the real page.
   */
  chatListEmpty: '#pane-side [role="grid"][aria-rowcount="0"]',
  /** One row of the chat list, a virtual list: only the rows near the scroll position exist (real). */
  chatRow: '#pane-side [role="row"]',
  /** The part of a row that opens the chat on a click. Its React properties hold `chatId` (real). */
  chatRowCell: '[data-testid="cell-frame-container"], [data-testid="message-yourself-row"]',
  chatRowName: '[data-testid="cell-frame-title"] span[title]',
  /** The chat's last activity time label and preview: together they say whether the chat changed (real). */
  chatRowTime: '[data-testid="cell-frame-primary-detail"]',
  chatRowPreview: '[data-testid="last-msg-status"]',
  /** The unread count badge of a row, and the row of the user's own "message yourself" chat (real). */
  chatRowUnread: '[data-testid="icon-unread-count"]',
  chatRowSelf: '[data-testid="message-yourself-row"], [data-testid="you-label"]',
  /** The pairing code of a session that is not paired. */
  pairingCode: 'canvas[aria-label*="QR"], [data-ref]',
  /** The open conversation, its header name and its message list. */
  main: '#main',
  /** The open chat's name, as text (real). */
  mainTitle: '#main [data-testid="conversation-info-header-chat-title"]',
  messageList: '#main [data-testid="conversation-panel-messages"]',
  /**
   * One message row (real). `data-id` is the bare message id; the row's React property `msg` holds the key
   * (`fromMe`, `remote`, `id`, `participant`), the time `t` in seconds and the `type`.
   */
  messageRow: '#main [data-testid="conversation-panel-messages"] [data-id]',
  /**
   * The text part of a message, with `data-pre-plain-text` = `[H:MM, <date>] Name: ` (real). Only messages with text
   * have it; the date order follows the browser's language, so the time comes from the key, not from this text.
   */
  copyable: '.copyable-text[data-pre-plain-text]',
  text: 'span.selectable-text',
  /** WhatsApp's "This message was deleted" marker: the only deletion evidence Brief accepts. */
  deletedMarker: '[data-icon="recalled"]',
  edited: '[data-testid="msg-edited"]',
  /** The clock of an own message that WhatsApp has not acknowledged yet. */
  pending: '[data-icon="msg-time"]',
  /**
   * The composer (real, 2026-12-06): a Lexical text box in the footer. Its controls have no `data-testid` and no
   * `data-icon`; each is a button whose SVG `<title>` names its icon. Brief finds a control by that icon name, not by
   * its `aria-label`, which follows the browser's language.
   */
  composeBox: '#main footer [data-testid="conversation-compose-box-input"]',
  /** The quoted-reply bar in the footer (real). Its React property `msg` is the quoted message. */
  composeQuote: '#main footer [data-testid="quoted-message"]',
  mentionItem: '#main [data-testid="mention-list"] [data-jid]',
  /** The footer's buttons (real): Attach is `ic-add`, Send is `ic-send-filled` and shows only when the box has text. */
  footerButton: '#main footer button',
  attachIcon: 'ic-add',
  sendIcon: 'ic-send-filled',
  /** The attach menu (real): its Document item (`ic-description-filled`) opens the browser's file chooser. */
  menuItem: '[role="menu"] button[role="menuitem"]',
  documentIcon: 'ic-description-filled',
  /** The file preview after a file choice (real): the caption box, 1 thumb for each file and its Send control. */
  mediaCaption: '[data-testid="media-caption-input-container"]',
  mediaThumb: '[data-testid="media-editor-attachment-thumb"]',
  mediaSend: '[role="button"]',
  /** The SVG title that names a control's icon (real). */
  iconTitle: 'svg title',
  /**
   * A message's menu (real): a row shows its menu control only while the pointer is over it. The menu holds the
   * quick reactions (buttons with `aria-pressed` and the emoji as an image's `alt`) and the items, Reply is `ic-reply`.
   */
  messageMenu: '[data-testid="icon-down-context"]',
  replyIcon: 'ic-reply',
  quickReaction: '[role="menu"] button[aria-pressed]',
  /** The own "message yourself" chat's id in local storage: `<lid digits>[:<device>]@lid` (real). */
  ownLidKey: 'WALid',
  forwarded: '[data-icon="forwarded"]',
  quoted: '[data-testid="quoted-message"][data-quoted-id]',
  /**
   * The quoted block of a reply (real): it is inside the reply's text part and has its own text, so the reply's own
   * text is the text outside it. The quoted id comes from the key's `quotedStanzaID`.
   */
  quotedBlock: '[data-testid="quoted-message"]',
  /**
   * The reaction bubble of a message row (real). Its React property `reactionArrayEmojis` lists each emoji with its
   * senders (`senderUserJid`, `reactionText`) and the user's own reaction (`reactionByMe`).
   */
  reaction: '[data-testid="reaction-bubble"]',
  /** Media markers of a message row (real: image and document; the type also comes from `msg.type`). */
  image: '[data-testid="image-thumb"]',
  document: '[data-testid="document-thumb"]',
  audio: '[data-icon="audio-play"]',
  video: '[data-icon="media-play"]',
  /** The real page (2026-12-06): a video's player, whose `video` element has a blob address once it loaded. */
  videoContent: '[data-testid="video-content"]',
  /** The real page (2026-12-06): media that is not on this device shows this download state and no blob. */
  mediaNotLoaded: '[data-testid="media-state-download"]',
  /** Rows that are never imported: call events, polls, locations and system notices. */
  skipped: '[data-testid="call-log"], [data-testid="poll"], [data-testid="location"], [data-testid="system-message"]',
  /** WhatsApp's control that asks the phone to send expired media again. */
  mediaRerequest: '#main [data-testid="media-rerequest"]',
  /** The start of a chat's history, shown when no older message exists. */
  historyStart: '#main [data-testid="chat-history-start"]',
  /** The linked number in local storage: `<digits>:<device>@c.us` (real: `last-wid-md`). */
  linkedNumberKeys: ['last-wid-md', 'last-wid'],
  /** The prefix of the React property that links a rendered element to its React element (real). */
  reactFiberPrefix: '__reactFiber$',
});

/** A JID as WhatsApp Web shows it. */
const pageJid = z.string().regex(/^[0-9A-Za-z.:-]{1,64}@(c\.us|g\.us|lid|s\.whatsapp\.net|newsletter|broadcast)$/);

export const chatRowShape = z.object({
  id: pageJid,
  name: z.string().max(500),
  mark: z.string().max(2_000),
  /** The row shows an unread count. */
  unread: z.boolean(),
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
    .array(z.object({ id: z.string().regex(/^[A-Za-z0-9]{4,128}$/), star: z.boolean() }))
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
  deleted: z.boolean(),
  edited: z.boolean(),
  forwarded: z.boolean(),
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
  const m = DATA_ID.exec(dataId);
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
