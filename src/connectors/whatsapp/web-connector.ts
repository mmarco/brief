/**
 * Typed WhatsApp acquisition from WhatsApp Web's rendered page (add-browser-session-sources D5, D9 step 4, task 9.3).
 * The browser source client reads the page first (`sync`); this connector imports what its view holds. SQLite and
 * acknowledgement ownership live in the driver (src/main/whatsappSourceDriver.ts).
 *
 * Stream whatsapp-web-v1, one pass per check:
 *   start ──▶ commit {epoch, days, lower, chats}             (empty batch)
 *     ▼ each chat that the check opened, chat list order: its messages in the window, the targets of their
 *     │ reactions, and a validated deletion marker for each message Brief holds ─▶ one batch, committed with the
 *     │ chat's mark (what the chat list showed) and the time of its read
 *   terminal batch: phase done (+ walkCompletedAt after a first walk)
 *
 * The chat marks are the change point: the next check opens only a chat whose mark changed. A chat whose batch
 * committed is not imported again from the same read, so a stopped check resumes with the next chat. A new store row
 * (a first sign-in on the browser path) has a new epoch and starts a new walk into the account's new generation;
 * existing records are updated or confirmed by identity, and held records of the earlier generation stay.
 *
 * Absence is never deletion: this connector emits no delete mutation. Only WhatsApp's own "This message was deleted"
 * marker makes a held record's deleted version, from Brief's stored copy. A marker for a message that Brief never
 * imported makes nothing.
 *
 * Set-aside items (make-source-imports-resilient D4, D6, D7) travel in the batch of their chat: the message rows of
 * another form of the chat's read, or the chat itself when it did not open. A set-aside message of the chat whose row
 * the read gave is restored, and one that the read did not give is set aside again, which moves its next try. A chat
 * that opened restores its own set-aside entry.
 */
import { canonical } from '../../source/fingerprint';
import type { SetAsideItem, SetAsideKind } from '../../source/itemErrors';
import type { Connector, ConnectorInitOptions } from '../types';
import {
  parseWhatsappNativeKey,
  requireSource,
  whatsappNativeKey,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayloads,
} from '../../source/contract';
import { WHATSAPP_MESSAGE_UNREADABLE } from './errors';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { deletedWhatsappPayload, deletionReason } from './source-mapper';
import { WhatsappStoreMapper, type WhatsappRecordState, type WhatsappSourcePorts } from './source-connector';
import type { WhatsappSourceView } from './source-client';

type Payload = SourcePayloads['whatsapp'];
export const WHATSAPP_WEB_STREAM = 'whatsapp-web-v1';
const DAY = 86_400_000;

export interface WhatsappWebCheckpoint {
  version: 1;
  epoch: string;
  days: number;
  lower: number;
  phase: 'walk' | 'catchup' | 'done';
  /** Each chat a check read: its chat list mark, read time, and any unacknowledged outgoing message. */
  chats: Record<string, { mark: string; visited: number; pendingAck?: boolean }>;
  walkCompletedAt: number | null;
}

const num = (x: JsonValue | undefined): x is number => typeof x === 'number' && Number.isSafeInteger(x);

