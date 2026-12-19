import { traceReadClient } from '../../../shared/node/sourceReadTrace';
import { installWaJs, WA_JS_VERSION } from './waRuntime';
import { readWaJs } from './waRead';
import { stableReadBoundaries } from './readBoundaries';
// The page stays on its current conversation. Selection below is a local query key.
import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import type { Page } from '../../../shared/node/browser-session/attach';
import { providerStartup } from '../../../shared/node/browser-session/providerStartup';
import { noteAuthenticatedRead } from '../../../shared/node/authenticatedRead.js';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { pacedRequest, type Pacer } from '../../../shared/node/browser-session/pacing';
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
  /** Maximum download size in bytes. Defaults to 100 MiB. */
  maxMediaBytes?: number;
  /** Maximum validated chat inventory. Refuse larger inventories without checkpointing a prefix. */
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
  notices?: Map<string, { ts: number; fromMe: boolean }>;
  keys?: Map<string, string>;
  historyPartial?: boolean;
  anchor?: string;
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
  partial?: boolean;
  rows: WhatsappMessageRaw[];
  start: boolean;
  /** The rows of another form. `digest`: a digest of the raw row, the same each time the page gives that row. */
  bad: Array<{ index: number; key: string | null; digest?: string }>;
}

/** A short digest of a raw row, the same for the same row at each read (review S5). */
function digestOf(raw: unknown): string {
  return createHash('sha256')
    .update(canonical(JSON.parse(JSON.stringify(raw ?? null)) as JsonValue))
    .digest('hex')
    .slice(0, 16);
}

/** The page part that the source client and the composer port share: the app, its identity and one operation at a time. */
export interface WhatsappPage {
  readonly page: Page;
  readonly o: WhatsappPageOptions;
  /** Runs one page operation after the gate and the pacer, one at a time. */
  run<T>(operation: string, work: () => Promise<T>): Promise<T>;
  /** Checks the existing page, pairing, number and WA-JS capabilities. */
  ensureApp(): Promise<void>;
  /** Selects a query key locally. The active conversation does not change. */
  openChat(jid: string, name: string): Promise<void>;
  /** The messages of the selected chat, validated. A row of another form, or of another chat, throws. */
  readOpenChat(jid: string): Promise<{ rows: WhatsappMessageRaw[]; start: boolean }>;
  /**
   * The messages of the selected chat, each row checked on its own: a row of another form is in `bad`. Only a
   * list of another form throws (make-source-imports-resilient D2). The caller checks that each row is of its chat.
   */
  readOpenChatItems(anchor?: string): Promise<OpenChatRead>;
  readChatList(): Promise<WhatsappPageChat[]>;
  /** The phone digits of each linked id (`<digits>@lid`) in the page's own contact table. Empty when it has none. */
  readLidPhones(): Promise<Map<string, string>>;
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
      using _request = await pacedRequest(o.pacer, o.signal);
      const result = await work();
      o.signal.throwIfAborted();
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
    // The first lease after Chrome starts has no provider document yet.
    const blank = page.url() === 'about:blank';
    const startup = providerStartup(o.signal);
    const started = Date.now();
    let attempt = 0;
    const stage = (name: string) =>
      console.info(`[whatsapp] startup stage=${name} attempt=${attempt} elapsedMs=${Date.now() - started}`);
    async function navigate() {
      stage('navigation');
      o.signal.throwIfAborted();
      try {
        await startup.navigate(page, `${origin}/`, o.loadTimeoutMs);
      } catch (error) {
        if (isAbort(error, o.signal)) throw error;
        throw new WhatsappError('whatsapp-unreachable');
      }
    }
    if (blank) await navigate();
    let onApp = false;
    try {
      onApp = new URL(page.url()).origin === new URL(origin).origin;
    } catch {
      onApp = false;
    }

