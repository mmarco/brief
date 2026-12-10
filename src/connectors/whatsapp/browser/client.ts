/**
 * The WhatsApp source client in the account's WhatsApp Web page (add-browser-session-sources D5, D7, D14, tasks 9.3
 * and 9.4). WhatsApp Web keeps its local store encrypted, so the client reads the rendered page: the chat list, and the
 * messages of each chat that it opens. No store is written: the view holds what this worker's reads brought.
 *
 * - Read state and presence (owner decision of 2026-12-05, D5a): loading WhatsApp Web can mark messages read and show
 *   the user as online. The client keeps that effect small. It opens a chat only when the chat list shows activity
 *   since the last check (the chat's time label or preview changed), or when a bounded reconciliation revisits it, or
 *   for older history and media that the user asked for. It never sends a read mark, a typing state or a presence on
 *   purpose. What the collector must open is recorded in `docs/validation/browser-session-sources.md` by task 15.x.
 * - Only `WHATSAPP_READ_OPERATIONS` run in an acquisition context. A write operation is refused before any action in
 *   the page (`whatsapp-operation-refused`).
 * - A page that shows WhatsApp's pairing code, or that is paired to another number, throws `BrowserSignInNeededError`.
 *   A chat list without the expected form throws `BrowserNeedsUpdateError`, and nothing of the run is stored. A page
 *   that does not load is `whatsapp-unreachable`.
 * - One message row of another form, or one chat that does not open on its 2 tries, is set aside, and the check goes on
 *   (make-source-imports-resilient D7). The run's `ItemFaultTally` counts them: more than 3 of a kind, and more than a
 *   quarter of the kind's reads, is a changed page (`BrowserNeedsUpdateError`), and nothing of that read is kept.
 * - Only WhatsApp's own "This message was deleted" marker on the same message is deletion evidence. A chat or message
 *   that the page does not show deletes nothing.
 * - Every page operation waits for the pacer, and one runs at a time.
 */
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import { whatsappMutePreference } from '../../../shared/node/whatsappChatPreferences';
import { parseWhatsappNativeKey, whatsappNativeKey, type JsonValue } from '../../../source/contract';
import { canonical } from '../../../source/fingerprint';
import { SourceItemError, type SetAsideItem } from '../../../source/itemErrors';
import { ItemFaultTally, readEach } from '../../shared/itemGuard';
import { bareJid } from '../source-mapper';
import type {
  WhatsappChatSpan,
  WhatsappPageChat,
  WhatsappReadOptions,
  WhatsappSourceClient,
  WhatsappSourceView,
  WhatsappSyncResult,
} from '../source-client';
import { WHATSAPP_MESSAGE_UNREADABLE, WhatsappError } from '../errors';
import type { HistoryResult, WhatsappMessageRow, WhatsappReactionRow, WhatsappTombstone } from '../rows';
import {
  chatKindOf,
  chatListShape,
  LID_PHONES_MAX,
  lidPhonesShape,
  messageListFrame,
  messageListShape,
  messageRowShape,
  parseDataId,
  preName,
  rawMessageKey,
  recordJid,
  WHATSAPP_WEB,
  type WhatsappMessageRaw,
} from './shapes';

/** The page operations of an acquisition context (whatsapp-linked-device). Tests pin this list. */
export const WHATSAPP_READ_OPERATIONS = [
  'pairing-state',
  'chat-list',
  'open-chat',
  'older-messages',
  'media-download',
  'media-rerequest',
] as const;
export type WhatsappReadOperation = (typeof WHATSAPP_READ_OPERATIONS)[number];

/**
 * The page operations of the composer path (whatsapp-sending, message-reactions). Tests pin this list. Group creation
 * is not one: Brief does not create WhatsApp groups on this path (owner decision 2026-12-06).
 */
export const WHATSAPP_WRITE_OPERATIONS = [
  'verify-recipient',
  'send-text',
  'send-file',
  'react',
  'operation-status',
] as const;
export type WhatsappWriteOperation = (typeof WHATSAPP_WRITE_OPERATIONS)[number];

/** Brief asked for a page operation outside the context's allowed set. Nothing ran in the page. */
export class WhatsappOperationRefusedError extends WhatsappError {
  constructor() {
    super('whatsapp-operation-refused');
    this.name = 'WhatsappOperationRefusedError';
  }
}

/** The gate of one context: it throws for an operation outside the context's list, before any page action. */
export function whatsappOperationGate(context: 'acquisition' | 'composer'): (operation: string) => void {
  const allowed: readonly string[] = context === 'acquisition' ? WHATSAPP_READ_OPERATIONS : WHATSAPP_WRITE_OPERATIONS;
  return (operation) => {
    if (!allowed.includes(operation)) throw new WhatsappOperationRefusedError();
  };
}

export interface WhatsappPageOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's own JID, `<digits>@s.whatsapp.net`. The page must be paired to this number. */
  ownJid: string;
  /** How long the app and an opened chat may take to show. Default 30 s. */
  loadTimeoutMs?: number;
  /** The most bytes one media download may have. Default: no limit. */
  maxMediaBytes?: number;
  /** The most chat list rows that one read collects while it scrolls the list. Default 1,000. */
  maxListRows?: number;
  now?: () => number;
}

/** Options of a check: the chat marks of the last committed check, and the chats a reconciliation revisits. */
export interface WhatsappSyncOptions extends WhatsappReadOptions {
  /** The most chats one check opens. Default 50. */
  maxChats?: number;
  /** Only chats that this accepts are opened. Default: every due chat. The real-account check opens only its own. */
  open?: (chat: WhatsappPageChat) => boolean;
  /** The run's fault tally (make-source-imports-resilient D2). Default: a new tally for this read. */
  tally?: ItemFaultTally;
}

/**
 * Opened chats in a row with no message inside the history window after which the walk opens no chat below them.
 * WhatsApp orders its chat list by last activity, with at most 3 pinned chats first, so 4 such chats in a row mean that
 * every chat below them is older than the window too.
 */
const OUTSIDE_WINDOW_RUN = 4;

/** How long a chat read in this worker counts as read for a check that runs again before its marks are committed. */
const HELD_READ_FRESH_MS = 30 * 60_000;

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
/** A pacer that does not wait: each page operation waits for the account's own pacer (`WhatsappPage.run`). */
const NO_WAIT: Pacer = { beforeRequest: async () => undefined, throttled: () => undefined, succeeded: () => undefined };
const isAbort = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

/** One opened chat as the reads brought it. */
export interface HeldChat {
  chat: WhatsappPageChat & { readAt: number };
  rows: Map<string, WhatsappMessageRow>;
  reactions: Map<string, WhatsappReactionRow[]>;
  deleted: Map<string, number>;
  names: Map<string, string>;
  /** The star of each read message whose star the page showed as a boolean. */
  stars?: Map<string, boolean>;
  start: boolean;
  /** The message rows of another form of the last read, by their set-aside key (make-source-imports-resilient 10.2). */
  setAside?: Map<string, SetAsideItem>;
  /** The ids of the messages whose rows a read gave in the expected form: a held, a deleted or a skipped row. */
  seen?: Set<string>;
  /** An outgoing row still waiting for WhatsApp's acknowledgement. Recheck its chat after the held-read interval. */
  pendingAck?: boolean;
  /** The chat did not open on its 2 tries at the last read: its set-aside entry (10.3). */
  failed?: SetAsideItem;
}

/** One read of the open chat: the rows of the expected form, and the rows of another form by their key. */
export interface OpenChatRead {
  rows: WhatsappMessageRaw[];
  start: boolean;
  /** The rows of another form. `digest`: a digest of the raw row, the same each time the page gives that row. */
  bad: Array<{ index: number; key: string | null; digest?: string }>;
}

/** A short digest of a raw row, the same for the same row at each read (review S5). */
function digestOf(raw: unknown): string {
  return createHash('sha256')
    .update(canonical((raw ?? null) as JsonValue))
    .digest('hex')
    .slice(0, 16);
}

