/**
 * Typed WhatsApp acquisition from one Brief-owned wacli store's message
 * mirror (add-whatsapp-source). SQLite and acknowledgment ownership live in
 * the injected driver (src/main/whatsappSourceDriver.ts); this class never
 * opens brief.db and never reads the Address Book. The helper sync that
 * fills the mirror runs before it, in the driver.
 *
 * Main stream (whatsapp-v1), one pass per check:
 *   start ──▶ commit {epoch, days, lower, afterRowid, phase}   (empty batch)
 *     ▼ rows after afterRowid, row order, 500 per page (every kind; filtered here)
 *     │   message in the window ─▶ upsert (deleted rows only if Brief holds them)
 *     │   reaction ─▶ republish its target when Brief holds it
 *     ▼ each page = one batch, committed with its checkpoint
 *   reconcile: every tombstone and every edit the store holds, against Brief's
 *              records (ports.states); purge-ledger keys use Brief's stored copy
 *   terminal batch: phase done (+ walkCompletedAt after a first walk)
 *
 * Reconcile stream (whatsapp-reconcile-v1), budgeted by the scheduler:
 *   every message in the window in (ts, rowid) order, re-mapped; unchanged
 *   ones make no revision. It catches what changes in place without a new
 *   row (a reaction row's target that was not yet imported, a renamed chat).
 *
 * Row ids belong to one store: a new store epoch or a changed window starts a
 * fresh walk that updates or confirms records by identity. Absence is never
 * deletion: this connector emits no delete mutation at all. A tombstone makes
 * a record's deleted version (D89); a record marked deleted is never re-emitted
 * with text (the repository refuses it too).
 */
import { canonical } from '../../source/fingerprint';
import type { Connector, ConnectorInitOptions } from '../types';
import {
  requireSource,
  whatsappNativeKey,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayloads,
} from '../../source/contract';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { bareJid, deletedWhatsappPayload, deletionReason, mapWhatsappMessage, rowKind } from './source-mapper';
import type { WacliMessageRow, WacliStoreReader, WacliTombstone } from './store-reader';

type Payload = SourcePayloads['whatsapp'];
export const WHATSAPP_SOURCE_STREAM = 'whatsapp-v1';
export const WHATSAPP_RECONCILE_STREAM = 'whatsapp-reconcile-v1';
export const WHATSAPP_PAGE_SIZE = 500;
const DAY = 86_400_000;

export interface WhatsappCheckpoint {
  version: 1;
  epoch: string;
  days: number;
  /** Window lower bound (ms), frozen when the walk started. */
  lower: number;
  phase: 'walk' | 'catchup' | 'done';
  afterRowid: number;
  walkCompletedAt: number | null;
}
export interface WhatsappReconcileCheckpoint {
  version: 1;
  epoch: string;
  days: number;
  lower: number;
  phase: 'walk' | 'done';
  after: { ts: number; rowid: number } | null;
}

export interface WhatsappRecordState {
  deleted: boolean;
  editedAt: number | null;
}
export interface WhatsappSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Brief's live records for these native keys. */
  states(nativeKeys: readonly string[]): Map<string, WhatsappRecordState>;
  /** Brief's stored payload of a live record (a purge-ledger deletion whose row is gone). */
  storedPayload(nativeKey: string): Payload | undefined;
}
export type WhatsappReader = Pick<
  WacliStoreReader,
  'rowsAfter' | 'windowAfter' | 'message' | 'tombstones' | 'edited' | 'reactions' | 'groupMembers' | 'contactName'
>;
export interface WhatsappSourceOptions {
  reader: WhatsappReader;
  accountId: string;
  generation: number;
  operationId: string;
  ports: WhatsappSourcePorts;
  region: string;
  /** The linked account, `<digits>@s.whatsapp.net`. */
  ownJid: string;
  ownLid?: string | null;
  /** The store's epoch; row cursors belong to one store. */
  epoch: string;
  days?: number;
  signal?: AbortSignal;
  now?: () => number;
  pageSize?: number;
  reconcile?: boolean;
}

