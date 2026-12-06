/**
 * Typed iMessage acquisition. SQLite and acknowledgment ownership live in the
 * injected driver (src/main/imessageSourceDriver.ts); this class never opens
 * the database and never reads the Address Book.
 *
 *   start ──▶ commit {phase, lower, chatAfter, chat}  (empty batch)
 *     │
 *     ▼ chats.list {limit: 100000}, ascending row id after chatAfter
 *     │   walk:    read [lower, ∞) unless last_message_at < lower
 *     │   catchup: read [tip − overlap, ∞) for chats whose last message is newer than their tip,
 *     │            [now − window, ∞) for chats with nothing stored
 *     ▼ messages.history {chat_id, start, end?, limit} ── newest first
 *     │   < limit rows ─▶ chat done, chatAfter = id
 *     │   = limit rows ─▶ hi = oldest + 1 ms (re-reads the boundary ms);
 *     │                   a hi that cannot move fails: imessage-page-stalled
 *     ▼ each page = one batch, committed with its checkpoint
 *   terminal batch: phase done (+ walkCompletedAt after a walk)
 *
 * The helper has no deletion evidence, so this connector never emits a delete
 * or a snapshot completion: absence is not deletion.
 */
import { canonical } from '../../source/fingerprint';
import type { Connector, ConnectorInitOptions } from '../types';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { mapImessageSource, validateImsgChats, validateImsgMessages, type ImsgSourceChat } from './source-mapper';
import type { ImsgClient } from './imsg-client';

export const IMESSAGE_SOURCE_STREAM = 'imessage-v1';
export const IMESSAGE_RECONCILE_STREAM = 'imessage-reconcile-v1';
const DAY = 86_400_000;
/** Messages per helper request and per committed batch. */
export const IMESSAGE_PAGE_SIZE = 500;
/**
 * Catch-up re-reads this much before each chat's newest stored message.
 * gstack-shortcut(dec-75fdacfc-f7d5-417e-a4ba-5e048e1ddee0): catch-up alone
 * misses older edits. The separate full selected-window reconciliation below
 * rewalks inactive chats in bounded resumable pages. Helper-unexposed unsends
 * and deletion by absence remain undetectable; no streaming claim is made.
 */
export const IMESSAGE_CATCHUP_OVERLAP_MS = 7 * DAY;
/** imsg returns 20 chats unless asked for more (CLAUDE.md). One call returns the lot. */
export const CHATS_LIST_LIMIT = 100_000;

export interface ImessageCheckpoint {
  version: 1 | 2;
  days: number;
  /** Walk lower bound, frozen when the walk started. */
  lower: number;
  phase: 'walk' | 'catchup' | 'done';
  /** Every chat with a row id at or below this is finished for this pass. */
  chatAfter: number;
  /** The chat being paged, with its current interval. */
  chat: { id: number; lo: number; hi: number | null } | null;
  walkCompletedAt: number | null;
  /** Frozen exclusive high watermark for a full reconciliation (version 2). */
  upper?: number;
}
export interface ImessageSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Newest committed message time per chat GUID. */
  tips(chatGuids: readonly string[]): Map<string, number>;
  /**
   * Newest committed reaction time per chat GUID. A tapback moves the helper's last message time but is stored inside
   * its target message, so catch-up's activity test counts it beside the message tip. Read once per catch-up pass.
   */
  reactionTips(): Map<string, number>;
}
export interface ImessageSourceOptions {
  client: Pick<ImsgClient<'read'>, 'request'>;
  accountId: string;
  generation: number;
  operationId: string;
  ports: ImessageSourcePorts;
  /** The Mac's region for local-format phones. */
  region: string;
  days?: number;
  signal?: AbortSignal;
  now?: () => number;
  pageSize?: number;
  overlapMs?: number;
  reconcile?: boolean;
}

function parseCheckpoint(value: JsonValue): ImessageCheckpoint | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, JsonValue>;
  const num = (x: JsonValue | undefined): x is number => typeof x === 'number' && Number.isSafeInteger(x);
  const chat = v.chat;
  const chatOk =
    chat === null ||
    (typeof chat === 'object' &&
      !Array.isArray(chat) &&
      num(chat.id) &&
      num(chat.lo) &&
      (chat.hi === null || num(chat.hi)));
  if (
    (v.version !== 1 && v.version !== 2) ||
    (v.version === 2 && !num(v.upper)) ||
    !num(v.days) ||
    !num(v.lower) ||
    !num(v.chatAfter) ||
    !chatOk ||
    !(v.walkCompletedAt === null || num(v.walkCompletedAt)) ||
    !(v.phase === 'walk' || v.phase === 'catchup' || v.phase === 'done')
  )
    return null;
  return value as unknown as ImessageCheckpoint;
}
const iso = (ms: number): string => new Date(ms).toISOString();

