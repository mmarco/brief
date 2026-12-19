import { observeSourceRead, SourceReadIncompatibleError } from '../../shared/node/sourceReadTrace';
/**
 * Typed iMessage acquisition. SQLite and acknowledgment ownership live in the
 * injected driver (src/main/imessageSourceDriver.ts); this class never opens
 * the database and never reads the Address Book.
 *
 *   start ──▶ commit {phase, lower, chatAfter, chat}  (empty batch)
 *     │
 *     ▼ chats.list {limit: 100000}, entry by entry, ascending row id after chatAfter
 *     ▼ due set-aside items first: a message by a read of its chat from the row before it,
 *     │   a chat by a read of its whole window [lower, ∞), resumable at `retry`
 *     │   walk:    read [lower, ∞) unless last_message_at < lower
 *     │   catchup: read [tip − overlap, ∞) for chats whose last message is newer than their tip,
 *     │            [now − window, ∞) for chats with nothing stored
 *     ▼ messages.history {chat_id, start, end?, limit} ── newest first, row by row
 *     │   < limit rows ─▶ chat done, chatAfter = id
 *     │   = limit rows ─▶ hi = oldest readable row + 1 ms (re-reads the boundary ms);
 *     │                   a hi that cannot move fails: imessage-page-stalled
 *     ▼ each page = one batch, committed with its checkpoint and its set-aside items
 *   terminal batch: phase done (+ walkCompletedAt after a walk)
 *
 * Item faults (make-source-imports-resilient 15.3, D6, D7). A row of another form is a set-aside `message`, and the
 * other rows of its page are stored. The cursor never passes a row that was not read: the next top is the oldest
 * readable row of the page, so a bad row after it is read again; a page whose rows come in another order may have
 * skipped rows, so nothing of it is kept and its chat is set aside. A chat that the helper does not answer for on 2
 * tries, while the helper still answers a chat list, is a set-aside `chat`. A set-aside chat records no position: its
 * retry reads its whole window, so the walk can move past it. An entry of another form in the chat list sets that chat
 * aside, and the list goes on. A list of another form fails the source.
 *
 * The helper has no deletion evidence, so this connector never emits a delete
 * or a snapshot completion: absence is not deletion.
 */
import { canonical } from '../../source/fingerprint';
import type { Connector, ConnectorInitOptions } from '../types';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
import {
  mapImessageSource,
  readImsgChats,
  readImsgMessages,
  type ImsgSourceChat,
  type ImsgSourceMessage,
} from './source-mapper';
import { ImsgRpcError, ImsgTimeoutError, type ImsgClient } from './imsg-client';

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
/** The due set-aside items that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/** The helper reads a local store: no pace between reads. */
const NO_PACE: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

export interface ImessageCheckpoint {
  version: 1 | 2;
  readBefore?: number;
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
  /** The due set-aside chat being read again from `lower`, with the top of its next page. */
  retry?: { id: number; hi: number | null } | null;
}
export interface ImessageSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Highest retained incoming row ID strictly below the cursor. */
  readTop?(before: number): number | null;
  /** Newest committed message time per chat GUID. */
  tips(chatGuids: readonly string[]): Map<string, number>;
  /**
   * Newest committed reaction time per chat GUID. A tapback moves the helper's last message time but is stored inside
   * its target message, so catch-up's activity test counts it beside the message tip. Read once per catch-up pass.
   */
  reactionTips(): Map<string, number>;
  /** The due set-aside items, at most `limit` (`setAsidePorts`). */
  dueSetAside?(limit: number, kinds?: readonly SetAsideKind[]): ReadonlyArray<SetAsideItem & { tries: number }>;
  /** The keys of the account's set-aside items of 1 kind, due or not (`setAsideKeys`). */
  setAsideKeys?(kind: SetAsideKind): ReadonlySet<string>;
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

/** The set-aside entries and restored items that travel with a batch. */
type ReadObservation = { nativeKey: string; read: boolean; observedAt: number };
interface BatchParts {
  chatReads?: ReadObservation[];
  setAside?: SetAsideItem[];
  restored?: Array<{ kind: SetAsideKind; key: string }>;
}

/** 1 row of a history page: a message, or a row that could not be read. */
type PageEntry =
  | { message: ImsgSourceMessage; bad?: undefined }
  | { message?: undefined; bad: { key: string | null; code: string; digest?: string } };