export function parseWhatsappWebCheckpoint(value: JsonValue | undefined): WhatsappWebCheckpoint | null {
  if (value === null || value === undefined || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, JsonValue>;
  const chats = v.chats;
  if (
    v.version !== 1 ||
    typeof v.epoch !== 'string' ||
    !num(v.days) ||
    !num(v.lower) ||
    !(v.walkCompletedAt === null || num(v.walkCompletedAt)) ||
    !(v.phase === 'walk' || v.phase === 'catchup' || v.phase === 'done') ||
    chats === null ||
    typeof chats !== 'object' ||
    Array.isArray(chats)
  )
    return null;
  for (const entry of Object.values(chats)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    if (typeof entry.mark !== 'string' || !num(entry.visited)) return null;
    if (entry.pendingAck !== undefined && typeof entry.pendingAck !== 'boolean') return null;
  }
  return value as unknown as WhatsappWebCheckpoint;
}

export interface WhatsappWebOptions {
  view: WhatsappSourceView;
  accountId: string;
  generation: number;
  operationId: string;
  ports: WhatsappSourcePorts & {
    /** The keys of the account's set-aside items of 1 kind, due or not (`setAsideKeys`, make-source-imports-resilient). */
    setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
  };
  region: string;
  ownJid: string;
  ownLid?: string | null;
  /** The account's store row epoch: a new row starts a new walk. */
  epoch: string;
  days?: number;
  signal?: AbortSignal;
  now?: () => number;
  /** More due chats wait for a later read of this check: the pass ends without its terminal batch. */
  partial?: boolean;
  /**
   * The set-aside items that are due in this check (review S8): only a due message that a read gives again, or does not
   * give, writes 1 more try. A set-aside message that is not due keeps its wait.
   */
  due?: ReadonlySet<string>;
  /** Due set-aside chats that the chat list no longer has: they leave the list with the first batch, and nothing else. */
  gone?: readonly string[];
}

/** What the batch of 1 chat sets aside and restores. */
interface ChatSetAside {
  setAside: SetAsideItem[];
  restored: Array<{ kind: SetAsideKind; key: string }>;
}
interface HeldSetAside {
  chats: ReadonlySet<string>;
  messages: ReadonlyMap<string, readonly string[]>;
}

export class WhatsappWebConnector implements Connector<SourceEnvelope> {
  readonly id = 'whatsapp';
  readonly source = 'whatsapp' as const;
  readonly defaultContext = 'personal' as const;
  private readonly now: () => number;
  private readonly mapper: WhatsappStoreMapper;

  constructor(private readonly options: WhatsappWebOptions) {
    this.now = options.now ?? Date.now;
    this.mapper = new WhatsappStoreMapper(options.view, {
      region: options.region,
      ownJid: options.ownJid,
      ownLid: options.ownLid ?? null,
    });
  }

  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
  }

  private emit(
    checkpoint: WhatsappWebCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
    aside: ChatSetAside = { setAside: [], restored: [] },
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
      contractVersion: 1,
      source: 'whatsapp',
      accountId: this.options.accountId,
      streamId: WHATSAPP_WEB_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(checkpoint) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
      ...(aside.setAside.length ? { setAside: aside.setAside } : {}),
      ...(aside.restored.length ? { restored: aside.restored } : {}),
    };
  }

  /**
   * The set-aside entries and the restored items of 1 chat's read. `held` are the keys of the account's set-aside
   * chats and of its set-aside messages by chat.
   */
  private setAsideFor(chatJid: string, held: HeldSetAside): ChatSetAside {
    const view = this.options.view;
    const due = this.options.due ?? new Set<string>();
    const before = new Set(held.messages.get(chatJid) ?? []);
    // A message that was set aside before and that this read gives in another form again writes 1 more try only when
    // it is due: a visit of its chat before its wait ends leaves its wait as it is (review S8).
    const items = (view.setAside?.(chatJid) ?? []).filter(
      (item) => item.kind === 'chat' || !before.has(item.key) || due.has(item.key),
    );
    // The chat did not open: nothing of it was read, so nothing of it is restored.
    if (items.some((item) => item.kind === 'chat')) return { setAside: items, restored: [] };
    const restored: ChatSetAside['restored'] = held.chats.has(chatJid) ? [{ kind: 'chat', key: chatJid }] : [];
    const again = new Set((view.setAside?.(chatJid) ?? []).map((item) => item.key));
    const keys = [...before].filter((key) => !again.has(key));
    // A view that cannot tell which rows it read leaves the set-aside messages as they are.
    if (!view.restored) return { setAside: items, restored };
    const back = new Set(view.restored(chatJid, keys));
    return {
      setAside: [
        ...items,
        // A due message that this read did not give was tried: it writes 1 more try. One that is not due keeps its wait.
        ...keys
          .filter((key) => !back.has(key) && due.has(key))
          .map((key): SetAsideItem => ({
            kind: 'message',
            key,
            containerKey: chatJid,
            code: WHATSAPP_MESSAGE_UNREADABLE,
          })),
      ],
      restored: [...restored, ...[...back].map((key) => ({ kind: 'message' as const, key }))],
    };
  }

  /** The account's set-aside chats, and its set-aside messages by chat, before this pass. */
  private heldSetAside(): HeldSetAside {
    const ports = this.options.ports;
    const messages = new Map<string, string[]>();
    for (const key of ports.setAsideKeys?.('message') ?? []) {
      const parts = parseWhatsappNativeKey(key);
      if (!parts) continue;
      const list = messages.get(parts.chatJid) ?? [];
      list.push(key);
      messages.set(parts.chatJid, list);
    }
    return { chats: ports.setAsideKeys?.('chat') ?? new Set(), messages };
  }

  private committed(emitted: unknown): void {
    requireSource(
      canonical(this.options.ports.progress().checkpoint) === canonical(emitted),
      'whatsapp-uncommitted-delivery',
    );
  }

  /** One chat's read as mutations: messages in the window, and the deleted version of each held, marked message. */
  private mutationsFor(chatJid: string, lowerMs: number): SourceMutation[] {
    const view = this.options.view;
    const rows = view.chatMessages(chatJid).filter((row) => row.ts * 1000 >= lowerMs);
    const markers = view.tombstones().filter((t) => t.chat_jid === chatJid);
    const keys = [
      ...rows.map((r) => whatsappNativeKey(r.chat_jid, r.msg_id)),
      ...markers.map((t) => whatsappNativeKey(t.chat_jid, t.msg_id)),
    ];
    const states = keys.length ? this.options.ports.states(keys) : new Map<string, WhatsappRecordState>();
    const out = new Map<string, Payload>();
    for (const row of rows) {
      const key = whatsappNativeKey(row.chat_jid, row.msg_id);
      if (states.get(key)?.deleted) continue;
      const payload = this.mapper.map(row);
      if (payload) out.set(key, payload);
    }
    for (const t of markers) {
      const key = whatsappNativeKey(t.chat_jid, t.msg_id);
      const held = states.get(key);
      // Only a message that Brief holds gets a deleted version; a marker never invents a record.
      if (!held || held.deleted) continue;
      const stored = this.options.ports.storedPayload(key);
      if (stored)
        out.set(
          key,
          deletedWhatsappPayload(stored, { at: t.deleted_at * 1000, reason: deletionReason(t.deletion_reason) }),
        );
    }
    return [...out.values()].map((payload): SourceMutation => ({ type: 'upsert', payload }));
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const days = this.options.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-whatsapp-window');
    const signal = this.options.signal;
    const now = this.now();
    let cp = parseWhatsappWebCheckpoint(this.options.ports.progress().checkpoint);
    if (!cp || cp.epoch !== this.options.epoch || cp.days !== days)
      cp = {
        version: 1,
        epoch: this.options.epoch,
        days,
        lower: now - days * DAY,
        phase: 'walk',
        chats: {},
        walkCompletedAt: null,
      };
    else if (cp.phase === 'done') cp = { ...cp, phase: 'catchup' };
    let emitted = cp;
    // A due set-aside chat that the chat list no longer has leaves the list: absence is never evidence of anything.
    const gone = (this.options.gone ?? []).map((key) => ({ kind: 'chat' as const, key }));
    yield this.emit(cp, [], false, { setAside: [], restored: gone });
    this.committed(emitted);
    const held = this.heldSetAside();
    for (const chat of this.options.view.pageChats()) {
      signal?.throwIfAborted();
      if (chat.kind === 'skip' || chat.readAt === undefined) continue;
      // This read of the chat was committed by an earlier run of the same check.
      if (
        cp.chats[chat.jid]?.visited === chat.readAt &&
        (cp.chats[chat.jid]?.pendingAck === true) === (chat.pendingAck === true)
      )
        continue;
      const mutations = this.mutationsFor(chat.jid, cp.lower);
      cp = {
        ...cp,
        chats: {
          ...cp.chats,
          [chat.jid]: { mark: chat.mark, visited: chat.readAt, ...(chat.pendingAck ? { pendingAck: true } : {}) },
        },
      };
      yield this.emit((emitted = cp), mutations, false, this.setAsideFor(chat.jid, held));
      this.committed(emitted);
    }
    signal?.throwIfAborted();
    if (this.options.partial) return;
    cp = { ...cp, phase: 'done', walkCompletedAt: cp.phase === 'walk' ? now : cp.walkCompletedAt };
    yield this.emit(cp, [], true);
  }

  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