/** The page part that the source client and the composer port share: the app, its identity and one operation at a time. */
export interface WhatsappPage {
  readonly page: Page;
  readonly o: WhatsappPageOptions;
  /** Runs one page operation after the gate and the pacer, one at a time. */
  run<T>(operation: string, work: () => Promise<T>): Promise<T>;
  /** Loads WhatsApp Web when it is not open, and checks the pairing and the number. */
  ensureApp(): Promise<void>;
  /** Opens one chat by a click on its chat list row and waits until the page shows it. */
  openChat(jid: string, name: string): Promise<void>;
  /** The rendered messages of the open chat, validated. A row of another form, or of another chat, throws. */
  readOpenChat(jid: string): Promise<{ rows: WhatsappMessageRaw[]; start: boolean }>;
  /**
   * The rendered messages of the open chat, each row checked on its own: a row of another form is in `bad`. Only a
   * list of another form throws (make-source-imports-resilient D2). The caller checks that each row is of its chat.
   */
  readOpenChatItems(): Promise<OpenChatRead>;
  readChatList(): Promise<WhatsappPageChat[]>;
  /** The phone digits of each linked id (`<digits>@lid`) in the page's own contact table. Empty when it has none. */
  readLidPhones(): Promise<Map<string, string>>;
}

/**
 * Runs in the page: the phone number of each linked id, from the contact table that WhatsApp Web keeps in the browser
 * (IndexedDB `model-storage`, store `contact`: a row with the id `<digits>@lid` has `phoneNumber` `<digits>@c.us`).
 * It only reads: no chat opens and no request goes out. A page without the table gives an empty list, and so does any
 * failure: the linked ids then stay as they are.
 */