const num = (x: JsonValue | undefined): x is number => typeof x === 'number' && Number.isSafeInteger(x);
function parseMain(value: JsonValue): WhatsappCheckpoint | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, JsonValue>;
  if (
    v.version !== 1 ||
    typeof v.epoch !== 'string' ||
    !num(v.days) ||
    !num(v.lower) ||
    !num(v.afterRowid) ||
    !(v.walkCompletedAt === null || num(v.walkCompletedAt)) ||
    !(v.phase === 'walk' || v.phase === 'catchup' || v.phase === 'done')
  )
    return null;
  return value as unknown as WhatsappCheckpoint;
}
function parseReconcile(value: JsonValue): WhatsappReconcileCheckpoint | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, JsonValue>;
  const after = v.after;
  const afterOk =
    after === null || (typeof after === 'object' && !Array.isArray(after) && num(after.ts) && num(after.rowid));
  if (
    v.version !== 1 ||
    typeof v.epoch !== 'string' ||
    !num(v.days) ||
    !num(v.lower) ||
    !afterOk ||
    !(v.phase === 'walk' || v.phase === 'done')
  )
    return null;
  return value as unknown as WhatsappReconcileCheckpoint;
}
const keyOf = (chat: string, id: string): string => whatsappNativeKey(chat, id);

/** What the store mapper reads: names, group members and a chat's reaction rows. */
export type WhatsappMapperReader = Pick<WacliStoreReader, 'reactions' | 'groupMembers' | 'contactName'>;
export interface WhatsappStoreMapContext {
  region: string;
  /** The linked account, `<digits>@s.whatsapp.net`. */
  ownJid: string;
  ownLid?: string | null;
}

/**
 * A store message row as a source payload, as a check maps it: the names WhatsApp shows, the group members and the
 * message's folded reactions. Reads are cached for the mapper's life: wacli.db does not change under one import.
 */
export class WhatsappStoreMapper {
  private readonly nameCache = new Map<string, string | null>();
  private readonly memberCache = new Map<string, string[]>();
  /** A chat's reactions grouped by target, read once per mapper. */
  private readonly reactionsByChat = new Map<string, Map<string, ReturnType<WhatsappReader['reactions']>>>();

  constructor(
    private readonly reader: WhatsappMapperReader,
    private readonly context: WhatsappStoreMapContext,
  ) {}

  /** The name WhatsApp shows the user for a person JID. */
  private name(jid: string): string | null {
    const bare = bareJid(jid);
    if (!this.nameCache.has(bare)) {
      const c = this.reader.contactName(bare);
      const pick = [c?.full_name, c?.first_name, c?.business_name, c?.push_name].find(
        (x) => typeof x === 'string' && x.trim() && x.trim() !== '-',
      );
      this.nameCache.set(bare, pick ? pick.trim() : null);
    }
    return this.nameCache.get(bare) ?? null;
  }

  private members(chatJid: string): string[] {
    let m = this.memberCache.get(chatJid);
    if (!m) {
      m = this.reader.groupMembers(chatJid);
      this.memberCache.set(chatJid, m);
    }
    return m;
  }

  map(row: WacliMessageRow): Payload | null {
    // Grouped by target, so each message looks up its own instead of scanning them all.
    let byTarget = this.reactionsByChat.get(row.chat_jid);
    if (!byTarget) {
      byTarget = new Map();
      for (const r of this.reader.reactions(row.chat_jid)) {
        const list = byTarget.get(r.reaction_to_id);
        if (list) list.push(r);
        else byTarget.set(r.reaction_to_id, [r]);
      }
      this.reactionsByChat.set(row.chat_jid, byTarget);
    }
    const reactions = byTarget.get(row.msg_id) ?? [];
    const senderName = row.from_me
      ? null
      : row.sender_name && row.sender_name !== 'me'
        ? row.sender_name.trim() || null
        : null;
    const senderJid = row.sender_jid ? bareJid(row.sender_jid) : null;
    return mapWhatsappMessage(row, {
      region: this.context.region,
      ownJid: this.context.ownJid,
      ownLid: this.context.ownLid ?? null,
      chatName: row.chat_name,
      members: row.chat_kind === 'group' ? this.members(row.chat_jid) : [],
      name: (jid) => this.name(jid) ?? (jid === senderJid ? senderName : null),
      reactions,
    });
  }
}

/**
 * One message read again from the store by its identity and mapped as a check maps it, with its folded reactions,
 * whatever its age (add-emoji-reactions-and-picker D4: a reaction's read-back names the exact message and does not
 * depend on the backfill window). Null when the store holds no message row with that identity.
 */