/** 1 history page of 1 chat, in the helper's order. `oldest`: the time of its oldest readable row. */
interface HistoryPage {
  entries: PageEntry[];
  oldest: number | null;
}

/** The state of 1 run: its fault tally and the set-aside keys it knows. */
interface RunState {
  tally: ItemFaultTally;
  /** The set-aside messages at the start of the run: a later read of one in good form restores it. */
  asideMessages: ReadonlySet<string>;
  /** The keys that this run set aside or restored, so that a boundary row read twice counts once. */
  done: Set<string>;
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
  const retry = v.retry;
  const retryOk =
    retry === undefined ||
    retry === null ||
    (typeof retry === 'object' && !Array.isArray(retry) && num(retry.id) && (retry.hi === null || num(retry.hi)));
  if (
    (v.version !== 1 && v.version !== 2) ||
    (v.version === 2 && !num(v.upper)) ||
    (v.readBefore !== undefined && !num(v.readBefore)) ||
    !num(v.days) ||
    !num(v.lower) ||
    !num(v.chatAfter) ||
    !chatOk ||
    !retryOk ||
    !(v.walkCompletedAt === null || num(v.walkCompletedAt)) ||
    !(v.phase === 'walk' || v.phase === 'catchup' || v.phase === 'done')
  )
    return null;
  return value as unknown as ImessageCheckpoint;
}
/** Parse only the row cursor and evidence. Ignore optional message content, outgoing rows and absent flags. */
function observedRows(value: unknown, since: number, top: number, observedAt: number): ReadObservation[] {
  requireSource(!!value && typeof value === 'object', 'imessage-invalid-row');
  const page = value as Record<string, unknown>;
  requireSource(
    Array.isArray(page.messages) && Number.isSafeInteger(page.next_rowid) && typeof page.has_more === 'boolean',
    'imessage-invalid-row',
  );
  const reads: ReadObservation[] = [];
  for (const raw of page.messages as unknown[]) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, guid, is_read, is_from_me } = raw as Record<string, unknown>;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= since || id > top) continue;
    if (is_from_me !== false || typeof guid !== 'string' || !guid.trim() || typeof is_read !== 'boolean') continue;
    reads.push({ nativeKey: guid, read: is_read, observedAt });
  }
  return reads;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * Where a set-aside message is read again: its chat, and the exclusive end of the read, the time of the readable row
 * before it in its page plus 1 ms (none: the top of the chat).
 */