async function whatsappLidPhonesInPage(max: number): Promise<Array<[string, string]>> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- page objects, validated by the zod shape in Node
  type Any = any;
  const idb = (globalThis as Any).indexedDB;
  try {
    // `open` makes a database that does not exist, so the name is checked first.
    const names: Any[] = await idb.databases();
    if (!names.some((each) => each?.name === 'model-storage')) return [];
    const db: Any = await new Promise((resolve, reject) => {
      const request = idb.open('model-storage');
      request.onupgradeneeded = () => request.transaction?.abort();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('blocked'));
    });
    try {
      if (!db.objectStoreNames.contains('contact')) return [];
      const rows: Any[] = await new Promise((resolve, reject) => {
        const request = db.transaction('contact', 'readonly').objectStore('contact').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const out: Array<[string, string]> = [];
      for (const row of rows) {
        const id = row?.id;
        const phone = row?.phoneNumber;
        if (typeof id !== 'string' || typeof phone !== 'string' || !/^\d{1,24}@lid$/.test(id)) continue;
        const digits = /^(\d{6,16})@(c\.us|s\.whatsapp\.net)$/.exec(phone)?.[1];
        if (!digits) continue;
        out.push([id, digits]);
        if (out.length >= max) break;
      }
      return out;
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

/** The arguments of `whatsappInPage`: the selectors, the property names and what to do. */
interface InPageArgs {
  mode: 'list' | 'find' | 'open' | 'messages';
  /** The chat to find (`find`). */
  jid: string;
  list: string;
  /** The positive marker of a loaded chat list with no row. */
  emptyList: string;
  row: string;
  cell: string;
  name: string;
  time: string;
  preview: string;
  unread: string;
  self: string;
  fiber: string;
  title: string;
  messageList: string;
  messageRow: string;
  copyable: string;
  text: string;
  deleted: string;
  edited: string;
  forwarded: string;
  skipped: string;
  pending: string;
  quoted: string;
  quotedBlock: string;
  reaction: string;
  image: string;
  document: string;
  audio: string;
  video: string;
  start: string;
  maxRows: number;
}

/**
 * Runs inside the page: the reads of the chat list and of the open chat. It reads the rendered elements and, for the
 * ids that the markup does not show, WhatsApp Web's React properties of these elements (`chatId` of a chat list row,
 * `chat` of the open chat, `msg` of a message row). It changes nothing in the page except the chat list's scroll
 * position, which it puts back at the top. Self-contained: it runs in the page.
 */
async function whatsappInPage(s: InPageArgs): Promise<unknown> {
  // The page's elements and WhatsApp's own objects have no types here: they are read with care and validated in Node.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- page objects, validated by the zod shapes in Node
  type Any = any;
  const d = (globalThis as Any).document;
  const safe = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch {
      return undefined;
    }
  };
  /** The first value that `pick` finds in the React properties of `el` or of its React parents. */
  const fromProps = <T>(el: Any, depth: number, pick: (props: Any) => T | undefined): T | undefined => {
    const key = el ? Object.keys(el).find((k) => k.startsWith(s.fiber)) : undefined;
    let fiber = key ? el[key] : null;
    for (let i = 0; fiber && i < depth; i++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props && typeof props === 'object') {
        const found = safe(() => pick(props));
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };
  const wid = (value: Any): string | null => {
    if (!value) return null;
    const text =
      typeof value === 'string' ? value : typeof value._serialized === 'string' ? value._serialized : String(value);
    return /^[^\s@]{1,64}@[a-z.]{1,20}$/.test(text) ? text : null;
  };
  const chatIdOf = (cell: Any): string | null =>
    fromProps(cell, 8, (p) => (p.chatId ? (wid(p.chatId) ?? undefined) : undefined)) ?? null;
  /** The chat model that a React parent of the row holds, when it is this row's chat (real, 2026-12-07). */
  const chatModelOf = (cell: Any, id: string): Any =>
    fromProps(cell, 12, (p) => {
      const chat = p.chat;
      return chat && typeof chat === 'object' && wid(safe(() => chat.id)) === id ? chat : undefined;
    }) ?? null;
  /** The chat model's mute expiration: Unix seconds, -1 for always, 0 for not muted. Null in another form. */
  const muteOf = (chat: Any): number | null => {
    if (!chat) return null;
    const value = safe(() => chat.muteExpiration) ?? safe(() => chat.mute?.expiration);
    return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
  };
  /**
   * The star of each message that the chat model holds as loaded (`msgs`), with no chat opened. A message counts only
   * when its own key names this chat and its star is a boolean. Null when the model holds no such list.
   */
  const loadedStarsOf = (chat: Any, id: string): Array<{ id: string; star: boolean }> | null => {
    if (!chat) return null;
    const models = safe(() => chat.msgs?._models) ?? safe(() => chat.msgs?.models);
    if (!Array.isArray(models)) return null;
    const out: Array<{ id: string; star: boolean }> = [];
    for (const msg of models.slice(-200)) {
      const key = safe(() => msg?.id);
      const msgId = safe(() => key?.id);
      const star = safe(() => msg?.star);
      if (typeof msgId !== 'string' || !/^[A-Za-z0-9]{4,128}$/.test(msgId)) continue;
      if (wid(safe(() => key.remote)) !== id || typeof star !== 'boolean') continue;
      out.push({ id: msgId, star });
    }
    return out;
  };
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  if (s.mode === 'list' || s.mode === 'find') {
    const pane = d.querySelector(s.list);
    if (!pane) return null;
    const seen = new Map<string, unknown>();
    let missing = 0;
    let found: Any = null;
    const collect = (): void => {
      for (const row of Array.from(d.querySelectorAll(s.row)) as Any[]) {
        const cell = row.querySelector(s.cell);
        // A rendered row without the cell form that Brief knows: the page changed (review 14.1, finding 9).
        if (!cell) {
          missing += 1;
          continue;
        }
        const id = chatIdOf(cell);
        if (!id) {
          missing += 1;
          continue;
        }
        if (s.mode === 'find' && id === s.jid) found = cell;
        if (seen.has(id)) continue;
        const chat = chatModelOf(cell, id);
        seen.set(id, {
          id,
          name: row.querySelector(s.name)?.getAttribute('title') ?? null,
          mark: `${row.querySelector(s.time)?.textContent ?? ''}|${row.querySelector(s.preview)?.textContent ?? ''}`,
          unread: !!row.querySelector(s.unread),
          self: !!row.querySelector(s.self) || !!cell.matches?.(s.self),
          mute: muteOf(chat),
          stars: s.mode === 'list' ? loadedStarsOf(chat, id) : null,
        });
      }
    };
    if (pane.scrollTop !== 0) {
      pane.scrollTop = 0;
      await wait(150);
    }
    collect();
    for (let step = 0; !found && seen.size < s.maxRows && step < 2_000; step++) {
      if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 2) break;
      pane.scrollTop += Math.max(1, pane.clientHeight - 24);
      await wait(150);
      collect();
    }
    if (s.mode === 'find') {
      if (found) found.scrollIntoView?.({ block: 'center' });
      else pane.scrollTop = 0;
      return found;
    }
    pane.scrollTop = 0;
    // A rendered chat row without its chat id: the page changed.
    if (missing > 0) return [{ id: null }];
    // No row is proof of an empty list only when the loaded list says so: its grid declares 0 rows. Otherwise the
    // rows have a form that Brief does not know (review 14.1, finding 9).
    if (seen.size === 0 && !d.querySelector(s.emptyList)) return [{ id: null }];
    return [...seen.values()];
  }

  /** The key of a message row: `<fromMe>_<chat>_<id>[_<participant>]`, from its `msg`, else from `data-id`. */
  const messageOf = (row: Any): Any =>
    fromProps(row, 12, (p) => (p.msg && typeof p.msg === 'object' ? p.msg : undefined));
  const keyOf = (row: Any, msg: Any): string => {
    const id = safe(() => msg?.id);
    if (id && typeof id.fromMe === 'boolean' && typeof id.id === 'string') {
      const participant = wid(safe(() => id.participant));
      return `${id.fromMe}_${wid(id.remote) ?? ''}_${id.id}${participant ? `_${participant}` : ''}`;
    }
    return row.getAttribute('data-id') ?? '';
  };
  const messageRows = (): Any[] => Array.from(d.querySelectorAll(s.messageRow));

  if (s.mode === 'open') {
    const panel = d.querySelector(s.messageList);
    const chat =
      fromProps(panel, 30, (p) => (p.chat && typeof p.chat === 'object' ? (wid(p.chat.id) ?? undefined) : undefined)) ??
      null;
    return {
      list: !!panel,
      chat,
      title: d.querySelector(s.title)?.textContent ?? null,
      keys: messageRows().map((row) => keyOf(row, messageOf(row))),
    };
  }

  const MEDIA: Record<string, string> = {
    image: 'image',
    sticker: 'image',
    video: 'video',
    gif: 'video',
    document: 'document',
    audio: 'audio',
    ptt: 'audio',
  };
  const SKIPPED = new Set([
    'call_log',
    'e2e_notification',
    'notification',
    'notification_template',
    'gp2',
    'poll_creation',
    'location',
    'protocol',
    'ciphertext',
  ]);
  const rows = messageRows().map((row) => {
    const msg = messageOf(row);
    const field = (name: string): Any => safe(() => msg?.[name]);
    const type = typeof field('type') === 'string' ? (field('type') as string) : null;
    const copy = row.querySelector(s.copyable);
    const image = row.querySelector(s.image);
    const doc = row.querySelector(s.document);
    const domMedia = image ?? doc;
    const size = domMedia?.getAttribute('data-size');
    const t = field('t');
    const mediaType =
      (type && MEDIA[type]) ??
      (image
        ? 'image'
        : doc
          ? 'document'
          : row.querySelector(s.audio)
            ? 'audio'
            : row.querySelector(s.video)
              ? 'video'
              : null);
    const mime = field('mimetype');
    const filename = field('filename');
    const bytes = field('size');
    const quoted = field('quotedStanzaID');
    return {
      dataId: keyOf(row, msg),
      ts: typeof t === 'number' && Number.isInteger(t) && t > 0 ? t : null,
      pre: copy?.getAttribute('data-pre-plain-text') ?? null,
      // A reply's quoted block is inside its text part too (real, 2026-12-06): the reply's own text is the first text
      // that is not inside the quoted block.
      text:
        ((Array.from(copy?.querySelectorAll(s.text) ?? []) as Any[]).find((el) => !el.closest(s.quotedBlock)) ?? null)
          ?.textContent ?? null,
      deleted: !!row.querySelector(s.deleted) || type === 'revoked',
      edited: !!row.querySelector(s.edited) || !!field('latestEditMsgKey'),
      forwarded: !!row.querySelector(s.forwarded) || field('isForwarded') === true,
      skipped: !!row.querySelector(s.skipped) || (type !== null && SKIPPED.has(type)),
      pending: !!row.querySelector(s.pending) || (field('ack') === 0 && safe(() => msg.id.fromMe) === true),
      quoted:
        typeof quoted === 'string' && quoted
          ? quoted
          : (row.querySelector(s.quoted)?.getAttribute('data-quoted-id') ?? null),
      star: typeof field('star') === 'boolean' ? (field('star') as boolean) : null,
      reactions: (Array.from((row.closest('[role="row"]') ?? row).querySelectorAll(s.reaction)) as Any[]).flatMap(
        (bubble) => {
          const groups = fromProps(bubble, 6, (p) =>
            Array.isArray(p.reactionArrayEmojis) ? (p.reactionArrayEmojis as Any[]) : undefined,
          );
          // A bubble without its reaction list: the page changed.
          if (!groups) return [{ emoji: '', from: '' }];
          return groups.flatMap((group) => {
            const mine = safe(() => group.reactionByMe);
            const senders: Any[] = safe(() => group.reactionSenders) ?? [];
            return senders.flatMap((sender) => {
              const emoji = safe(() => sender.reactionText);
              if (typeof emoji !== 'string' || !emoji) return [];
              const own = !!mine && (sender === mine || safe(() => sender.msgKey === mine.msgKey) === true);
              return [{ emoji, from: own ? 'me' : (wid(safe(() => sender.senderUserJid)) ?? '') }];
            });
          });
        },
      ),
      media: mediaType
        ? {
            type: mediaType,
            mime: typeof mime === 'string' ? mime : (domMedia?.getAttribute('data-mime') ?? null),
            filename:
              mediaType === 'document'
                ? typeof filename === 'string'
                  ? filename
                  : (doc?.getAttribute('title') ?? null)
                : null,
            size:
              typeof bytes === 'number' && Number.isInteger(bytes) && bytes >= 0
                ? bytes
                : size && /^\d+$/.test(size)
                  ? Number(size)
                  : null,
          }
        : null,
    };
  });
  return { title: d.querySelector(s.title)?.textContent ?? null, rows, start: !!d.querySelector(s.start) };
}

export function createWhatsappPage(
  page: Page,
  o: WhatsappPageOptions,
  context: 'acquisition' | 'composer',
): WhatsappPage {
  const gate = whatsappOperationGate(context);
  const timeout = o.loadTimeoutMs ?? 30_000;
  const origin = o.origins.app.web;
  const ownDigits = bareJid(o.ownJid).split('@')[0] ?? '';
  let tail: Promise<unknown> = Promise.resolve();

  function run<T>(operation: string, work: () => Promise<T>): Promise<T> {
    gate(operation);
    const next = tail.then(async () => {
      o.signal.throwIfAborted();
      await o.pacer.beforeRequest(o.signal);
      const result = await work();
      o.pacer.succeeded();
      return result;
    });
    tail = next.catch(() => undefined);
    return next;
  }

  async function state(): Promise<'paired' | 'pairing' | 'loading'> {
    return page
      .evaluate(
        ({ list, code }) => {
          const d = (globalThis as unknown as { document: { querySelector(q: string): unknown } }).document;
          if (d.querySelector(code)) return 'pairing' as const;
          return d.querySelector(list) ? ('paired' as const) : ('loading' as const);
        },
        { list: WHATSAPP_WEB.chatList, code: WHATSAPP_WEB.pairingCode },
      )
      .catch(() => 'loading' as const);
  }

  async function ensureApp(): Promise<void> {
    if (!origin) throw new BrowserNeedsUpdateError('whatsapp.app');
    let onApp = false;
    try {
      onApp = new URL(page.url()).origin === new URL(origin).origin;
    } catch {
      onApp = false;
    }
    // WhatsApp Web stays open between checks and updates itself: a check does not load it again.
    if (!onApp || (await state()) !== 'paired') {
      try {
        await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
      } catch (error) {
        if (isAbort(error, o.signal)) throw error;
        throw new WhatsappError('whatsapp-unreachable');
      }
    }
    const deadline = Date.now() + timeout;
    for (;;) {
      o.signal.throwIfAborted();
      const now = await state();
      if (now === 'pairing') throw new BrowserSignInNeededError();
      if (now === 'paired') break;
      if (Date.now() > deadline) throw new BrowserNeedsUpdateError('whatsapp.app');
      await delay(100);
    }
    const linked = await page
      .evaluate((keys: readonly string[]) => {
        const storage = (globalThis as unknown as { localStorage: { getItem(k: string): string | null } }).localStorage;
        for (const key of keys) {
          const value = storage.getItem(key);
          if (value) return value;
        }
        return null;
      }, WHATSAPP_WEB.linkedNumberKeys)
      .catch(() => null);
    let wid: unknown = null;
    try {
      wid = linked ? JSON.parse(linked) : null;
    } catch {
      wid = null;
    }
    const digits = typeof wid === 'string' ? /^(\d{6,16})[:@]/.exec(wid)?.[1] : undefined;
    if (!digits) throw new BrowserNeedsUpdateError('whatsapp.identity');
    // The page is paired to another number: this account's session is gone.
    if (digits !== ownDigits) throw new BrowserSignInNeededError();
  }

  /** The page's selectors and the property names that `inPage` reads. */
  const pageArgs = {
    list: WHATSAPP_WEB.chatList,
    emptyList: WHATSAPP_WEB.chatListEmpty,
    row: WHATSAPP_WEB.chatRow,
    cell: WHATSAPP_WEB.chatRowCell,
    name: WHATSAPP_WEB.chatRowName,
    time: WHATSAPP_WEB.chatRowTime,
    preview: WHATSAPP_WEB.chatRowPreview,
    unread: WHATSAPP_WEB.chatRowUnread,
    self: WHATSAPP_WEB.chatRowSelf,
    fiber: WHATSAPP_WEB.reactFiberPrefix,
    title: WHATSAPP_WEB.mainTitle,
    messageList: WHATSAPP_WEB.messageList,
    messageRow: WHATSAPP_WEB.messageRow,
    copyable: WHATSAPP_WEB.copyable,
    text: WHATSAPP_WEB.text,
    deleted: WHATSAPP_WEB.deletedMarker,
    edited: WHATSAPP_WEB.edited,
    forwarded: WHATSAPP_WEB.forwarded,
    skipped: WHATSAPP_WEB.skipped,
    pending: WHATSAPP_WEB.pending,
    quoted: WHATSAPP_WEB.quoted,
    quotedBlock: WHATSAPP_WEB.quotedBlock,
    reaction: WHATSAPP_WEB.reaction,
    image: WHATSAPP_WEB.image,
    document: WHATSAPP_WEB.document,
    audio: WHATSAPP_WEB.audio,
    video: WHATSAPP_WEB.video,
    start: WHATSAPP_WEB.historyStart,
    maxRows: o.maxListRows ?? 1_000,
  };

  async function readChatList(): Promise<WhatsappPageChat[]> {
    const raw = await page.evaluate(whatsappInPage, { ...pageArgs, mode: 'list' as const, jid: '' }).catch(() => null);
    const rows = parseShape(chatListShape, raw, 'whatsapp.chat-list');
    return rows.map((row) => {
      const kind = chatKindOf(row.id);
      return {
        pageJid: row.id,
        jid: recordJid(row.id),
        name: row.name,
        mark: row.mark,
        kind,
        ...(row.unread ? { unread: true } : {}),
        ...(row.self ? { self: true } : {}),
        ...(typeof row.mute === 'number' ? { mute: row.mute } : {}),
        ...(row.stars ? { stars: row.stars.map((s) => ({ msgId: s.id, starred: s.star })) } : {}),
      };
    });
  }

  /**
   * True when the page shows the chat `pageJid` as the open conversation, and most of its rows whose key names a chat
   * belong to it: the rows of the chat that was open before are gone. A row that names another chat belongs to that
   * chat's read: the read drops it (review S4).
   */
  async function showing(pageJid: string, name: string): Promise<boolean> {
    const shown = (await page
      .evaluate(whatsappInPage, { ...pageArgs, mode: 'open' as const, jid: pageJid })
      .catch(() => null)) as { chat: string | null; title: string | null; list: boolean; keys: string[] } | null;
    if (!shown?.list) return false;
    const chats = shown.keys.flatMap((key) => parseDataId(key)?.chat ?? []);
    const own = chats.filter((chat) => chat === pageJid).length;
    if (own * 2 <= chats.length && chats.length > 0) return false;
    return shown.chat !== null ? shown.chat === pageJid : shown.title === name;
  }

  async function openChat(jid: string, name: string): Promise<void> {
    const pageJid = jid.endsWith('@s.whatsapp.net') ? `${jid.slice(0, -'@s.whatsapp.net'.length)}@c.us` : jid;
    // A chat that is open already is not opened again: a second open adds nothing and only adds to the read effect.
    if (await showing(pageJid, name)) return settle();
    // The chat list is a virtual list: the row is found by its chat id, scrolled into the list when necessary. It
    // renders rows again as it scrolls, so a row that is not there yet is looked for once more.
    let clicked = false;
    for (let attempt = 0; attempt < 2 && !clicked; attempt++) {
      if (attempt > 0) await delay(500);
      const handle = await page
        .evaluateHandle(whatsappInPage, { ...pageArgs, mode: 'find' as const, jid: pageJid })
        .catch(() => null);
      const cell = handle?.asElement() ?? null;
      if (!cell) {
        await handle?.dispose().catch(() => undefined);
        continue;
      }
      try {
        // The chat list can show an unread count since it was read: such a chat is never opened (D5a).
        const unread = await cell
          .evaluate(
            (el, selector) =>
              !!(el as unknown as { closest(q: string): { querySelector(q: string): unknown } | null })
                .closest('[role="row"]')
                ?.querySelector(selector),
            WHATSAPP_WEB.chatRowUnread,
          )
          .catch(() => false);
        if (unread) throw new WhatsappError('whatsapp-chat-unread');
        clicked = await cell
          .click({ timeout: Math.min(timeout, 10_000) })
          .then(() => true)
          .catch(() => false);
        // A pointer click that the page refused (a row drawn again, a layer over the list): the row's own click event.
        if (!clicked)
          clicked = await cell
            .evaluate((el) => {
              const target = el as unknown as { dispatchEvent(e: unknown): boolean; scrollIntoView(o: unknown): void };
              const g = globalThis as unknown as { MouseEvent: new (type: string, init: unknown) => unknown };
              target.scrollIntoView({ block: 'center' });
              for (const type of ['mousedown', 'mouseup', 'click'])
                target.dispatchEvent(new g.MouseEvent(type, { bubbles: true, cancelable: true, view: globalThis }));
              return true;
            })
            .catch(() => false);
      } finally {
        await cell.dispose().catch(() => undefined);
      }
      if (!clicked) throw new BrowserNeedsUpdateError('whatsapp.chat-row-click');
    }
    if (!clicked) throw new BrowserNeedsUpdateError('whatsapp.chat-row');
    const deadline = Date.now() + timeout;
    for (;;) {
      o.signal.throwIfAborted();
      if (await showing(pageJid, name)) return settle();
      if (Date.now() > deadline) throw new BrowserNeedsUpdateError('whatsapp.open-chat');
      await delay(50);
    }
  }

  /**
   * Waits until the open chat's message rows stop changing: the real page renders an opened chat's rows over some
   * hundreds of milliseconds, and a read before that misses rows.
   */
  async function settle(): Promise<void> {
    const deadline = Date.now() + Math.min(timeout, 5_000);
    let last = -1;
    let stable = 0;
    while (stable < 3 && Date.now() < deadline) {
      o.signal.throwIfAborted();
      const count = await page
        .evaluate((row: string) => {
          const d = (globalThis as unknown as { document: { querySelectorAll(q: string): { length: number } } })
            .document;
          return d.querySelectorAll(row).length;
        }, WHATSAPP_WEB.messageRow)
        .catch(() => -1);
      stable = count === last && count >= 0 ? stable + 1 : 0;
      last = count;
      await delay(200);
    }
  }

  async function readOpenChat(jid: string): Promise<{ rows: WhatsappMessageRaw[]; start: boolean }> {
    const raw = await page
      .evaluate(whatsappInPage, { ...pageArgs, mode: 'messages' as const, jid: '' })
      .catch(() => null);
    const read = parseShape(messageListShape, raw, 'whatsapp.messages');
    const pageJid = jid.endsWith('@s.whatsapp.net') ? `${jid.slice(0, -'@s.whatsapp.net'.length)}@c.us` : jid;
    for (const row of read.rows)
      if (parseDataId(row.dataId)?.chat !== pageJid) throw new BrowserNeedsUpdateError('whatsapp.message');
    return { rows: read.rows, start: read.start };
  }

  async function readOpenChatItems(): Promise<OpenChatRead> {
    const raw = await page
      .evaluate(whatsappInPage, { ...pageArgs, mode: 'messages' as const, jid: '' })
      .catch(() => null);
    const read = parseItems(
      { frame: messageListFrame, items: (frame) => frame.rows, item: messageRowShape, key: rawMessageKey },
      raw,
      'whatsapp.messages',
    );
    const raws = read.frame.rows as unknown[];
    return {
      rows: read.items,
      start: read.frame.start,
      bad: read.bad.map((entry) => ({ ...entry, digest: digestOf(raws[entry.index]) })),
    };
  }

  async function readLidPhones(): Promise<Map<string, string>> {
    const raw = await page.evaluate(whatsappLidPhonesInPage, LID_PHONES_MAX).catch(() => []);
    return new Map(parseShape(lidPhonesShape, raw, 'whatsapp.contacts'));
  }

  return { page, o, run, ensureApp, openChat, readOpenChat, readOpenChatItems, readChatList, readLidPhones };
}

/**
 * The code of an open that did not happen for this 1 chat, or null for any other error: its row was not found or did
 * not open the chat (`whatsapp.chat-row`, `whatsapp.chat-row-click`, `whatsapp.open-chat`), or it shows an unread
 * count by now (`whatsapp-chat-unread`).
 */
function chatNotOpened(error: unknown): string | null {
  if (error instanceof WhatsappError && error.code === 'whatsapp-chat-unread') return 'whatsapp-chat-unread';
  if (error instanceof BrowserNeedsUpdateError && OPEN_LABELS.has(error.where)) return error.where;
  return null;
}
const OPEN_LABELS: ReadonlySet<string> = new Set([
  'whatsapp.chat-row',
  'whatsapp.chat-row-click',
  'whatsapp.open-chat',
]);

/**
 * The set-aside error of 1 message row of chat `chat` whose key has the message id `msgId`, or no usable id (null): the
 * row's form is not as expected (make-source-imports-resilient 10.2). The key is the record's native key.
 */
function unreadableMessage(chat: WhatsappPageChat, msgId: string | null): SourceItemError {
  return new SourceItemError(
    WHATSAPP_MESSAGE_UNREADABLE,
    'message',
    msgId === null ? null : whatsappNativeKey(chat.jid, msgId),
    chat.jid,
  );
}

/**
 * A validated message row as the mapper's input, or null for a row that is never imported. A row of another form
 * throws a `SourceItemError` of kind `message`: its key has another form, it has no time, it is a group message with
 * no participant, or a reaction has a sender of another form. The caller drops a row whose key names another chat
 * before (review S4); such a row is never an item of this chat.
 */
function toRow(
  chat: WhatsappPageChat,
  raw: WhatsappMessageRaw,
): {
  row: WhatsappMessageRow | null;
  deleted: string | null;
  reactions: WhatsappReactionRow[];
  name: [string, string] | null;
} {
  const id = parseDataId(raw.dataId);
  if (!id) throw unreadableMessage(chat, null);
  if (id.chat !== chat.pageJid) throw unreadableMessage(chat, id.id);
  // WhatsApp can display an outgoing message before the server acknowledges it.
  if (raw.skipped || (id.fromMe && raw.pending)) return { row: null, deleted: null, reactions: [], name: null };
  if (raw.deleted) return { row: null, deleted: id.id, reactions: [], name: null };
  // The time comes from the message's key only. The text label's date order follows the language, so a day and a month
  // up to 12 cannot be told apart: a row whose key has no time is never given a date (second review pass 2026-12-07).
  const ts = raw.ts;
  if (ts === null) throw unreadableMessage(chat, id.id);
  const pre = { ts, name: (raw.pre === null ? null : preName(raw.pre)) ?? '' };
  const group = chat.kind === 'group';
  if (group && !id.fromMe && !id.participant) throw unreadableMessage(chat, id.id);
  const sender = id.fromMe ? null : group ? recordJid(id.participant!) : chat.jid;
  const reactions: WhatsappReactionRow[] = raw.reactions.map((r, i) => {
    const mine = r.from === 'me';
    // The sender is the user, or a user JID (the real page: `<digits>@lid` or `<digits>@c.us`), or bare digits.
    const jid = /^\d{5,20}$/.test(r.from)
      ? `${r.from}@s.whatsapp.net`
      : /^\d{5,20}@(c\.us|lid|s\.whatsapp\.net)$/.test(r.from)
        ? recordJid(r.from)
        : null;
    if (!mine && !jid) throw unreadableMessage(chat, id.id);
    return {
      msg_id: `${id.id}:r${i}`,
      reaction_to_id: id.id,
      sender_jid: mine ? null : jid,
      from_me: mine ? 1 : 0,
      emoji: r.emoji,
      ts: pre.ts,
      rowid: i,
    };
  });
  const media = raw.media;
  const row: WhatsappMessageRow = {
    rowid: 0,
    chat_jid: chat.jid,
    chat_kind: chat.kind,
    chat_name: chat.name,
    msg_id: id.id,
    sender_jid: sender,
    sender_name: id.fromMe ? null : pre.name || null,
    ts: pre.ts,
    from_me: id.fromMe ? 1 : 0,
    text: media ? null : (raw.text ?? ''),
    quoted_msg_id: raw.quoted,
    is_forwarded: raw.forwarded ? 1 : 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: media?.type ?? null,
    media_caption: media ? raw.text || null : null,
    filename: media?.filename ?? null,
    mime_type: media?.mime ?? null,
    downloadable: media ? 1 : 0,
    file_length: media?.size ?? null,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: raw.edited ? 1 : 0,
    edited_ts: raw.edited ? pre.ts : 0,
    is_poll: 0,
  };
  return { row, deleted: null, reactions, name: sender && pre.name ? [bareJid(sender), pre.name] : null };
}

/**
 * What the reads of one account brought, kept in the worker between runs of the same connection generation: a run
 * that yields hands its reads to the next run of the same check, which imports them without opening a chat again.
 */
export interface WhatsappHeldPage {
  listed: Map<string, WhatsappPageChat>;
  chats: Map<string, HeldChat>;
  /** What the last check read reached: due chats left, and whether it opened a chat. Null before the first read. */
  due?: { left: number; opened: number } | null;
  /** When a due chat last did not open in this worker: such a chat is tried after the others. */
  missed?: Map<string, number>;
  /** The phone digits of each linked id (`<digits>@lid`) that the page's contact table held at the last read. */
  phones?: Map<string, string>;
}

const heldPages = new Map<string, { generation: number; held: WhatsappHeldPage }>();

/** The held reads of an account's generation in this worker. Another generation starts empty. */
export function heldWhatsappPage(accountId: string, generation: number): WhatsappHeldPage {
  const found = heldPages.get(accountId);
  if (found && found.generation === generation) return found.held;
  const held: WhatsappHeldPage = { listed: new Map(), chats: new Map(), due: null, missed: new Map() };
  heldPages.set(accountId, { generation, held });
  return held;
}

/**
 * Drops this worker's held read of one chat of an account: a write in the page (a reaction) changed what the chat
 * shows. A check that runs before the chat's marks are committed would otherwise import that older read again, and the
 * message would lose the reaction that the write's read-back stored. The next read of the chat brings it again.
 */
export function forgetHeldWhatsappChat(accountId: string, chatJid: string): void {
  heldPages.get(accountId)?.held.chats.delete(chatJid);
}

/** Media of held messages through the page (task 9.4), in the file store's terms. */
export interface WhatsappPageMedia {
  mediaDownload(chatJid: string, msgId: string, target: string, o?: WhatsappReadOptions): Promise<void>;
  /** Asks the user's own phone to send expired media again, then downloads it. */
  mediaRerequest(chatJid: string, msgId: string, target: string, o?: WhatsappReadOptions): Promise<void>;
}

export interface WhatsappBrowserClient extends WhatsappSourceClient {
  sync(o?: WhatsappSyncOptions): Promise<WhatsappSyncResult>;
  readonly media: WhatsappPageMedia;
  /** The shared page, for the media and older-history work of the same account (task 9.4). */
  readonly pageOps: WhatsappPage;
}

export function createWhatsappBrowserClient(
  page: Page,
  o: WhatsappPageOptions & { held?: WhatsappHeldPage },
): WhatsappBrowserClient {
  const now = o.now ?? Date.now;
  const wa = createWhatsappPage(page, o, 'acquisition');
  const page_ = o.held ?? { listed: new Map<string, WhatsappPageChat>(), chats: new Map<string, HeldChat>() };
  const { listed, chats: held } = page_;
  page_.missed ??= new Map<string, number>();
  const missedAt = page_.missed;

  /** The held entry of a chat, or a new empty one. */
  function entryOf(chat: WhatsappPageChat & { readAt: number }): HeldChat {
    return (
      held.get(chat.jid) ?? {
        chat,
        rows: new Map(),
        reactions: new Map(),
        deleted: new Map(),
        names: new Map(),
        start: false,
      }
    );
  }

  /**
   * Holds 1 read of a chat. A row of another form is set aside as 1 message and counted in `tally`; the other rows are
   * held (make-source-imports-resilient 10.2). `fresh`: the read shows the whole open chat, so the rows set aside by
   * an earlier read start again; else (older history) the read adds to them.
   */
  function hold(page: WhatsappPageChat, read: OpenChatRead, o: { fresh: boolean; tally: ItemFaultTally }): number {
    const chat = { ...page, readAt: now() };
    const entry = entryOf(chat);
    entry.chat = chat;
    delete entry.failed;
    if (o.fresh) entry.pendingAck = false;
    if (o.fresh || !entry.setAside) entry.setAside = new Map();
    const aside = entry.setAside;
    const seen = (entry.seen ??= new Set());
    entry.start ||= read.start;
    const stars = (entry.stars ??= new Map());
    // A row whose key names another chat is not a row of this chat: it belongs to that chat's read, so it is neither
    // counted nor set aside here (review S4). A row with no usable key may be this chat's: it is a row of another form.
    const otherChat = (key: string | null): boolean => {
      const id = key === null ? null : parseDataId(key);
      return id !== null && id.chat !== chat.pageJid;
    };
    const rows = read.rows.filter((raw) => !otherChat(raw.dataId));
    const bads = read.bad.filter((bad) => !otherChat(bad.key));
    o.tally.read('message', rows.length + bads.length);
    // A row with no usable id: the chat and a digest of the raw row, which is the same at each read (review S5).
    const setAside = (error: SourceItemError, digest: string): void => {
      const key = error.itemKey ?? `page:whatsapp:${chat.jid}:${digest}`;
      aside.set(key, { kind: 'message', key, containerKey: chat.jid, code: error.code });
      o.tally.failed('message', error.code);
    };
    for (const bad of bads) {
      const id = bad.key === null ? null : parseDataId(bad.key);
      setAside(unreadableMessage(chat, id?.id ?? null), bad.digest ?? `b${bad.index}`);
    }
    let added = 0;
    rows.forEach((raw) => {
      let found: ReturnType<typeof toRow>;
      try {
        found = toRow(chat, raw);
      } catch (error) {
        if (!(error instanceof SourceItemError)) throw error;
        setAside(error, digestOf(raw));
        return;
      }
      const { row, deleted, reactions, name } = found;
      const pendingAck = parseDataId(raw.dataId)?.fromMe === true && raw.pending === true && !raw.skipped;
      if (pendingAck) entry.pendingAck = true;
      const msgId = row?.msg_id ?? deleted ?? parseDataId(raw.dataId)?.id;
      if (msgId !== undefined && !pendingAck) {
        seen.add(msgId);
        aside.delete(whatsappNativeKey(chat.jid, msgId));
      }
      if (deleted) {
        entry.deleted.set(deleted, now());
        entry.rows.delete(deleted);
        stars.delete(deleted);
        return;
      }
      if (!row) return;
      if (!entry.rows.has(row.msg_id)) added += 1;
      entry.rows.set(row.msg_id, row);
      // A star that this read could not tell is not kept from an earlier read: the stored star stays as it is.
      if (typeof raw.star === 'boolean') stars.set(row.msg_id, raw.star);
      else stars.delete(row.msg_id);
      entry.reactions.set(row.msg_id, reactions);
      if (name) entry.names.set(name[0], name[1]);
    });
    held.set(chat.jid, entry);
    return added;
  }

  async function sync(s: WhatsappSyncOptions = {}): Promise<WhatsappSyncResult> {
    await wa.run('pairing-state', () => wa.ensureApp());
    const chats = await wa.run('chat-list', () => wa.readChatList());
    // The page's own contact table, read with no request and no open chat. A read that gives nothing keeps the last one.
    const phones = await wa.readLidPhones();
    if (phones.size > 0) page_.phones = phones;
    listed.clear();
    for (const chat of chats) {
      listed.set(chat.jid, chat);
      // The list's star of a message that this worker read replaces the star of that read: it is newer. A chat that
      // is opened below reads its stars again.
      const entry = held.get(chat.jid);
      for (const s of entry ? (chat.stars ?? []) : [])
        if (entry!.rows.has(s.msgId)) (entry!.stars ??= new Map()).set(s.msgId, s.starred);
    }
    const revisit = new Set(s.revisit ?? []);
    // A chat that shows an unread count is never opened: opening it would mark its messages read. Its mark stays
    // uncommitted, so the chat is due again once the user has read it elsewhere.
    // A chat that this worker read with the same mark and whose mark is not committed yet (a check that gave the page
    // to another source and runs again) is not opened again: the import takes what was read.
    const readNow = (c: WhatsappPageChat): boolean => {
      const entry = held.get(c.jid);
      return !!entry && entry.chat.mark === c.mark && now() - entry.chat.readAt < HELD_READ_FRESH_MS;
    };
    // The window: a chat that this worker read with no message since `since` is outside it. The chats below the first
    // run of OUTSIDE_WINDOW_RUN such chats in the list are outside it too, and are not opened (real app re-run
    // 2026-12-07: the first walk opened 241 chats with no message in the window, about 70 minutes).
    const since = s.since;
    const outside = (c: WhatsappPageChat): boolean | null => {
      if (since === undefined) return false;
      const entry = held.get(c.jid);
      // A chat that did not open says nothing about its messages.
      if (!entry || entry.failed || entry.pendingAck || entry.chat.mark !== c.mark) return null;
      let newest = 0;
      for (const row of entry.rows.values()) newest = Math.max(newest, row.ts * 1000);
      return newest < since;
    };
    let cut = chats.length;
    for (let i = 0, run = 0; i < chats.length; i++) {
      const c = chats[i]!;
      if (c.kind === 'skip') continue;
      run = outside(c) === true ? run + 1 : 0;
      if (run >= OUTSIDE_WINDOW_RUN) {
        cut = i + 1;
        break;
      }
    }
    const inWindow = new Set(chats.slice(0, cut).map((c) => c.jid));
    const due = chats
      .filter(
        (c) =>
          c.kind !== 'skip' &&
          c.unread !== true &&
          (revisit.has(c.jid) ||
            (inWindow.has(c.jid) &&
              (s.marks?.get(c.jid) !== c.mark || held.get(c.jid)?.pendingAck === true) &&
              !readNow(c))) &&
          (s.open?.(c) ?? true),
      )
      // A chat that a reconciliation or a set-aside retry reads again goes first. A chat that did not open in this
      // worker is tried after the others, so it never holds back the rest of the walk.
      .sort(
        (a, b) =>
          Number(revisit.has(b.jid)) - Number(revisit.has(a.jid)) ||
          (missedAt.get(a.jid) ?? 0) - (missedAt.get(b.jid) ?? 0),
      );
    const batch = due.slice(0, s.maxChats ?? 50);
    // The run's tally (make-source-imports-resilient D2, D7): a chat that does not open on its 2 tries is 1 failed
    // chat, and many of them, or many message rows of another form, are a changed page.
    const tally = s.tally ?? new ItemFaultTally();
    tally.read('chat', batch.length);
    let opened = 0;
    const missed = new Map<string, number>();
    let run = 0;
    let stopped = false;
    /** The chats whose held entry this read changed: a changed page drops them, so that no part of it is imported. */
    const touched = new Set<string>();
    const openOne = async (chat: WhatsappPageChat): Promise<void> => {
      o.signal.throwIfAborted();
      // 4 opened chats in a row outside the window: the chats below them in the list are outside it too.
      if (stopped || (since !== undefined && run >= OUTSIDE_WINDOW_RUN && !revisit.has(chat.jid))) {
        stopped = true;
        return;
      }
      let read: OpenChatRead;
      try {
        read = await wa.run('open-chat', async () => {
          await wa.openChat(chat.jid, chat.name);
          return wa.readOpenChatItems();
        });
      } catch (error) {
        const label = chatNotOpened(error);
        if (!label || isAbort(error, o.signal)) throw error;
        missed.set(label, (missed.get(label) ?? 0) + 1);
        missedAt.set(chat.jid, now());
        // A chat that shows an unread count by now is a deliberate skip: its mark stays uncommitted, so it is due at
        // the next check. It is never set aside and never counted as failed.
        if (label === 'whatsapp-chat-unread') return;
        throw new SourceItemError('whatsapp-chat-unreadable', 'chat', chat.jid);
      }
      touched.add(chat.jid);
      hold(chat, read, { fresh: true, tally });
      tally.check();
      missedAt.delete(chat.jid);
      opened += 1;
      run = outside(chat) === true ? run + 1 : 0;
    };
    let failed: SetAsideItem[];
    try {
      // The page operation waits for the pacer: the item guard's own wait before a second try is not needed.
      ({ setAside: failed } = await readEach(batch, openOne, { tally, pacer: NO_WAIT, signal: o.signal }));
    } catch (error) {
      if (error instanceof BrowserNeedsUpdateError && error.where.startsWith('items.'))
        for (const jid of touched) held.delete(jid);
      throw error;
    } finally {
      // Codes and counts only: never a chat name or id.
      if (missed.size > 0)
        console.warn(`[whatsapp] chats not opened: ${[...missed].map(([label, n]) => `${label}=${n}`).join(' ')}`);
    }
    // A chat that did not open on its 2 tries is held as read with no message, and its set-aside entry: its import
    // commits its mark, and the set-aside retry reads it again after the wait (D6).
    for (const item of failed) {
      const chat = listed.get(item.key);
      if (!chat) continue;
      const entry = entryOf({ ...chat, readAt: now() });
      entry.chat = { ...chat, readAt: now() };
      entry.failed = item;
      held.set(chat.jid, entry);
    }
    const more = stopped ? 0 : Math.max(0, due.length - (s.maxChats ?? 50));
    page_.due = { left: more, opened };
    return { opened, more };
  }

  function view(): WhatsappSourceView {
    const all = [...held.values()];
    const entry = (jid: string): HeldChat | undefined => held.get(jid);
    return {
      close: () => undefined,
      ownLid: () => null,
      chatSpans: (): WhatsappChatSpan[] =>
        all
          .filter((c) => c.rows.size > 0)
          .map((c) => {
            const ts = [...c.rows.values()].map((r) => r.ts);
            return { chat_jid: c.chat.jid, oldest: Math.min(...ts), newest: Math.max(...ts) };
          }),
      // The mute of each listed chat whose chat model the page showed. An expired mute is not muted; a chat whose mute
      // could not be read is left out, so its stored mute stays.
      chatPreferences: (afterJid, limit) =>
        [...listed.values()]
          .filter((c) => c.kind !== 'skip' && c.jid > afterJid && typeof c.mute === 'number')
          .sort((a, b) => (a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0))
          .slice(0, limit)
          .map((c) => whatsappMutePreference(c.jid, c.mute! > 0 && c.mute! * 1000 <= now() ? 0 : c.mute)),
      groupNames: (afterJid, limit) =>
        [...listed.values()]
          .filter((c) => c.kind === 'group' && c.jid > afterJid)
          .sort((a, b) => a.jid.localeCompare(b.jid))
          .slice(0, limit)
          .map((c) => ({ jid: c.jid, name: c.name.trim() || null })),
      // WhatsApp Web lists no starred set: the stars come from the messages that reads brought, and from the loaded
      // messages of each listed chat's model. A list star of a message that this worker did not read applies only to
      // a message that Brief holds (`heldOnly`).
      starsAvailable: false,
      starredMessages: () => null,
      starObservations: () => [
        ...all.flatMap((c) =>
          [...(c.stars ?? [])].map(([msgId, starred]) => ({ chatJid: c.chat.jid, msgId, starred })),
        ),
        ...[...listed.values()].flatMap((c) =>
          c.kind === 'skip'
            ? []
            : (c.stars ?? [])
                .filter((s) => !held.get(c.jid)?.stars?.has(s.msgId))
                .map((s) => ({ chatJid: c.jid, msgId: s.msgId, starred: s.starred, heldOnly: true })),
        ),
      ],
      message: (chatJid, msgId) => entry(chatJid)?.rows.get(msgId),
      tombstones: (): WhatsappTombstone[] =>
        all.flatMap((c) =>
          [...c.deleted].map(([msg_id, at]) => ({
            chat_jid: c.chat.jid,
            msg_id,
            deleted_at: Math.floor(at / 1000),
            deletion_reason: 'whatsapp-revoke',
          })),
        ),
      edited: () =>
        all.flatMap((c) =>
          [...c.rows.values()]
            .filter((r) => r.edited === 1)
            .map((r) => ({ chat_jid: c.chat.jid, msg_id: r.msg_id, edited_ts: r.edited_ts })),
        ),
      reactions: (chatJid) => [...(entry(chatJid)?.reactions.values() ?? [])].flat(),
      groupMembers: (groupJid) =>
        [
          ...new Set([...(entry(groupJid)?.rows.values() ?? [])].flatMap((r) => (r.sender_jid ? [r.sender_jid] : []))),
        ].sort(),
      phoneOf: (jid) => {
        const digits = page_.phones?.get(bareJid(jid));
        return digits ? `${digits}@s.whatsapp.net` : null;
      },
      contactName: (jid) => {
        for (const c of all) {
          const name = c.names.get(bareJid(jid));
          if (name) return { jid, full_name: null, first_name: null, business_name: null, push_name: name };
        }
        return undefined;
      },
      chatMessages: (chatJid) => [...(entry(chatJid)?.rows.values() ?? [])].sort((a, b) => a.ts - b.ts),
      dueLeft: () => (page_.due && page_.due.opened > 0 ? page_.due.left : 0),
      pageChats: () =>
        [...listed.values()].map((c) => {
          const entry = held.get(c.jid);
          return entry === undefined
            ? c
            : { ...c, readAt: entry.chat.readAt, ...(entry.pendingAck ? { pendingAck: true } : {}) };
        }),
      setAside: (chatJid) => {
        const found = entry(chatJid);
        if (!found) return [];
        return found.failed ? [found.failed] : [...(found.setAside?.values() ?? [])];
      },
      restored: (chatJid, keys) => {
        const found = entry(chatJid);
        if (!found || found.failed) return [];
        return keys.filter((key) => {
          if (found.setAside?.has(key)) return false;
          const parts = parseWhatsappNativeKey(key);
          return parts?.chatJid === chatJid && !!found.seen?.has(parts.messageId);
        });
      },
    };
  }

  /**
   * The chat list entry of a chat, read from the page now: its unread count can have changed since the last list. A
   * chat that shows an unread count is not opened (`whatsapp-chat-unread`); the work waits for a later pass.
   */
  async function listedChat(chatJid: string): Promise<WhatsappPageChat> {
    for (const c of await wa.readChatList()) listed.set(c.jid, c);
    const chat = listed.get(chatJid);
    if (!chat || chat.kind === 'skip') throw new WhatsappError('whatsapp-history-unavailable');
    if (chat.unread === true) throw new WhatsappError('whatsapp-chat-unread');
    return chat;
  }

  /**
   * Older messages of one chat on request (task 9.4): the chat opens, and each request scrolls its message list to the
   * top, which makes WhatsApp Web load older messages from the phone. It stops at the start of the chat's history.
   */
  async function olderHistory(chatJid: string, requests: number, ro: WhatsappReadOptions = {}): Promise<HistoryResult> {
    const signal = ro.signal ?? o.signal;
    return wa.run('older-messages', async () => {
      await wa.ensureApp();
      const chat = await listedChat(chatJid);
      await openOrUnavailable(chat);
      // A row of another form is set aside with the chat's next import; many of them are a changed page.
      const tally = new ItemFaultTally();
      const holdChecked = (next: OpenChatRead): number => {
        const n = hold(chat, next, { fresh: false, tally });
        tally.check();
        return n;
      };
      const length = (next: OpenChatRead): number => next.rows.length + next.bad.length;
      let read = await wa.readOpenChatItems();
      let added = holdChecked(read);
      let sent = 0;
      for (; sent < requests && !read.start; sent++) {
        signal.throwIfAborted();
        const before = length(read);
        await page
          .evaluate((list: string) => {
            const el = (
              globalThis as unknown as {
                document: { querySelector(q: string): { scrollTop: number; dispatchEvent(e: unknown): void } | null };
                Event: new (type: string) => unknown;
              }
            ).document.querySelector(list);
            if (!el) return;
            el.scrollTop = 0;
            el.dispatchEvent(new (globalThis as unknown as { Event: new (type: string) => unknown }).Event('scroll'));
          }, WHATSAPP_WEB.messageList)
          .catch(() => undefined);
        const deadline = Date.now() + (o.loadTimeoutMs ?? 30_000);
        for (;;) {
          await delay(100);
          read = await wa.readOpenChatItems();
          if (length(read) > before || read.start || Date.now() > deadline) break;
        }
        added += holdChecked(read);
        if (length(read) <= before && !read.start) {
          sent += 1;
          return { requestsSent: sent, messagesAdded: added, stop: 'no-messages-returned' };
        }
      }
      return { requestsSent: sent, messagesAdded: added, ...(read.start ? { stop: 'start-of-history' as const } : {}) };
    });
  }

  /**
   * Waits for the blob address of a message's media in the open chat; null when WhatsApp shows the media expired.
   * After a re-request the expired state is only the state before the phone answered: the wait goes on.
   */
  async function mediaAddress(msgId: string, afterRerequest = false): Promise<string | null> {
    const deadline = Date.now() + (o.loadTimeoutMs ?? 30_000);
    for (;;) {
      o.signal.throwIfAborted();
      const found = await page
        .evaluate(
          ({ row, id, image, video, notLoaded }) => {
            type El = {
              getAttribute(n: string): string | null;
              querySelector(q: string): El | null;
              querySelectorAll(q: string): ArrayLike<El>;
            };
            const d = (globalThis as unknown as { document: El }).document;
            // The real page's `data-id` is the bare message id; a key form keeps the id as its third part.
            const el = Array.from(d.querySelectorAll(row)).find((r) => {
              const dataId = r.getAttribute('data-id') ?? '';
              return dataId === id || dataId.split('_')[2] === id;
            });
            if (!el) return { kind: 'missing' as const };
            // The real page (2026-12-06): an image or a video shows its bytes as a blob address in its `src`.
            const blob = el.querySelector(`${image} [src^="blob:"], ${video} [src^="blob:"], video[src^="blob:"]`);
            const url = blob?.getAttribute('src');
            if (url) return { kind: 'ready' as const, url };
            // Media that is not on this device shows a download state: WhatsApp holds no bytes for it now.
            if (el.querySelector(notLoaded)) return { kind: 'expired' as const };
            // A document, audio or another kind has no blob: its bytes come only from a download the user starts.
            if (!el.querySelector(image) && !el.querySelector(video)) return { kind: 'no-bytes' as const };
            return { kind: 'loading' as const };
          },
          {
            row: WHATSAPP_WEB.messageRow,
            id: msgId,
            image: WHATSAPP_WEB.image,
            video: WHATSAPP_WEB.videoContent,
            notLoaded: WHATSAPP_WEB.mediaNotLoaded,
          },
        )
        .catch(() => ({ kind: 'loading' as const }));
      if (found.kind === 'ready') return found.url;
      if (found.kind === 'expired' && !afterRerequest) return null;
      if (found.kind === 'no-bytes') throw new WhatsappError('whatsapp-media-unavailable');
      if (found.kind === 'missing') throw new WhatsappError('whatsapp-history-unavailable');
      if (Date.now() > deadline) throw new WhatsappError('whatsapp-media-unavailable');
      await delay(100);
    }
  }

  /**
   * The bytes behind a blob address, read in the page; over the limit throws before any byte is written. A read that
   * fails inside the page fails only this file (`whatsapp-media-read-failed`, make-source-imports-resilient 16.2); a
   * page that does not answer is `whatsapp-unreachable`, which stops the file pass.
   */
  async function fetchBlob(url: string, target: string): Promise<void> {
    const max = o.maxMediaBytes ?? Number.POSITIVE_INFINITY;
    const result = await page
      .evaluate(
        async ({ address, limit }) => {
          try {
            const response = await fetch(address);
            const blob = await response.blob();
            if (blob.size > limit) return { kind: 'over' as const };
            const bytes = new Uint8Array(await blob.arrayBuffer());
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000)
              binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return { kind: 'read' as const, body: btoa(binary) };
          } catch {
            return { kind: 'failed' as const };
          }
        },
        { address: url, limit: max },
      )
      .catch(() => null);
    if (!result) throw new WhatsappError('whatsapp-unreachable');
    if (result.kind === 'failed') throw new WhatsappError('whatsapp-media-read-failed');
    if (result.kind === 'over') throw new WhatsappError('whatsapp-media-over-limit');
    await writeFile(target, Buffer.from(result.body, 'base64'), { flag: 'wx', mode: 0o600 });
  }

  async function openForMedia(chatJid: string): Promise<void> {
    await wa.ensureApp();
    const chat = await listedChat(chatJid);
    await openOrUnavailable(chat);
  }

  /**
   * Opens a chat for older history or media. These are requests for 1 chat: a chat that does not open fails that
   * request (`whatsapp-history-unavailable`), and the account's reads go on. The check's own reads decide whether the
   * page changed.
   */
  async function openOrUnavailable(chat: WhatsappPageChat): Promise<void> {
    try {
      await wa.openChat(chat.jid, chat.name);
    } catch (error) {
      const label = chatNotOpened(error);
      if (!label || isAbort(error, o.signal)) throw error;
      if (label === 'whatsapp-chat-unread') throw error;
      throw new WhatsappError('whatsapp-history-unavailable');
    }
  }

  /**
   * The media of a held message, downloaded through the page into a Brief-chosen path (task 9.4). WhatsApp Web turns
   * media into blob addresses as it renders them; the client reads those bytes in the page. Media that WhatsApp shows
   * as expired throws `whatsapp-media-expired`.
   */
  const media: WhatsappPageMedia = {
    mediaDownload: (chatJid, msgId, target, ro = {}) =>
      wa.run('media-download', async () => {
        (ro.signal ?? o.signal).throwIfAborted();
        await openForMedia(chatJid);
        const url = await mediaAddress(msgId);
        if (!url) throw new WhatsappError('whatsapp-media-expired');
        (ro.signal ?? o.signal).throwIfAborted();
        await fetchBlob(url, target);
      }),
    mediaRerequest: (chatJid, msgId, target, ro = {}) =>
      wa.run('media-rerequest', async () => {
        (ro.signal ?? o.signal).throwIfAborted();
        await openForMedia(chatJid);
        // Only for a message the user opened: the file store asks for it only then.
        const asked = await page
          .locator(`${WHATSAPP_WEB.mediaRerequest}[data-for="${msgId}"]`)
          .click({ timeout: o.loadTimeoutMs ?? 30_000 })
          .then(() => true)
          .catch(() => false);
        if (!asked) throw new WhatsappError('whatsapp-media-expired');
        const url = await mediaAddress(msgId, true).catch(() => null);
        if (!url) throw new WhatsappError('whatsapp-media-expired');
        await fetchBlob(url, target);
      }),
  };

  return { view, sync, olderHistory, media, pageOps: wa };
}
