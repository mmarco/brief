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
 * The chat marks are the change point: repair and retry can also revisit an unchanged chat. A chat whose batch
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

import { whatsappReadObservations } from './readObservations';

type Payload = SourcePayloads['whatsapp'];
export const WHATSAPP_WEB_STREAM = 'whatsapp-web-v1';
const DAY = 86_400_000;

export type HistoryRepairResult = 'read' | 'unread' | 'unavailable';
export interface WhatsappWebCheckpoint {
  version: 1;
  epoch: string;
  days: number;
  lower: number;
  phase: 'walk' | 'catchup' | 'done';
  /** Each chat a check read: its chat list mark, read time, and any unacknowledged outgoing message. */
  chats: Record<
    string,
    {
      mark: string;
      visited: number;
      historyPartial?: boolean;
      historyAnchor?: string;
      pendingAck?: boolean;
      bodiesChecked?: boolean;
      readObserved?: boolean;
      historyDue?: number;
      historyMissing?: number;
      historyReason?: 'unread' | 'unavailable' | 'gap';
      /**
       * The repair is the one-time album reread (messaging-polish D2 backfill). It ends when an attempt does not advance,
       * whatever `historyMissing` says: a held message that WhatsApp no longer serves (deleted for me) never returns.
       */
      albumReread?: true;
    }
  >;
  walkCompletedAt: number | null;
  /**
   * The one-time album reread is scheduled (messaging-polish D2 backfill). A new walk starts with it set: it reads every
   * chat with the album links.
   */
  albumLinks?: true;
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
    !(v.albumLinks === undefined || v.albumLinks === true) ||
    chats === null ||
    typeof chats !== 'object' ||
    Array.isArray(chats)
  )
    return null;
  for (const entry of Object.values(chats)) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return null;
    if (typeof entry.mark !== 'string' || !num(entry.visited)) return null;
    if (entry.bodiesChecked !== undefined && typeof entry.bodiesChecked !== 'boolean') return null;
    if (entry.readObserved !== undefined && typeof entry.readObserved !== 'boolean') return null;
    if (entry.historyMissing !== undefined && (!num(entry.historyMissing) || Number(entry.historyMissing) < 1))
      return null;
    if (entry.historyDue !== undefined && (!num(entry.historyDue) || Number(entry.historyDue) < 0)) return null;
    if (
      entry.historyReason !== undefined &&
      entry.historyReason !== 'unread' &&
      entry.historyReason !== 'unavailable' &&
      entry.historyReason !== 'gap'
    )
      return null;
    if (entry.historyPartial !== undefined && typeof entry.historyPartial !== 'boolean') return null;
    if (
      entry.historyAnchor !== undefined &&
      (typeof entry.historyAnchor !== 'string' || entry.historyAnchor.length > 300)
    )
      return null;
    if (entry.pendingAck !== undefined && typeof entry.pendingAck !== 'boolean') return null;
    if (entry.albumReread !== undefined && entry.albumReread !== true) return null;
  }
  return value as unknown as WhatsappWebCheckpoint;
}