    if (!onApp) throw new BrowserNeedsUpdateError('whatsapp.origin', 'account');
    let deadline = startup.until(o.loadTimeoutMs);
    // A warm lease may point at a stale document after another linked session takes over.
    // Keep the exclusive page lease. Only acquisition may replace the document.
    const recoverAfter = started + Math.min(5000, Math.floor(timeout / 3));
    stage('pairing');
    while (true) {
      o.signal.throwIfAborted();
      const current = await state();
      if (current === 'pairing') throw new BrowserSignInNeededError();
      if (current === 'paired') break;
      if (context === 'acquisition' && !blank && attempt === 0 && Date.now() >= recoverAfter) {
        if (new URL(page.url()).origin !== new URL(origin).origin)
          throw new BrowserNeedsUpdateError('whatsapp.origin', 'account');
        attempt++;
        await navigate();
        if (new URL(page.url()).origin !== new URL(origin).origin)
          throw new BrowserNeedsUpdateError('whatsapp.origin', 'account');
        deadline = startup.until(o.loadTimeoutMs);
        stage('pairing');
        continue;
      }
      if (Date.now() >= deadline) throw new WhatsappError('whatsapp-unreachable');
      await delay(Math.min(100, Math.max(1, deadline - Date.now())));
    }
    // Only the owned test server serves its own synthetic runtime. Never inject
    // the live bundle there. The production installer pins the real origin.
    if (
      process.env.BRIEF_WHATSAPP_FIXTURE === '1' &&
      /^http:\/\/web\.whatsapp\.localhost:\d+$/.test(origin) &&
      o.origins.siteDataDomains.includes('whatsapp.localhost')
    ) {
      const number = await page.evaluate(
        () =>
          (
            globalThis as unknown as {
              WPP?: { conn: { getMyUserWid(): { user: string } } };
            }
          ).WPP?.conn.getMyUserWid().user,
      );
      if (number !== ownDigits) throw new BrowserNeedsUpdateError('whatsapp.origin', 'account');
      return;
    }
    stage('runtime');
    await installWaJs(page, ownDigits, o.signal, startup.remaining(timeout));
    stage('ready');
  }
  let selected = '';
  async function openChat(jid: string): Promise<void> {
    selected = jid.replace(/@s\.whatsapp\.net$/, '@c.us');
  }
  async function messages(anchor?: string) {
    if (!selected) throw new BrowserNeedsUpdateError('whatsapp.open-chat');
    return page
      .evaluate(readWaJs, {
        mode: 'messages' as const,
        own: ownDigits,
        jid: selected,
        composer: context === 'composer',
        ...(anchor ? { anchor } : {}),
      })
      .catch(() => {
        throw new BrowserNeedsUpdateError('whatsapp.open-chat');
      });
  }
  async function readChatList(): Promise<WhatsappPageChat[]> {
    const raw = await page
      .evaluate(readWaJs, { mode: 'list' as const, own: ownDigits, limit: o.maxListRows ?? 5000 })
      .catch(() => null);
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
        unreadCount: row.unreadCount,
        ...(row.readBoundary && row.readBoundaryAt !== null
          ? { readBoundary: { msgId: row.readBoundary, at: row.readBoundaryAt } }
          : {}),
        coveredIncomingIds: row.coveredIncomingIds,
        ...(row.self ? { self: true } : {}),
        ...(typeof row.mute === 'number' ? { mute: row.mute } : {}),
        ...(row.stars ? { stars: row.stars.map((s) => ({ msgId: s.id, starred: s.star })) } : {}),
      };
    });
  }

  async function readOpenChat(jid: string) {
    const raw = await messages();
    const read = parseShape(messageListShape, raw, 'whatsapp.messages');
    const pageJid = jid.endsWith('@s.whatsapp.net') ? `${jid.slice(0, -'@s.whatsapp.net'.length)}@c.us` : jid;
    for (const row of read.rows)
      if (parseDataId(row.dataId)?.chat !== pageJid) throw new BrowserNeedsUpdateError('whatsapp.message');
    return { rows: read.rows, start: read.start };
  }

  async function readOpenChatItems(anchor?: string): Promise<OpenChatRead> {
    const raw = await messages(anchor);
    const read = parseItems(
      { frame: messageListFrame, items: (frame) => frame.rows, item: messageRowShape, key: rawMessageKey },
      raw,
      'whatsapp.messages',
    );
    const raws = read.frame.rows as unknown[];
    return {
      rows: read.items,
      start: read.frame.start,
      partial: read.frame.partial === true,
      bad: read.bad.map((entry) => ({ ...entry, digest: digestOf(raws[entry.index]) })),
    };
  }

  async function readLidPhones() {
    const raw = await page
      .evaluate(readWaJs, { mode: 'phones' as const, own: ownDigits, limit: LID_PHONES_MAX })
      .catch(() => []);
    return new Map(parseShape(lidPhonesShape, raw, 'whatsapp.contacts'));
  }
  return { page, o, run, ensureApp, openChat, readOpenChat, readOpenChatItems, readChatList, readLidPhones };
}