export class ImessageSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'imessage';
  readonly source = 'imessage' as const;
  readonly defaultContext = 'personal' as const;
  private readonly now: () => number;
  private readonly pageSize: number;
  private readonly overlapMs: number;
  constructor(private readonly options: ImessageSourceOptions) {
    this.now = options.now ?? Date.now;
    this.pageSize = options.pageSize ?? IMESSAGE_PAGE_SIZE;
    this.overlapMs = options.overlapMs ?? IMESSAGE_CATCHUP_OVERLAP_MS;
    requireSource(Number.isSafeInteger(this.pageSize) && this.pageSize > 1, 'invalid-imessage-page-size');
  }

  /** Liveness: the helper answers and can open the store (Full Disk Access). */
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
    validateImsgChats(await this.options.client.request('chats.list', { limit: 1 }));
  }

  private emit(cp: ImessageCheckpoint, mutations: SourceMutation[], terminal = false): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
      contractVersion: 1,
      source: 'imessage',
      accountId: this.options.accountId,
      streamId: this.options.reconcile ? IMESSAGE_RECONCILE_STREAM : IMESSAGE_SOURCE_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }

  /** Where this pass reads a chat from, or null when nothing in it can be new. */
  private start(
    cp: ImessageCheckpoint,
    chat: ImsgSourceChat,
    now: number,
    reactionTips: () => Map<string, number>,
  ): number | null {
    const active = (lo: number): number | null => (chat.lastMessageAt !== null && chat.lastMessageAt < lo ? null : lo);
    if (cp.phase === 'walk') return active(cp.lower);
    const tip = this.options.ports.tips([chat.guid]).get(chat.guid);
    if (tip === undefined) return active(now - cp.days * DAY);
    // Catch-up re-reads a chat only when it is active since its newest stored message or reaction (a tapback moves
    // the helper's last message time but is stored inside its target message); the overlap before the message tip
    // is where reading starts, not the activity test (stop-unchanged-source-rewrites D2). Quiet chats are the
    // reconciliation's.
    const seen = Math.max(tip, reactionTips().get(chat.guid) ?? tip);
    if (chat.lastMessageAt !== null && chat.lastMessageAt <= seen) return null;
    return tip - this.overlapMs;
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const signal = this.options.signal;
    const days = this.options.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-imessage-window');
    const now = this.now();
    let cp = parseCheckpoint(this.options.ports.progress().checkpoint);
    // A new or changed window, or an unreadable checkpoint, starts a fresh walk.
    // Narrowing deletes nothing: absence is never deletion.
    if (this.options.reconcile) {
      if (!cp || cp.version !== 2 || cp.days !== days || cp.phase === 'done')
        cp = {
          version: 2,
          days,
          lower: now - days * DAY,
          upper: now + 1,
          phase: 'walk',
          chatAfter: -1,
          chat: null,
          walkCompletedAt: null,
        };
    } else if (!cp || cp.version !== 1 || cp.days !== days)
      cp = {
        version: 1,
        days,
        lower: now - days * DAY,
        phase: 'walk',
        chatAfter: -1,
        chat: null,
        walkCompletedAt: null,
      };
    else if (cp.phase === 'done') cp = { ...cp, phase: 'catchup', chatAfter: -1, chat: null };
    let emitted = cp;
    yield this.emit(cp, []);
    const committed = (): void => {
      const saved = parseCheckpoint(this.options.ports.progress().checkpoint);
      requireSource(saved !== null && canonical(saved) === canonical(emitted), 'imessage-uncommitted-delivery');
    };
    committed();
    const chats = validateImsgChats(await this.options.client.request('chats.list', { limit: CHATS_LIST_LIMIT })).sort(
      (a, b) => a.id - b.id,
    );
    // Read at most once per pass, on the first chat that needs it. A chat's own reactions change only when this pass
    // reads that chat, after its activity test, so one read serves the whole pass.
    let reactions: Map<string, number> | undefined;
    const reactionTips = (): Map<string, number> => (reactions ??= this.options.ports.reactionTips());
    for (const chat of chats) {
      signal?.throwIfAborted();
      if (chat.id <= cp.chatAfter) continue;
      let lo: number;
      let hi: number | null;
      if (cp.chat?.id === chat.id) ({ lo, hi } = cp.chat);
      else {
        const from = this.start(cp, chat, now, reactionTips);
        if (from === null) {
          cp = { ...cp, chatAfter: chat.id, chat: null };
          continue;
        }
        lo = from;
        hi = this.options.reconcile ? cp.upper! : null;
      }
      for (;;) {
        signal?.throwIfAborted();
        committed();
        const rows = validateImsgMessages(
          await this.options.client.request('messages.history', {
            chat_id: chat.id,
            start: iso(lo),
            limit: this.pageSize,
            attachments: true,
            ...(hi === null ? {} : { end: iso(hi) }),
          }),
          chat.id,
        );
        signal?.throwIfAborted();
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i]!;
          requireSource(r.createdAt >= lo && (hi === null || r.createdAt < hi), 'imessage-out-of-range');
          requireSource(i === 0 || rows[i - 1]!.createdAt >= r.createdAt, 'imessage-unexpected-order');
        }
        const seen = new Set<string>();
        const mutations: SourceMutation[] = [];
        for (const r of rows)
          if (!seen.has(r.guid)) {
            seen.add(r.guid);
            mutations.push({ type: 'upsert', payload: mapImessageSource(r, chat, { region: this.options.region }) });
          }
        if (rows.length < this.pageSize) {
          cp = { ...cp, chatAfter: chat.id, chat: null };
          yield this.emit((emitted = cp), mutations);
          break;
        }
        // A full page: move the top down to the oldest millisecond returned and
        // re-read it, since more messages may share that millisecond.
        const next = rows[rows.length - 1]!.createdAt + 1;
        requireSource(hi === null || next < hi, 'imessage-page-stalled');
        hi = next;
        cp = { ...cp, chat: { id: chat.id, lo, hi } };
        yield this.emit((emitted = cp), mutations);
      }
    }
    signal?.throwIfAborted();
    committed();
    cp = {
      ...cp,
      phase: 'done',
      chatAfter: -1,
      chat: null,
      walkCompletedAt: cp.phase === 'walk' ? now : cp.walkCompletedAt,
    };
    yield this.emit((emitted = cp), [], true);
  }

  /** Deliberately an explicit one-shot catch-up; scheduling belongs to increment 11. */
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