export function mapWhatsappStoreMessage(
  reader: WhatsappMapperReader & Pick<WacliStoreReader, 'message'>,
  chatJid: string,
  msgId: string,
  context: WhatsappStoreMapContext,
): Payload | null {
  const row = reader.message(chatJid, msgId);
  if (!row || rowKind(row) !== 'message') return null;
  return new WhatsappStoreMapper(reader, context).map(row);
}

export class WhatsappSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'whatsapp';
  readonly source = 'whatsapp' as const;
  readonly defaultContext = 'personal' as const;
  private readonly now: () => number;
  private readonly pageSize: number;
  private readonly mapper: WhatsappStoreMapper;

  constructor(private readonly options: WhatsappSourceOptions) {
    this.now = options.now ?? Date.now;
    this.pageSize = options.pageSize ?? WHATSAPP_PAGE_SIZE;
    requireSource(Number.isSafeInteger(this.pageSize) && this.pageSize > 1, 'invalid-whatsapp-page-size');
    this.mapper = new WhatsappStoreMapper(options.reader, {
      region: options.region,
      ownJid: options.ownJid,
      ownLid: options.ownLid ?? null,
    });
  }

  /** The store was opened and its schema verified by the driver before this runs. */
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    this.options.signal?.throwIfAborted();
  }

  private emit(
    checkpoint: WhatsappCheckpoint | WhatsappReconcileCheckpoint,
    mutations: SourceMutation[],
    terminal = false,
  ): SourceEnvelope {
    const { sequence } = this.options.ports.progress();
    return {
      contractVersion: 1,
      source: 'whatsapp',
      accountId: this.options.accountId,
      streamId: this.options.reconcile ? WHATSAPP_RECONCILE_STREAM : WHATSAPP_SOURCE_STREAM,
      ingestionOperationId: this.options.operationId,
      generation: this.options.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(checkpoint) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }

  private committed(emitted: unknown): void {
    const saved = this.options.ports.progress().checkpoint;
    requireSource(canonical(saved) === canonical(emitted), 'whatsapp-uncommitted-delivery');
  }

  /**
   * One page of store rows as mutations: in-window messages (a deleted one only
   * when Brief holds it, never text for one Brief holds deleted) and the
   * targets of reactions Brief holds.
   */
  private mutationsFor(rows: readonly WacliMessageRow[], lowerMs: number): SourceMutation[] {
    const messages: WacliMessageRow[] = [];
    const targets = new Map<string, { chat: string; id: string }>();
    for (const row of rows) {
      const kind = rowKind(row);
      if (kind === 'message' && row.ts * 1000 >= lowerMs) messages.push(row);
      else if (kind === 'reaction' && row.reaction_to_id)
        targets.set(keyOf(row.chat_jid, row.reaction_to_id), { chat: row.chat_jid, id: row.reaction_to_id });
    }
    const keys = [...messages.map((r) => keyOf(r.chat_jid, r.msg_id)), ...targets.keys()];
    const states = keys.length ? this.options.ports.states(keys) : new Map<string, WhatsappRecordState>();
    const out = new Map<string, Payload>();
    for (const row of messages) {
      const key = keyOf(row.chat_jid, row.msg_id);
      const held = states.get(key);
      if (held?.deleted) continue;
      if (row.deleted_at !== null && !held) continue;
      const payload = this.mapper.map(row);
      if (payload) out.set(key, payload);
    }
    for (const [key, t] of targets) {
      if (out.has(key)) continue;
      const held = states.get(key);
      if (!held || held.deleted) continue;
      const row = this.options.reader.message(t.chat, t.id);
      if (!row || row.ts * 1000 < lowerMs) continue;
      const payload = this.mapper.map(row);
      if (payload) out.set(key, payload);
    }
    return [...out.values()].map((payload): SourceMutation => ({ type: 'upsert', payload }));
  }

  /** Every tombstone and edit the store holds, as mutations for the records Brief holds. */
  private reconcileMutations(lowerMs: number): SourceMutation[] {
    const tombstones = this.options.reader.tombstones();
    const edited = this.options.reader.edited();
    const byKey = new Map<string, WacliTombstone>();
    for (const t of tombstones) byKey.set(keyOf(t.chat_jid, t.msg_id), t);
    const editKeys = edited.map((e) => keyOf(e.chat_jid, e.msg_id));
    const states = this.options.ports.states([...byKey.keys(), ...editKeys]);
    const out = new Map<string, Payload>();
    for (const [key, t] of byKey) {
      const held = states.get(key);
      if (!held || held.deleted) continue;
      const deleted = { at: t.deleted_at * 1000, reason: deletionReason(t.deletion_reason) };
      const row = this.options.reader.message(t.chat_jid, t.msg_id);
      const mapped = row && row.deleted_at !== null ? this.mapper.map(row) : null;
      if (mapped) {
        out.set(key, mapped);
        continue;
      }
      // The purge ledger outlives the row: make the deleted version from Brief's own copy.
      const stored = this.options.ports.storedPayload(key);
      if (stored) out.set(key, deletedWhatsappPayload(stored, deleted));
    }
    edited.forEach((e, i) => {
      const key = editKeys[i]!;
      const held = states.get(key);
      if (!held || held.deleted || out.has(key) || held.editedAt === e.edited_ts * 1000) return;
      const row = this.options.reader.message(e.chat_jid, e.msg_id);
      if (!row || row.ts * 1000 < lowerMs) return;
      const payload = this.mapper.map(row);
      if (payload) out.set(key, payload);
    });
    return [...out.values()].map((payload): SourceMutation => ({ type: 'upsert', payload }));
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const days = this.options.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-whatsapp-window');
    if (this.options.reconcile) {
      yield* this.reconcile(days);
      return;
    }
    const signal = this.options.signal;
    const now = this.now();
    let cp = parseMain(this.options.ports.progress().checkpoint);
    // A new store, a changed window or an unreadable checkpoint starts a fresh walk.
    if (!cp || cp.epoch !== this.options.epoch || cp.days !== days)
      cp = {
        version: 1,
        epoch: this.options.epoch,
        days,
        lower: now - days * DAY,
        phase: 'walk',
        afterRowid: 0,
        walkCompletedAt: null,
      };
    else if (cp.phase === 'done') cp = { ...cp, phase: 'catchup' };
    let emitted: WhatsappCheckpoint = cp;
    yield this.emit(cp, []);
    this.committed(emitted);
    for (;;) {
      signal?.throwIfAborted();
      const rows = this.options.reader.rowsAfter(cp.afterRowid, this.pageSize);
      if (!rows.length) break;
      const mutations = this.mutationsFor(rows, cp.lower);
      cp = { ...cp, afterRowid: rows[rows.length - 1]!.rowid };
      yield this.emit((emitted = cp), mutations);
      this.committed(emitted);
      if (rows.length < this.pageSize) break;
    }
    signal?.throwIfAborted();
    const reconciled = this.reconcileMutations(cp.lower);
    for (let i = 0; i < reconciled.length; i += this.pageSize) {
      yield this.emit((emitted = cp), reconciled.slice(i, i + this.pageSize));
      this.committed(emitted);
    }
    signal?.throwIfAborted();
    cp = { ...cp, phase: 'done', walkCompletedAt: cp.phase === 'walk' ? now : cp.walkCompletedAt };
    yield this.emit((emitted = cp), [], true);
  }

  private async *reconcile(days: number): AsyncIterable<SourceEnvelope> {
    const signal = this.options.signal;
    const now = this.now();
    let cp = parseReconcile(this.options.ports.progress().checkpoint);
    if (!cp || cp.epoch !== this.options.epoch || cp.days !== days || cp.phase === 'done')
      cp = { version: 1, epoch: this.options.epoch, days, lower: now - days * DAY, phase: 'walk', after: null };
    let emitted: WhatsappReconcileCheckpoint = cp;
    yield this.emit(cp, []);
    this.committed(emitted);
    const lowerSec = Math.floor(cp.lower / 1000);
    for (;;) {
      signal?.throwIfAborted();
      const rows = this.options.reader.windowAfter(lowerSec, cp.after, this.pageSize);
      if (!rows.length) break;
      const mutations = this.mutationsFor(rows, cp.lower);
      const last = rows[rows.length - 1]!;
      cp = { ...cp, after: { ts: last.ts, rowid: last.rowid } };
      yield this.emit((emitted = cp), mutations);
      this.committed(emitted);
      if (rows.length < this.pageSize) break;
    }
    signal?.throwIfAborted();
    cp = { ...cp, phase: 'done' };
    yield this.emit((emitted = cp), [], true);
  }

  async *watch(): AsyncIterable<SourceEnvelope> {
    yield* this.backfill();
  }
}