function chatNotOpened(error: unknown): string | null {
  return error instanceof BrowserNeedsUpdateError && error.where === 'whatsapp.open-chat' ? error.where : null;
}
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
  if (raw.evidence === 'incomplete') throw unreadableMessage(chat, id.id);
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
    evidence: raw.evidence,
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
    edited_ts: raw.edited ? (raw.editTime ? Math.floor(raw.editTime / 1000) : pre.ts) : 0,
    is_poll: 0,
    album_key: media ? (raw.album ?? null) : null,
    hd_of_key: media ? (raw.hdOf ?? null) : null,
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
  invalidated?: Set<string>;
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
  const wa = traceReadClient('whatsapp', createWhatsappPage(page, o, 'acquisition'));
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
    if (o.fresh) {
      entry.pendingAck = false;
      entry.historyPartial = read.partial === true;
    }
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
      o.tally.failed('message', error.code, key);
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
      const identity = parseDataId(raw.dataId);
      if (identity) {
        if (raw.historyNotice && raw.ts && !raw.pending && !entry.deleted.has(identity.id))
          (entry.notices ??= new Map()).set(identity.id, { ts: raw.ts, fromMe: identity.fromMe });
        else entry.notices?.delete(identity.id);
      }
      const msgId = row?.msg_id ?? deleted ?? identity?.id;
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
      if (!row || entry.deleted.has(row.msg_id)) return;
      const previous = entry.rows.get(row.msg_id);
      if (previous && previous.edited_ts > row.edited_ts) return;
      (entry.keys ??= new Map()).set(row.msg_id, raw.dataId);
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
    const started = Date.now();
    const prefix = `[whatsapp] sync wa-js=${WA_JS_VERSION}`;
    console.info(`${prefix} status=starting`);
    let status = 'failed';
    let unread = 'unread=unavailable';
    try {
      const result = await syncWithLease(s, (sample) => {
        if (!Array.isArray(sample) || sample.length !== 6 || !sample.every((n) => Number.isSafeInteger(n) && n >= 0))
          return;
        const [chats, messages, nextChats, nextMessages, decreased, missing] = sample;
        unread = `unreadChats=${chats}->${nextChats} unreadMessages=${messages}->${nextMessages} decreased=${decreased} missing=${missing}`;
      });
      status = 'ready';
      return result;
    } catch (error) {
      if (o.signal.aborted) status = 'cancelled';
      else if (error instanceof BrowserSignInNeededError) status = 'sign-in';
      else if (error instanceof BrowserNeedsUpdateError)
        status = /^whatsapp\.(origin|app|version|runtime|install|events)$/.test(error.where)
          ? error.where.slice(9)
          : 'incompatible';
      throw error;
    } finally {
      console.info(`${prefix} status=${status} durationMs=${Date.now() - started} ${unread}`);
    }
  }

  async function syncWithLease(s: WhatsappSyncOptions, report: (sample: unknown) => void): Promise<WhatsappSyncResult> {
    await wa.run('pairing-state', () => wa.ensureApp());
    const lease = randomUUID();
    const own = bareJid(o.ownJid).split('@')[0]!;
    await page.evaluate(readWaJs, { mode: 'begin' as const, lease, own }).catch(() => {
      throw new BrowserNeedsUpdateError('whatsapp.events', 'account');
    });
    try {
      return await readBatch(s);
    } finally {
      const end = await page.evaluate(readWaJs, { mode: 'end' as const, lease, own }).catch(() => null);
      const changes = end && typeof end === 'object' && 'changes' in end ? end.changes : null;
      if (end && typeof end === 'object' && 'unread' in end) report(end.unread);
      if (Array.isArray(changes)) {
        for (const jid of changes)
          if (typeof jid === 'string' && listed.has(recordJid(jid))) {
            (page_.invalidated ??= new Set()).add(recordJid(jid));
            const chat = listed.get(recordJid(jid))!;
            delete chat.readBoundary;
            delete chat.coveredIncomingIds;
          }
      } else {
        page_.invalidated = new Set(listed.keys());
        for (const chat of listed.values()) {
          delete chat.readBoundary;
          delete chat.coveredIncomingIds;
        }
      }
    }
  }
  async function readBatch(s: WhatsappSyncOptions): Promise<WhatsappSyncResult> {
    console.info('[whatsapp] sync stage=chat-list');
    const chats = await wa.run('chat-list', () => wa.readChatList());
    noteAuthenticatedRead();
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
    // A chat that this worker read with the same mark and whose mark is not committed yet (a check that gave the page
    // to another source and runs again) is not opened again: the import takes what was read.
    const revisit = new Map([...(page_.invalidated ?? []), ...(s.revisit ?? [])].map((jid, index) => [jid, index]));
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
      if (!entry || entry.failed || entry.pendingAck || entry.historyPartial || entry.chat.mark !== c.mark) return null;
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
          (revisit.has(c.jid) ||
            (inWindow.has(c.jid) &&
              (s.marks?.get(c.jid) !== c.mark ||
                held.get(c.jid)?.pendingAck === true ||
                held.get(c.jid)?.historyPartial === true) &&
              !readNow(c))) &&
          (s.open?.(c) ?? true),
      )
      // A chat that a reconciliation or a set-aside retry reads again goes first. A chat that did not open in this
      // worker is tried after the others, so it never holds back the rest of the walk.
      .sort(
        (a, b) =>
          Number(revisit.has(b.jid)) - Number(revisit.has(a.jid)) ||
          (missedAt.get(a.jid) ?? 0) - (missedAt.get(b.jid) ?? 0) ||
          (revisit.get(a.jid) ?? 0) - (revisit.get(b.jid) ?? 0),
      );
    const batch = due.slice(0, s.maxChats ?? 50);
    // Keep new messages moving during the one-time sweep, even in a long repair queue.
    if (batch.length > 1 && batch.every((c) => revisit.has(c.jid))) {
      const ordinary = due.find((c) => !revisit.has(c.jid));
      if (ordinary) batch[batch.length - 1] = ordinary;
    }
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
        throw new SourceItemError('whatsapp-chat-unreadable', 'chat', chat.jid);
      }
      page_.invalidated?.delete(chat.jid);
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
        console.warn(`[whatsapp] chats unavailable: ${[...missed].map(([label, n]) => `${label}=${n}`).join(' ')}`);
    }
    // A chat that did not open on its 2 tries is held as read with no message, and its set-aside entry: its import
    // commits its mark, and the set-aside retry reads it again after the wait (D6).
    for (const item of failed) {
      const chat = listed.get(item.key);
      if (!chat) continue;
      const entry = entryOf({ ...chat, readAt: now() });
      entry.chat = { ...chat, readAt: now() };
      entry.failed = item;
      entry.historyPartial = true;
      held.set(chat.jid, entry);
    }
    // A second list read fences arrivals and count changes during the acquired page.
    const after = await wa.run('chat-list', () => wa.readChatList());
    const stable = new Set(stableReadBoundaries(chats, after).map((chat) => chat.jid));
    for (const chat of listed.values()) {
      if (stable.has(chat.jid)) continue;
      delete chat.readBoundary;
      delete chat.coveredIncomingIds;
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
      historyNotices: (chatJid) => [...(entry(chatJid)?.notices ?? [])].map(([id, n]) => ({ id, ...n })),
      chatMessages: (chatJid) => [...(entry(chatJid)?.rows.values() ?? [])].sort((a, b) => a.ts - b.ts),
      dueLeft: () => (page_.due && page_.due.opened > 0 ? page_.due.left : 0),
      pageChats: () =>
        [...listed.values()].map((c) => {
          const entry = held.get(c.jid);
          return entry === undefined
            ? c
            : {
                ...c,
                mark: entry.chat.mark,
                readAt: entry.chat.readAt,
                ...(entry.historyPartial ? { historyPartial: true } : {}),
                ...(entry.anchor ? { historyAnchor: entry.anchor } : {}),
                ...(entry.pendingAck ? { pendingAck: true } : {}),
              };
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

  async function listedChat(chatJid: string): Promise<WhatsappPageChat> {
    for (const c of await wa.readChatList()) listed.set(c.jid, c);
    const chat = listed.get(chatJid);
    if (!chat || chat.kind === 'skip') throw new WhatsappError('whatsapp-history-unavailable');
    return chat;
  }
  async function olderHistory(chatJid: string, requests: number, ro: WhatsappReadOptions = {}): Promise<HistoryResult> {
    const signal = ro.signal ?? o.signal;
    return wa.run('older-messages', async () => {
      await wa.ensureApp();
      const chat = await listedChat(chatJid);
      await wa.openChat(chat.jid, chat.name);
      // A row of another form is set aside with the chat's next import; many of them are a changed page.
      const tally = new ItemFaultTally();
      const holdChecked = (next: OpenChatRead): number => {
        const n = hold(chat, next, { fresh: false, tally });
        tally.check();
        return n;
      };

      let read = await wa.readOpenChatItems().catch((e) => {
        if (chatNotOpened(e)) throw new WhatsappError('whatsapp-history-unavailable');
        throw e;
      });
      let added = holdChecked(read);
      let sent = 0;
      const saved = ro.historyAnchor;
      let anchor =
        held.get(chatJid)?.anchor ??
        (saved && parseDataId(saved)?.chat === chat.pageJid ? saved : read.rows[0]?.dataId);
      for (; sent < requests && !read.start;) {
        signal.throwIfAborted();
        if (!anchor) return { requestsSent: sent, messagesAdded: added, stop: 'no-messages-returned' };
        try {
          read = await wa.readOpenChatItems(anchor);
        } catch (e) {
          if (chatNotOpened(e)) throw new WhatsappError('whatsapp-history-unavailable');
          throw e;
        }
        sent++;
        added += holdChecked(read);
        const next = read.rows[0]?.dataId;
        if (!next || read.partial || read.bad.length || anchor === next)
          return { requestsSent: sent, messagesAdded: added, stop: 'no-messages-returned' };
        held.get(chatJid)!.anchor = next;
        anchor = next;
      }
      return { requestsSent: sent, messagesAdded: added, ...(read.start ? { stop: 'start-of-history' as const } : {}) };
    });
  }

  async function download(
    chatJid: string,
    msgId: string,
    target: string,
    recover: boolean,
    ro: WhatsappReadOptions = {},
  ) {
    const signal = ro.signal ?? o.signal;
    signal.throwIfAborted();
    await wa.ensureApp();
    const chat = await listedChat(chatJid);
    const entry = held.get(chatJid);
    let key = entry?.keys?.get(msgId);
    if (!key) {
      await wa.openChat(chatJid, chat.name);
      key = (await wa.readOpenChatItems()).rows.find((r) => parseDataId(r.dataId)?.id === msgId && r.media)?.dataId;
    }
    if (!key || parseDataId(key)?.chat !== chat.pageJid) throw new WhatsappError('whatsapp-media-unavailable');
    const limit = o.maxMediaBytes ?? 100 * 1024 * 1024;
    const body = await page
      .evaluate(readWaJs, { mode: 'media' as const, own: bareJid(o.ownJid).split('@')[0]!, key, limit, recover })
      .catch(() => null);
    signal.throwIfAborted();
    if (body === 'over') throw new WhatsappError('whatsapp-media-over-limit');
    if (typeof body !== 'string' || !body)
      throw new WhatsappError(recover ? 'whatsapp-media-expired' : 'whatsapp-media-unavailable');
    const bytes = Buffer.from(body, 'base64');
    if (bytes.length > limit) throw new WhatsappError('whatsapp-media-over-limit');
    await writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
  }
  const media: WhatsappPageMedia = {
    mediaDownload: (jid, id, target, ro) => wa.run('media-download', () => download(jid, id, target, false, ro)),
    mediaRerequest: (jid, id, target, ro) => wa.run('media-rerequest', () => download(jid, id, target, true, ro)),
  };
  return { view, sync, olderHistory, media, pageOps: wa };
}