export interface WhatsappWebOptions {
  view: WhatsappSourceView;
  accountId: string;
  generation: number;
  operationId: string;
  ports: WhatsappSourcePorts & {
    directReplays?(chat: string, fresh: readonly Payload[]): ReadonlySet<string>;
    /** Does any existing eligible message still lack a current observation? */
    repairGap?(chat: string, lower: number, keys: readonly string[]): { missing: number; recovered: number };
    /**
     * The chats with a held photo or video in the window and no album link, each with its count of held messages in the
     * window (messaging-polish D2 backfill).
     */
    albumRepairChats?(lower: number): ReadonlyMap<string, number>;
    /** The keys of the account's set-aside items of 1 kind, due or not. */
    setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
  };
  historyAttempts?: ReadonlyMap<string, HistoryRepairResult>;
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
  private readonly uncertain = new Set<string>();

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
    chatReads: Array<{ nativeKey: string; read: boolean; observedAt: number }> = [],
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
      ...(chatReads.length ? { chatReads } : {}),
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
    const failures = [
      ...(view.setAside?.(chatJid) ?? []),
      ...Array.from(this.uncertain, (key): SetAsideItem => ({
        kind: 'message',
        key,
        containerKey: chatJid,
        code: WHATSAPP_MESSAGE_UNREADABLE,
      })),
    ];
    const items = failures.filter((item) => item.kind === 'chat' || !before.has(item.key) || due.has(item.key));
    // The chat did not open: nothing of it was read, so nothing of it is restored.
    if (items.some((item) => item.kind === 'chat')) return { setAside: items, restored: [] };
    const restored: ChatSetAside['restored'] = held.chats.has(chatJid) ? [{ kind: 'chat', key: chatJid }] : [];
    const again = new Set(failures.map((item) => item.key));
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
    this.uncertain.clear();
    const aside = new Set(view.setAside?.(chatJid).map((item) => item.key));
    for (const row of rows) {
      const key = whatsappNativeKey(row.chat_jid, row.msg_id);
      const state = states.get(key);
      if (state?.deleted || aside.has(key)) continue;
      const payload = this.mapper.map(row);
      if (!payload) continue;
      // Without a distinct edit time the page can replay an older edit with the same
      // original message timestamp. A failed import has no text to protect.
      const tied =
        state?.editedAt != null && payload.editedAt === state.editedAt
          ? this.options.ports.storedPayload(key)
          : undefined;
      const uncertainCaption =
        state &&
        payload.bodyStatus === 'source-empty' &&
        !(row.edited && row.evidence === 'empty-caption') &&
        this.options.ports.storedPayload(key)?.bodyStatus === 'ok';
      if (
        payload.bodyStatus === 'failed' ||
        uncertainCaption ||
        (tied && tied.bodyStatus !== 'failed' && tied.body !== payload.body) ||
        (state?.editedAt != null && (!payload.editedAt || payload.editedAt < state.editedAt))
      ) {
        this.uncertain.add(key);
        continue;
      }
      out.set(key, payload);
    }
    for (const notice of view.historyNotices?.(chatJid) ?? []) {
      const key = whatsappNativeKey(chatJid, notice.id);
      if (notice.ts * 1000 < lowerMs || out.has(key) || aside.has(key)) continue;
      const stored = this.options.ports.storedPayload(key);
      if (
        stored?.bodyStatus === 'failed' &&
        !stored.deleted &&
        !stored.body &&
        !stored.attachments.length &&
        stored.timestamp === notice.ts * 1000 &&
        stored.direction === (notice.fromMe ? 'outgoing' : 'incoming')
      )
        out.set(key, { ...stored, bodyStatus: 'source-empty' });
    }
    for (const t of markers) {
      const key = whatsappNativeKey(t.chat_jid, t.msg_id);
      const held = states.get(key);
      // Only a message that Brief holds gets a deleted version; a marker never invents a record.
      if (!held || held.deleted) continue;
      const stored = this.options.ports.storedPayload(key);
      this.uncertain.delete(key);
      if (stored)
        out.set(
          key,
          deletedWhatsappPayload(stored, { at: t.deleted_at * 1000, reason: deletionReason(t.deletion_reason) }),
        );
    }
    const fresh = [...out.values()].filter((p) => !states.has(p.nativeKey));
    const replays = this.options.ports.directReplays?.(chatJid, fresh);
    for (const key of replays ?? []) out.delete(key);
    return [...out.values()].map((payload): SourceMutation => ({ type: 'upsert', payload }));
  }

  /**
   * The one-time album reread (messaging-polish D2 backfill). Each chat that a check read before and that holds a photo
   * or video without an album link becomes due for the existing history repair, from its newest message: the repair
   * reads the chat's history again, read-only, and the import adds the links. The repair ends when its reads observe
   * every held message of the window, or when an attempt does not advance (`albumReread`). The first batch commits the
   * marker, so this runs once per walk.
   */
  private scheduleAlbumRereads(cp: WhatsappWebCheckpoint, now: number): WhatsappWebCheckpoint {
    const due = this.options.ports.albumRepairChats?.(cp.lower);
    if (!due) return cp;
    const chats = { ...cp.chats };
    for (const [jid, held] of due) {
      const entry = chats[jid];
      // A chat that no check read yet gets the links when the walk reads it.
      if (!entry) continue;
      // Without the anchor of an earlier walk, the repair starts again at the newest message.
      const { historyAnchor: _anchor, ...rest } = entry;
      chats[jid] = {
        ...rest,
        historyDue: now,
        historyMissing: Math.max(1, held),
        historyReason: 'gap',
        albumReread: true,
      };
    }
    return { ...cp, chats, albumLinks: true };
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
        albumLinks: true,
      };
    else if (cp.phase === 'done') cp = { ...cp, phase: 'catchup' };
    if (cp.albumLinks !== true) cp = this.scheduleAlbumRereads(cp, now);
    // A failed open has no chat batch. Only that outcome can be committed here.
    // A successful read must wait for its content batch, including after a yield.
    for (const [chat, result] of this.options.historyAttempts ?? []) {
      const progress = cp.chats[chat];
      if (progress?.albumReread && result !== 'read') {
        // A failed album reread does not advance: the reread ends and the chat returns to its normal sync.
        delete progress.historyDue;
        delete progress.historyMissing;
        delete progress.historyReason;
        delete progress.albumReread;
      } else if (progress?.historyDue !== undefined && result !== 'read') {
        progress.historyDue = now + DAY;
        progress.historyReason = result;
      }
    }
    let emitted = cp;
    // A due set-aside chat that the chat list no longer has leaves the list: absence is never evidence of anything.
    const gone = (this.options.gone ?? []).map((key) => ({ kind: 'chat' as const, key }));
    const chats = this.options.view.pageChats();
    // WhatsApp includes its unread count in the content mark. A read can change the mark
    // even when no content page is due. Commit exact observations for held IDs independently.
    const progress = cp.chats;
    const quiet = chats.flatMap((chat) => {
      const prior = progress[chat.jid];
      if (!prior || (chat.readAt !== undefined && prior.visited !== chat.readAt)) return [];
      return whatsappReadObservations(chat, now);
    });
    yield this.emit(cp, [], false, { setAside: [], restored: gone }, quiet.slice(0, 250));
    this.committed(emitted);
    const held = this.heldSetAside();
    for (let offset = 250; offset < quiet.length; offset += 250) {
      signal?.throwIfAborted();
      yield this.emit(cp, [], false, { setAside: [], restored: [] }, quiet.slice(offset, offset + 250));
      this.committed(cp);
    }
    for (const chat of chats) {
      signal?.throwIfAborted();
      if (chat.kind === 'skip' || chat.readAt === undefined) continue;
      if (
        cp.chats[chat.jid]?.visited === chat.readAt &&
        (cp.chats[chat.jid]?.pendingAck === true) === (chat.pendingAck === true)
      )
        continue;
      const mutations = this.mutationsFor(chat.jid, cp.lower);
      const previous: WhatsappWebCheckpoint['chats'][string] | undefined = cp.chats[chat.jid];
      const attempt = this.options.historyAttempts?.get(chat.jid);
      const attempted = attempt === 'read';
      const check: boolean = !previous?.bodiesChecked || previous.historyDue !== undefined || attempted;
      const gap: { missing: number; recovered: number } | undefined = !check
        ? undefined
        : this.options.ports.repairGap?.(
            chat.jid,
            cp.lower,
            mutations.flatMap((m) => (m.type === 'upsert' ? [m.payload.nativeKey] : [])),
          );
      // Rotate a productive read to the back of the queue. Back off only a stalled read.
      const advanced: boolean = !!gap && (gap.recovered > 0 || gap.missing < (previous?.historyMissing ?? 0));
      const historyDue: number = attempted ? (advanced ? now : now + DAY) : (previous?.historyDue ?? now);
      // The album reread ends at its first attempt that does not advance; a normal gap keeps its daily backoff.
      const albumReread: boolean = previous?.albumReread === true && !(attempted && !advanced);
      cp = {
        ...cp,
        chats: {
          ...cp.chats,
          [chat.jid]: {
            bodiesChecked: true,
            ...(gap?.missing && (albumReread || previous?.albumReread !== true)
              ? {
                  historyDue,
                  historyMissing: gap.missing,
                  historyReason: attempted ? ('gap' as const) : (previous?.historyReason ?? ('gap' as const)),
                  ...(albumReread ? { albumReread: true as const } : {}),
                }
              : {}),
            ...(chat.historyAnchor || previous?.historyAnchor
              ? { historyAnchor: chat.historyAnchor ?? previous!.historyAnchor! }
              : {}),
            ...(chat.historyPartial ? { historyPartial: true } : {}),
            mark: chat.mark,
            visited: chat.readAt,
            ...(chat.pendingAck ? { pendingAck: true } : {}),
          },
        },
      };
      yield this.emit(
        (emitted = cp),
        mutations,
        false,
        this.setAsideFor(chat.jid, held),
        whatsappReadObservations(chat, now),
      );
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