function messagePlace(chatId: number, end: number | null): string {
  return `${chatId}:${end ?? ''}`;
}
function parsePlace(place: string | undefined): { chatId: number; end: number | null } | null {
  const match = /^(\d+):(\d*)$/.exec(place ?? '');
  if (!match) return null;
  const chatId = Number(match[1]);
  const end = match[2] === '' ? null : Number(match[2]);
  return Number.isSafeInteger(chatId) && (end === null || Number.isSafeInteger(end)) ? { chatId, end } : null;
}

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

  /** Liveness: the helper answers and can open the store (Full Disk Access). Only the list's own form is checked. */
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
    readImsgChats(await this.options.client.request('chats.list', { limit: 1 }));
  }

  private emit(
    cp: ImessageCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
    parts: BatchParts = {},
  ): SourceEnvelope {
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
      ...(parts.chatReads?.length ? { chatReads: parts.chatReads } : {}),
      ...(parts.setAside?.length ? { setAside: parts.setAside } : {}),
      ...(parts.restored?.length ? { restored: parts.restored } : {}),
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

  /**
   * After a deadline of 1 chat's history: the helper must still answer a chat list. If it does not, the run ends as a
   * helper outage, with the first deadline's error.
   */
  private async helperAnswers(timeout: ImsgTimeoutError): Promise<void> {
    try {
      await this.options.client.request('chats.list', { limit: 1 });
    } catch {
      throw timeout;
    }
  }

  /**
   * 1 history page of 1 chat, [lo, hi) newest first, read row by row. A row of another form, outside the range or of
   * another chat is a bad row. Readable rows in another order fail the chat: rows may have been skipped. A deadline
   * fails the chat when the helper still answers.
   */
  private async historyPage(chat: ImsgSourceChat, lo: number, hi: number | null): Promise<HistoryPage> {
    let answer: unknown;
    try {
      answer = await this.options.client.request('messages.history', {
        chat_id: chat.id,
        start: iso(lo),
        limit: this.pageSize,
        attachments: true,
        ...(hi === null ? {} : { end: iso(hi) }),
      });
    } catch (error) {
      if (!(error instanceof ImsgTimeoutError)) throw error;
      await this.helperAnswers(error);
      throw new SourceItemError('imessage-chat-unavailable', 'chat', String(chat.id));
    }
    this.options.signal?.throwIfAborted();
    const entries: PageEntry[] = [];
    let oldest: number | null = null;
    for (const read of readImsgMessages(answer, chat.id)) {
      if (!read.ok) {
        entries.push({ bad: { key: read.key, code: read.code, digest: read.digest } });
        continue;
      }
      const m = read.value;
      if (m.createdAt < lo || (hi !== null && m.createdAt >= hi)) {
        entries.push({ bad: { key: m.guid, code: 'imessage-out-of-range' } });
        continue;
      }
      if (oldest !== null && m.createdAt > oldest)
        throw new SourceItemError('imessage-chat-unreadable', 'chat', String(chat.id));
      oldest = m.createdAt;
      entries.push({ message: m });
    }
    return { entries, oldest };
  }

  /** A history page through the item guard: a page that fails twice gives the chat's set-aside entry. */
  private async guardedPage(
    chat: ImsgSourceChat,
    lo: number,
    hi: number | null,
    run: RunState,
  ): Promise<HistoryPage | SetAsideItem> {
    run.tally.read('chat');
    const signal = this.options.signal;
    const { results, setAside } = await readEach([chat], () => this.historyPage(chat, lo, hi), {
      tally: run.tally,
      pacer: NO_PACE,
      ...(signal ? { signal } : {}),
    });
    return results[0]?.value ?? setAside[0]!;
  }

  /**
   * The mutations, set-aside rows and restored messages of 1 page. A bad row's place is the readable row before it, so
   * that its retry reads 1 page. A row that is set aside already is the retry's: it is not set aside again.
   */
  private pageParts(
    chat: ImsgSourceChat,
    page: HistoryPage,
    lo: number,
    hi: number | null,
    run: RunState,
  ): {
    mutations: SourceMutation[];
    chatReads: ReadObservation[];
    setAside: SetAsideItem[];
    restored: Array<{ kind: SetAsideKind; key: string }>;
  } {
    run.tally.read('message', page.entries.length);
    const seen = new Set<string>();
    const mutations: SourceMutation[] = [];
    const chatReads: ReadObservation[] = [];
    const setAside: SetAsideItem[] = [];
    const restored: Array<{ kind: SetAsideKind; key: string }> = [];
    let before = hi;
    page.entries.forEach((entry, index) => {
      if (entry.message) {
        const m = entry.message;
        before = m.createdAt + 1;
        if (seen.has(m.guid)) return;
        seen.add(m.guid);
        if (!m.isFromMe && m.read !== undefined)
          chatReads.push({ nativeKey: m.guid, read: m.read, observedAt: this.now() });
        mutations.push({ type: 'upsert', payload: mapImessageSource(m, chat, { region: this.options.region }) });
        if (run.asideMessages.has(m.guid) && !run.done.has(m.guid)) {
          run.done.add(m.guid);
          restored.push({ kind: 'message', key: m.guid });
        }
        return;
      }
      const { key, code } = entry.bad;
      const itemKey = key ?? `page:imessage:${chat.id}:${entry.bad.digest ?? `${lo}:${hi ?? ''}:${index}`}`;
      run.tally.failed('message', code, itemKey);
      if (key !== null && (run.asideMessages.has(key) || run.done.has(key))) return;
      if (key !== null) run.done.add(key);
      setAside.push({
        kind: 'message',
        // A row with no guid: its chat and a digest of the raw row, the same at each read (review S5).
        key: itemKey,
        containerKey: messagePlace(chat.id, before),
        code,
      });
    });
    run.tally.check();
    return { mutations, chatReads, setAside, restored };
  }

  /** The top of the next page of a full page, or a failure when it cannot move down. */
  private nextTop(page: HistoryPage, hi: number | null): number {
    const next = page.oldest === null ? null : page.oldest + 1;
    if (next === null || (hi !== null && next >= hi)) throw new SourceReadIncompatibleError('imessage.historyPaging');
    observeSourceRead('imessage.historyPaging');
    return next;
  }

  /**
   * A due set-aside message, read again from the readable row before it. Gone from its chat, or its chat gone from
   * the list: it leaves the list, and nothing else changes (absence is not deletion). Still of another form: it is
   * set aside again.
   */
  private async retryMessage(
    item: SetAsideItem,
    chats: ReadonlyMap<number, ImsgSourceChat>,
    lower: number,
  ): Promise<SourceMutation | null> {
    const place = parsePlace(item.containerKey);
    const chat = place ? chats.get(place.chatId) : undefined;
    if (!place || !chat) return null;
    const page = await this.historyPage(chat, lower, place.end);
    for (const entry of page.entries) {
      if (entry.message?.guid === item.key)
        return { type: 'upsert', payload: mapImessageSource(entry.message, chat, { region: this.options.region }) };
      if (entry.bad?.key === item.key)
        throw new SourceItemError(entry.bad.code, 'message', item.key, item.containerKey);
    }
    return null;
  }

  /** Revisit four ranges per check, skipping gaps between held messages. Only a matching GUID can commit. */
  private async refreshReads(
    cp: ImessageCheckpoint,
  ): Promise<{ checkpoint: ImessageCheckpoint; chatReads: ReadObservation[] }> {
    const signal = this.options.signal;
    const chatReads: ReadObservation[] = [];
    const readTop = this.options.ports.readTop;
    if (cp.phase === 'catchup' && readTop) {
      let before = cp.readBefore ?? Number.MAX_SAFE_INTEGER;
      for (let batch = 0; batch < 4; batch++) {
        const top = readTop(batch === 0 ? Number.MAX_SAFE_INTEGER : before);
        if (top === null) {
          before = Number.MAX_SAFE_INTEGER;
          break;
        }
        const since = Math.max(0, top - 125);
        const observedAt = this.now();
        let result: unknown;
        try {
          result = await this.options.client.request('messages.after', { since_rowid: since, limit: top - since });
        } catch (error) {
          signal?.throwIfAborted();
          // A shared development bundle can still embed the earlier helper. Keep the read cursor intact.
          if (error instanceof ImsgRpcError && error.rpcCode === -32601) return { checkpoint: cp, chatReads: [] };
          throw error;
        }
        signal?.throwIfAborted();
        chatReads.push(...observedRows(result, since, top, observedAt));
        before = batch === 0 ? Math.min(before, since + 1) : since + 1;
      }
      cp = { ...cp, readBefore: before };
    }
    return { checkpoint: cp, chatReads };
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
    // The chats that a run set aside travel with the next committed batch, so that 5 dead chats in a row (an outage)
    // commit none of them, and the checkpoint stays before them.
    let pending: SetAsideItem[] = [];
    const send = (next: ImessageCheckpoint, mutations: SourceMutation[], parts: BatchParts = {}, terminal = false) => {
      const setAside = [...pending, ...(parts.setAside ?? [])];
      pending = [];
      return this.emit((emitted = next), mutations, terminal, { ...parts, setAside });
    };
    const run: RunState = {
      tally: new ItemFaultTally(),
      asideMessages: this.options.ports.setAsideKeys?.('message') ?? new Set(),
      done: new Set(),
    };
    const asideChats = this.options.ports.setAsideKeys?.('chat') ?? new Set<string>();

    // The chat list, entry by entry. An entry of another form sets its chat aside, once.
    const listed = readImsgChats(await this.options.client.request('chats.list', { limit: CHATS_LIST_LIMIT }));
    const chats = listed.flatMap((read) => (read.ok ? [read.value] : [])).sort((a, b) => a.id - b.id);
    const byId = new Map(chats.map((chat) => [chat.id, chat]));
    const badChats = new Set<string>();
    run.tally.read('chat', listed.length);
    listed.forEach((read) => {
      if (read.ok) return;
      run.tally.failed('chat', read.code, read.key ?? `page:imessage-chats:${read.digest}`);
      if (read.key !== null) badChats.add(read.key);
      if (read.key !== null && asideChats.has(read.key)) return;
      // An entry with no id: a digest of the raw entry, the same wherever the list puts it (review S5).
      pending.push({ kind: 'chat', key: read.key ?? `page:imessage-chats:${read.digest}`, code: read.code });
    });
    run.tally.check();

    // The due set-aside items, before new work (D6). Each kind is taken where it is read: the messages here, each chat
    // just before its read, so that a chat that the run's page budget does not reach keeps its turn (review S6).
    const dueMessages = this.options.ports.dueSetAside?.(SET_ASIDE_RETRIES, ['message']) ?? [];
    if (dueMessages.length) {
      signal?.throwIfAborted();
      committed();
      run.tally.read('message', dueMessages.length);
      const { results, setAside } = await readEach(dueMessages, (item) => this.retryMessage(item, byId, cp!.lower), {
        tally: run.tally,
        pacer: NO_PACE,
        ...(signal ? { signal } : {}),
      });
      for (const item of dueMessages) run.done.add(item.key);
      const mutations = results.flatMap((r) => (r.value ? [r.value] : []));
      const restored = results.map((r) => ({ kind: 'message' as const, key: r.item.key }));
      // A message whose chat did not answer sets its chat aside; the chat's retry reads the message again.
      yield send(cp, mutations, { setAside, restored });
    }
    for (let taken = dueMessages.length; taken < SET_ASIDE_RETRIES; taken++) {
      const item = this.options.ports.dueSetAside?.(1, ['chat'])[0];
      if (!item) break;
      const chat = byId.get(Number(item.key));
      if (!chat) {
        if (badChats.has(item.key)) pending.push({ kind: 'chat', key: item.key, code: 'imessage-chat-unreadable' });
        else {
          // Gone from the list: it leaves the set-aside list (absence is not deletion).
          committed();
          yield send(cp, [], { restored: [{ kind: 'chat', key: item.key }] });
        }
        continue;
      }
      let hi: number | null = cp.retry?.id === chat.id ? cp.retry.hi : null;
      for (;;) {
        signal?.throwIfAborted();
        committed();
        const page = await this.guardedPage(chat, cp.lower, hi, run);
        if (!('entries' in page)) {
          pending.push(page);
          cp = { ...cp, retry: null };
          break;
        }
        const parts = this.pageParts(chat, page, cp.lower, hi, run);
        if (page.entries.length < this.pageSize) {
          cp = { ...cp, retry: null };
          yield send(cp, parts.mutations, {
            chatReads: parts.chatReads,
            setAside: parts.setAside,
            restored: [...parts.restored, { kind: 'chat', key: item.key }],
          });
          break;
        }
        hi = this.nextTop(page, hi);
        cp = { ...cp, retry: { id: chat.id, hi } };
        yield send(cp, parts.mutations, parts);
      }
    }
    cp = { ...cp, retry: null };

    // Read at most once per pass, on the first chat that needs it. A chat's own reactions change only when this pass
    // reads that chat, after its activity test, so one read serves the whole pass.
    let reactions: Map<string, number> | undefined;
    const reactionTips = (): Map<string, number> => (reactions ??= this.options.ports.reactionTips());
    for (const chat of chats) {
      signal?.throwIfAborted();
      if (chat.id <= cp.chatAfter) continue;
      // A set-aside chat is its retry's: the retry reads its whole window.
      if (asideChats.has(String(chat.id))) {
        cp = { ...cp, chatAfter: chat.id, chat: null };
        continue;
      }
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
        const page = await this.guardedPage(chat, lo, hi, run);
        if (!('entries' in page)) {
          // The chat is set aside with no position: the walk moves past it, and its retry reads its whole window.
          pending.push(page);
          cp = { ...cp, chatAfter: chat.id, chat: null };
          break;
        }
        const parts = this.pageParts(chat, page, lo, hi, run);
        if (page.entries.length < this.pageSize) {
          cp = { ...cp, chatAfter: chat.id, chat: null };
          yield send(cp, parts.mutations, parts);
          break;
        }
        // A full page: move the top down to the oldest readable millisecond returned and re-read it, since more
        // messages may share that millisecond, and a row after it that could not be read is read again.
        hi = this.nextTop(page, hi);
        cp = { ...cp, chat: { id: chat.id, lo, hi } };
        yield send(cp, parts.mutations, parts);
      }
    }
    signal?.throwIfAborted();
    committed();
    const { checkpoint, chatReads } = await this.refreshReads(cp);
    cp = checkpoint;
    cp = {
      ...cp,
      phase: 'done',
      chatAfter: -1,
      chat: null,
      retry: null,
      walkCompletedAt: cp.phase === 'walk' ? now : cp.walkCompletedAt,
    };
    yield send(cp, [], { chatReads }, true);
  }

  /** Deliberately an explicit one-shot catch-up; scheduling belongs to increment 11. */
  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
