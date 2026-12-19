/**
 * Outlook Mail acquisition through the Outlook web app (add-browser-session-sources tasks 7.2, 7.3). The web app gives
 * no change list for a folder, so each check walks each held folder's conversations from the newest (source-sync
 * "Outlook Mail walks a fixed window and catches up from the newest conversations"):
 *
 * - First walk of a folder: page by page from the newest, down to the lower bound fixed when the walk started. Each
 *   page commits with its checkpoint, so an interrupted walk resumes after its last committed page.
 * - Later checks: page by page from the newest until the folder's catch-up point, the newest conversation of the last
 *   completed pass. Only conversations with activity after that point are read. The new point is saved only after
 *   every page above it commits (D143).
 * - Lost catch-up point: the pass reaches conversations older than the point without the point's conversation. The
 *   folder is walked again within the window. The re-walk deletes nothing.
 * - Reconciliation: each check walks 1 held folder in full, in turn, so changes without new conversation activity
 *   arrive within as many checks as there are held folders.
 * - After a full walk (first walk, re-walk or reconciliation), each held message of the folder that the walk did not
 *   find is read again. Only Microsoft's `ErrorItemNotFound` deletes it (source-sync "Outlook Mail deletes only on
 *   Microsoft's proof"). Any other outcome changes nothing, and the id is read again later.
 *
 * A folder's catch-up point is kept in the folder's stored link (`outlook_mail_folders.delta_link`), with the prefix
 * `owa:`. A link without the prefix, which the earlier Graph path stored, is ignored.
 */
import { bodyDecision } from '../../source/messageBodyRecovery';
import { createHash } from 'node:crypto';
import type { Connector } from '../types';
import {
  requireSource,
  SourceContractError,
  type JsonValue,
  type SourceEnvelope,
  type SourceMutation,
} from '../../source/contract';
import { canonical } from '../../source/fingerprint';
import { SourceItemError, type SetAsideItem, type SetAsideKind } from '../../source/itemErrors';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import { failureScope } from '../../shared/web/sourceFailureCodes';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../shared/node/browser-session/errors';
import { AppPageUnavailableError } from '../../shared/node/browser-session/webApp';
import type { Pacer } from '../../shared/node/browser-session/pacing';
import { ItemFaultTally, readEach } from '../shared/itemGuard';
import type {
  OutlookFolderInput,
  OutlookFolderRole,
  OutlookFolderView,
  OutlookMailFolderRef,
} from '../../source/payloads/outlook-mail';
import { OutlookGraphError, type GraphAttachmentMeta, type GraphMessage } from './types';
import { mapOutlookMessage } from './mapper';
import { OWA_FOLDER_BATCH, type OwaConversationItem, type OutlookMailSourceClient } from './source-client';

export const OUTLOOK_MAIL_STREAM = 'outlook-mail-v1';

/** The prefix of a catch-up point in a folder's stored link. */
export const OWA_POINT_PREFIX = 'owa:';
const VERIFY_PAGE = 25;
const MAX_VERIFY_IDS = 300;
const CHECKPOINT_BUDGET = 60_000;
const READ_PARALLEL = 4;
/** Codes that end the run: the account must wait or sign in again. */
const RUN_ENDING_CODES: ReadonlySet<string> = new Set(['outlook-mail-rate-limited']);
/** The due set-aside items that 1 run reads again, as `SET_ASIDE_RETRY_LIMIT` (make-source-imports-resilient D6). */
const SET_ASIDE_RETRIES = 20;
/** The code of a conversation entry or a message of another form. */
const CONVERSATION_UNREADABLE = 'outlook-mail-conversation-unreadable';
const MESSAGE_UNREADABLE = 'outlook-mail-message-unreadable';
/**
 * The item guard's own wait before it reads an item again. Each read of the browser client already waits for the
 * account's pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** The set-aside items of a page and the items that left the list (make-source-imports-resilient D4). */
interface PageItems {
  setAside?: readonly SetAsideItem[];
  restored?: ReadonlyArray<{ kind: SetAsideKind; key: string }>;
}

export interface OwaCatchUpPoint {
  /** The conversation id. */
  c: string;
  /** Its last delivery time, in milliseconds. */
  t: number;
}

export interface OwaCheckpoint {
  bodyAfter?: string;
  readAfter?: string;
  version: 2;
  kind: 'owa';
  days: number;
  lower: number;
  phase: 'tree' | 'walk' | 'verify' | 'done';
  /** Walk every held folder in full this check, without catch-up points (a new or changed window). */
  rewalkAll: boolean;
  /** The held folder being walked; null in `walk` when the last folder is done. */
  folder: string | null;
  /** The next page of the current folder pass; null for its first page. */
  cursor: string | null;
  /** The kind of the current folder pass; null before its first page. */
  mode: 'first' | 'catchup' | 'full' | null;
  /** The newest conversation of the current folder pass. */
  top: OwaCatchUpPoint | null;
  /** The current catch-up pass has seen the conversation of the folder's point. */
  pointFound: boolean;
  /** The folder this check walks in full (reconciliation). */
  reconcile: string | null;
  /** The folder the last completed check walked in full. */
  reconciled: string | null;
  /** Folders walked in full this check, whose held messages that the walk did not find are read again. */
  verifyFolders: string[];
  verifyAfter: string;
  /** Ids whose read failed: read again this check, or the next. */
  verifyPending: string[];
  verifyLater: string[];
  /** The page that finished a folder pass carries its new catch-up point; the driver saves it after commit. */
  saved: { folderId: string; deltaLink: string } | null;
}

export interface OwaMailPorts {
  recentInbox?(after: string, lower: number): { key: string; id: string; cursor: string }[];
  storedItem?(key: string): ReturnType<typeof mapOutlookMessage> | undefined;
  bodyState?(key: string):
    | {
        body: string;
        provider_revision: string | null;
        normalized_status: string;
        message_id: string;
        revision: number;
      }
    | undefined;
  repairItems?(lower: number, after: string): Array<{ key: string; id: string; revision: number }>;
  progress(): { checkpoint: JsonValue; sequence: number };
  retained(ids: readonly string[]): Set<string>;
  retainedPage(after: string, limit: number): Array<{ id: string; nativeKey: string }>;
  applyTree(folders: readonly OutlookFolderInput[]): OutlookFolderView[];
  /** Held messages of `folderId` received at or after `lower`, by record id after `after`. */
  retainedInFolder(
    folderId: string,
    lower: number,
    after: string,
    limit: number,
  ): Array<{ id: string; nativeKey: string }>;
  /**
   * The live messages of the account by their record key, their current Outlook id or their Internet Message-ID
   * (review 14.1, finding 4). A move gives a message a new id on this path; its record keeps its first key.
   */
  heldIdentities(
    by: 'nativeKey' | 'messageId' | 'internetMessageId',
    values: readonly string[],
  ): Array<{ nativeKey: string; messageId: string; internetMessageId: string | null }>;
  /** The set-aside items whose next try is due, oldest first (`setAsidePorts`, make-source-imports-resilient D6). */
  dueSetAside?(limit: number): ReadonlyArray<SetAsideItem & { tries: number }>;
}

/** A held message whose new place this run could not prove: no verdict, it is read again later. */
class NoVerdictError extends Error {
  constructor() {
    super('outlook-mail-no-verdict');
    this.name = 'NoVerdictError';
  }
}

export interface OwaMailSourceOptions {
  client: OutlookMailSourceClient;
  accountId: string;
  address: string;
  generation: number;
  operationId: string;
  ports: OwaMailPorts;
  days?: number;
  workDomains: readonly string[];
  ownAddresses?: readonly string[];
  personalAddresses?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
}

/** The catch-up point that a stored folder link holds, or null for none (a Graph link or nothing). */
export function owaPointOf(link: string | null | undefined): OwaCatchUpPoint | null {
  if (!link?.startsWith(OWA_POINT_PREFIX)) return null;
  try {
    const value = JSON.parse(link.slice(OWA_POINT_PREFIX.length)) as Partial<OwaCatchUpPoint>;
    return typeof value.c === 'string' && value.c && typeof value.t === 'number' && Number.isFinite(value.t)
      ? { c: value.c, t: value.t }
      : null;
  } catch {
    return null;
  }
}

const strings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
const nullableString = (v: unknown): boolean => v === null || typeof v === 'string';
const point = (v: unknown): boolean =>
  v === null ||
  (typeof v === 'object' &&
    !Array.isArray(v) &&
    typeof (v as Record<string, unknown>).c === 'string' &&
    typeof (v as Record<string, unknown>).t === 'number');

function parse(value: JsonValue): OwaCheckpoint | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  // A checkpoint of the Graph path: the first check on this path starts fresh.
  if ((value as Record<string, unknown>).kind !== 'owa') return null;
  const c = value as unknown as OwaCheckpoint;
  const saved = c.saved as unknown;
  requireSource(
    c.version === 2 &&
      (c.readAfter === undefined || typeof c.readAfter === 'string') &&
      (c.bodyAfter === undefined || typeof c.bodyAfter === 'string') &&
      typeof c.days === 'number' &&
      typeof c.lower === 'number' &&
      ['tree', 'walk', 'verify', 'done'].includes(c.phase) &&
      typeof c.rewalkAll === 'boolean' &&
      nullableString(c.folder) &&
      nullableString(c.cursor) &&
      (c.mode === null || ['first', 'catchup', 'full'].includes(c.mode)) &&
      point(c.top) &&
      typeof c.pointFound === 'boolean' &&
      nullableString(c.reconcile) &&
      nullableString(c.reconciled) &&
      strings(c.verifyFolders) &&
      typeof c.verifyAfter === 'string' &&
      strings(c.verifyPending) &&
      strings(c.verifyLater) &&
      (saved === null ||
        (typeof saved === 'object' &&
          !Array.isArray(saved) &&
          typeof (saved as Record<string, unknown>).folderId === 'string' &&
          typeof (saved as Record<string, unknown>).deltaLink === 'string')),
    'invalid-outlook-mail-checkpoint',
  );
  return c;
}

/** The place of 1 page of a folder's conversation list: the folder and the offset of the page (review S5). */
function folderPageKey(folderId: string, cursor: string | null): string {
  return `outlook-mail:${folderId}:${cursor ?? '0'}`;
}

/** A digest of the checkpoint before a page: the `page:` key of an entry with no id names its page with it. */
function pageKeyOf(cp: OwaCheckpoint): string {
  return createHash('sha256').update(canonical(cp)).digest('hex').slice(0, 16);
}

const append = (list: readonly string[], ids: readonly string[]): string[] => [
  ...list.filter((id) => !ids.includes(id)),
  ...new Set(ids),
];

export class OwaMailSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'outlook-mail';
  readonly source = 'outlook-mail' as const;
  readonly defaultContext = 'ambiguous' as const;
  private folders = new Map<string, OutlookFolderView>();
  private order: string[] = [];
  /** The ids that this run's full walks found in each folder. A resumed run reads more ids again, never fewer. */
  private readonly seen = new Map<string, Set<string>>();
  /** The due folders whose first page answered in this run's retry: their walk ending with no failure restores them. */
  private readonly restoreFolders = new Set<string>();
  constructor(private readonly o: OwaMailSourceOptions) {}

  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  async initialize(): Promise<void> {
    this.o.signal?.throwIfAborted();
    const me = await this.o.client.me();
    const mine = [me.userPrincipalName, me.mail ?? '', ...me.proxyAddresses].map((a) => a.trim().toLowerCase());
    requireSource(mine.includes(this.o.address.trim().toLowerCase()), 'outlook-mail-account-mismatch');
  }
  watch(): AsyncIterable<SourceEnvelope> {
    return this.backfill();
  }
  private fresh(days: number, from: OwaCheckpoint | null): OwaCheckpoint {
    return {
      version: 2,
      kind: 'owa',
      days,
      lower: this.now() - days * 86_400_000,
      phase: 'tree',
      rewalkAll: true,
      folder: null,
      cursor: null,
      mode: null,
      top: null,
      pointFound: false,
      reconcile: null,
      readAfter: from?.readAfter ?? '',
      reconciled: from?.reconciled ?? null,
      verifyFolders: [],
      verifyAfter: '',
      verifyPending: from ? append(from.verifyPending, from.verifyLater) : [],
      verifyLater: [],
      saved: null,
    };
  }
  /** Keeps the verification lists within their cap and the checkpoint within its budget, oldest ids first. */
  private fit(cp: OwaCheckpoint): OwaCheckpoint {
    const pending = cp.verifyPending.slice(-MAX_VERIFY_IDS);
    const later = cp.verifyLater.slice(-MAX_VERIFY_IDS);
    let excess =
      Buffer.byteLength(JSON.stringify({ ...cp, verifyPending: pending, verifyLater: later })) - CHECKPOINT_BUDGET;
    // A dropped id is not forgotten: the reconciliation reads every held message of its folder again.
    while (excess > 0 && (later.length || pending.length))
      excess -= Buffer.byteLength(JSON.stringify((later.length ? later : pending).shift())) + 1;
    return { ...cp, verifyPending: pending, verifyLater: later };
  }
  private emit(
    cp: OwaCheckpoint,
    mutations: SourceMutation[],
    terminal: boolean,
    items: PageItems = {},
  ): SourceEnvelope {
    const { sequence } = this.o.ports.progress();
    const setAside = items.setAside ?? [];
    const restored = items.restored ?? [];
    return {
      ...(setAside.length > 0 ? { setAside: [...setAside] } : {}),
      ...(restored.length > 0 ? { restored: [...restored] } : {}),
      contractVersion: 1,
      source: 'outlook-mail',
      accountId: this.o.accountId,
      streamId: OUTLOOK_MAIL_STREAM,
      ingestionOperationId: this.o.operationId,
      generation: this.o.generation,
      batchId: `page-${sequence + 1}`,
      sequence: sequence + 1,
      checkpoint: structuredClone(cp) as unknown as JsonValue,
      type: 'batch',
      terminal,
      mutations,
    };
  }
  private async loadTree(): Promise<void> {
    const [folders, known] = await Promise.all([this.o.client.folders(), this.o.client.wellKnownFolderIds()]);
    const roleOf = new Map<string, OutlookFolderRole>(
      Object.entries(known).map(([role, id]) => [id, role as OutlookFolderRole]),
    );
    const views = this.o.ports.applyTree(
      folders.map((f) => ({
        id: f.id,
        parentId: f.parentFolderId,
        name: f.displayName,
        role: roleOf.get(f.id) ?? null,
      })),
    );
    this.folders = new Map(views.map((v) => [v.id, v]));
    this.order = views
      .filter((v) => v.held)
      .map((v) => v.id)
      .sort();
  }
  private nextHeld(after: string | null): string | null {
    return this.order.find((id) => after === null || id > after) ?? null;
  }
  private ref(folderId: string): OutlookMailFolderRef {
    const v = this.folders.get(folderId);
    return v
      ? { id: v.id, role: v.role, name: v.name, held: v.held }
      : { id: folderId, role: null, name: '', held: false };
  }
  private advance(cp: OwaCheckpoint, folderId: string): OwaCheckpoint {
    return {
      ...cp,
      folder: this.nextHeld(folderId),
      cursor: null,
      mode: null,
      top: null,
      pointFound: false,
      saved: null,
    };
  }
  private finish(cp: OwaCheckpoint): OwaCheckpoint {
    return {
      ...cp,
      phase: 'done',
      rewalkAll: false,
      folder: null,
      cursor: null,
      mode: null,
      top: null,
      pointFound: false,
      reconciled: cp.reconcile ?? cp.reconciled,
      reconcile: null,
      verifyFolders: [],
      verifyAfter: '',
      saved: null,
    };
  }
  private mapping() {
    return {
      selfEmail: this.o.address,
      workDomains: this.o.workDomains,
      ownAddresses: this.o.ownAddresses ?? [],
      personalAddresses: this.o.personalAddresses ?? [],
    };
  }
  /** One read message as a mutation, or null: a message Brief does not hold is kept only in a held folder, in the window. */
  private upsert(
    msg: GraphMessage,
    attachments: readonly GraphAttachmentMeta[],
    kept: boolean,
    lower: number,
    key: string = msg.id,
  ): SourceMutation | null {
    const folder = this.ref(msg.parentFolderId);
    const received = Date.parse(msg.receivedDateTime ?? '');
    if (!kept && (!folder.held || !(received >= lower))) return null;
    const payload = mapOutlookMessage(msg, folder, attachments, this.mapping());
    const prior = kept ? this.o.ports.bodyState?.(key) : undefined;
    if (prior && prior.body !== payload.body) {
      requireSource(!!msg.changeKey, 'outlook-mail-body-fallback');
      const same = prior.provider_revision === msg.changeKey;
      // Change keys are opaque. Only the full item can confirm removal or a same-key correction.
      const correction =
        msg.bodyEvidence === 'full' && (prior.normalized_status !== 'ok' || msg.truncatedBody === prior.body);
      const decision = bodyDecision(
        prior.body,
        payload.body,
        same ? 'same' : 'newer',
        !payload.body.trim() && prior.body.trim() && msg.bodyEvidence !== 'full'
          ? 'incomplete'
          : payload.body.trim()
            ? 'complete'
            : 'empty',
        correction ? prior.body : undefined,
      );
      requireSource(decision === 'accept', 'outlook-mail-body-fallback');
    }
    // The record keeps the key it was first imported under; `messageId` is the message's id now.
    return { type: 'upsert', payload: key === payload.nativeKey ? payload : { ...payload, nativeKey: key } };
  }
  /**
   * The mutation of 1 read message, as `upsert` gives it, or `refused`. The mapper refuses this 1 message with a code
   * of scope item (no receive time, a body that is only the preview): the message is set aside under its id now, and
   * counted as a failure in the tally (review M6), as Gmail does. The page then commits without it.
   */
  private mapped(
    m: { message: GraphMessage; attachments: readonly GraphAttachmentMeta[] },
    kept: boolean,
    lower: number,
    key: string,
    aside: { tally: ItemFaultTally; into: SetAsideItem[]; containerKey?: string },
  ): SourceMutation | null | 'refused' {
    try {
      return this.upsert(m.message, m.attachments, kept, lower, key);
    } catch (error) {
      if (!(error instanceof SourceContractError) || failureScope(error.code) !== 'item') throw error;
      aside.into.push({
        kind: 'message',
        key: m.message.id,
        ...(aside.containerKey !== undefined ? { containerKey: aside.containerKey } : {}),
        code: error.code,
      });
      aside.tally.failed('message', error.code, m.message.id);
      aside.tally.check();
      return 'refused';
    }
  }
  /**
   * The record key of each read message, by its id now (review 14.1, finding 4). A message whose id no record holds,
   * and whose Internet Message-ID exactly 1 live record holds under an id that Outlook says no longer exists, was moved:
   * it keeps that record's key. Otherwise its own id is its key (a new message, or a copy).
   */
  private async keysOf(messages: readonly GraphMessage[]): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    for (const row of this.o.ports.heldIdentities(
      'messageId',
      messages.map((m) => m.id),
    ))
      keys.set(row.messageId, row.nativeKey);
    const unknown = messages.filter((m) => !keys.has(m.id) && m.internetMessageId);
    if (!unknown.length) return keys;
    const byImid = new Map<string, Array<{ nativeKey: string; messageId: string }>>();
    for (const row of this.o.ports.heldIdentities(
      'internetMessageId',
      unknown.map((m) => m.internetMessageId!),
    ))
      byImid.set(row.internetMessageId!, [...(byImid.get(row.internetMessageId!) ?? []), row]);
    const candidates = new Map<string, { nativeKey: string; messageId: string }>();
    for (const m of unknown) {
      const rows = (byImid.get(m.internetMessageId!) ?? []).filter((r) => r.messageId !== m.id);
      if (rows.length === 1) candidates.set(m.id, rows[0]!);
    }
    const ids = [...new Set([...candidates.values()].map((r) => r.messageId))];
    const gone = new Set<string>();
    for (let i = 0; i < ids.length; i += OWA_FOLDER_BATCH)
      for (const [id, folder] of await this.o.client.messageFolders(ids.slice(i, i + OWA_FOLDER_BATCH)))
        if (folder === null) gone.add(id);
    for (const [id, row] of candidates) if (gone.has(row.messageId)) keys.set(id, row.nativeKey);
    return keys;
  }
  /**
   * A held message whose id Outlook no longer knows (review 14.1, finding 4): its Internet Message-ID is looked for in
   * every folder first. Found once: the message was moved, and its record keeps its key with the new id. Found
   * nowhere: deleted. No Internet Message-ID, several matches or a failed search: no verdict.
   */
  private async moved(key: string, internetMessageId: string | null, lower: number): Promise<SourceMutation | null> {
    if (!internetMessageId) throw new NoVerdictError();
    const found = await this.o.client.findByInternetMessageId(internetMessageId, [...this.folders.keys()]);
    if (found.length === 0) return { type: 'delete', nativeKey: key };
    // An id that another live record holds is that record's message (a copy), not this one.
    const others = new Map(this.o.ports.heldIdentities('messageId', found).map((r) => [r.messageId, r.nativeKey]));
    const free = found.filter((id) => !others.has(id) || others.get(id) === key);
    if (free.length !== 1) throw new NoVerdictError();
    const msg = await this.o.client.message(free[0]!);
    if (!msg) throw new NoVerdictError();
    const attachments = msg.hasAttachments ? await this.o.client.attachments(msg.id) : [];
    return this.upsert(msg, attachments, true, lower, key);
  }
  /** The run ends: a lost session, a changed page, throttling past its bound, a lost network or cancellation. */
  private runEnding(error: unknown): boolean {
    return (
      error instanceof AppPageUnavailableError ||
      error instanceof BrowserSignInNeededError ||
      error instanceof BrowserNeedsUpdateError ||
      (error instanceof OutlookGraphError && RUN_ENDING_CODES.has(error.code)) ||
      (error instanceof OutlookGraphError && error.code === 'outlook-mail-unavailable' && error.status === null) ||
      (error instanceof Error && error.name === 'AbortError') ||
      this.o.signal?.aborted === true
    );
  }
  /**
   * The entries of another form of 1 page, as set-aside items of `kind`. `good` is the count of the page's good
   * entries of that kind. Every entry of the page, good and bad, counts as 1 read first, and then each bad entry counts
   * as 1 form fault, so the quarter rule compares the bad entries with the whole page (review M1). Many of them stop
   * the account as a changed page (make-source-imports-resilient D2). An entry with no id gets a `page:` key.
   */
  private faults(
    bad: ReadonlyArray<{ key: string | null; containerKey?: string }>,
    kind: SetAsideKind,
    code: string,
    tally: ItemFaultTally,
    pageKey: string,
    good: number,
  ): SetAsideItem[] {
    tally.read(kind, good + bad.length);
    const out = bad.map(({ key, containerKey }, index): SetAsideItem => {
      const itemKey = key ?? `page:${pageKey}:${index}`;
      tally.failed(kind, code, itemKey);
      return {
        kind,
        key: itemKey,
        ...(containerKey !== undefined ? { containerKey } : {}),
        code,
      };
    });
    tally.check();
    return out;
  }
  private async verifyConversationBody(item: OwaConversationItem, key: string): Promise<void> {
    const { message } = item;
    const prior = this.o.ports.bodyState?.(key);
    const incomplete = message.bodyEvidence === 'missing' || message.bodyEvidence === 'truncated';
    const replacement = !!prior && !!prior.body.trim() && prior.body !== message.body.content;
    const needsProof = replacement && (!message.body.content.trim() || prior.provider_revision !== message.changeKey);
    if (!incomplete && !needsProof) return;

    // A conversation can lag behind the full item. Unrelated or stale answers cannot establish a body.
    item.message = { ...message, bodyEvidence: 'missing' };
    try {
      const full = await this.o.client.message(message.id);
      if (!full || full.id !== message.id || full.parentFolderId !== message.parentFolderId) return;
      if (!message.changeKey || full.changeKey !== message.changeKey) return;
      if (full.bodyEvidence === 'missing' || full.bodyEvidence === 'truncated') return;
      if (full.hasAttachments && !item.attachments.length) item.attachments = await this.o.client.attachments(full.id);
      item.message = {
        ...full,
        bodyEvidence: 'full',
        ...(message.bodyEvidence === 'truncated' ? { truncatedBody: message.body.content } : {}),
      };
    } catch (error) {
      if (this.runEnding(error)) throw error;
    }
  }

  /**
   * The messages of the conversations; every message read is noted as found in its folder. The conversations are read
   * in batches, and each is then given to the item guard (make-source-imports-resilient D3, D8): a conversation that
   * Outlook refused in its batch is asked again alone, and a second refusal sets it aside as 1 `thread`. A message of
   * another form is set aside as 1 `message`, and the other messages of its conversation are read. `read` lists the
   * conversations that gave an answer. `listed`: the list page that gave the ids counted them as reads already.
   */
  private async readConversations(
    ids: readonly string[],
    lower: number,
    tally: ItemFaultTally,
    pageKey: string,
    listed = false,
  ): Promise<{ mutations: SourceMutation[]; setAside: SetAsideItem[]; read: string[] }> {
    if (!ids.length) return { mutations: [], setAside: [], read: [] };
    const first = new Map((await this.o.client.conversationItems(ids)).map((answer) => [answer.id, answer]));
    if (!listed) tally.read('thread', ids.length);
    const conversations = await readEach(
      ids,
      async (id) => {
        // The batch's answer is the first try; the guard's second try asks for the conversation alone.
        const answer = first.get(id) ?? (await this.o.client.conversationItems([id]))[0];
        first.delete(id);
        if (answer?.id !== id) throw new SourceItemError(CONVERSATION_UNREADABLE, 'thread', id);
        if ('error' in answer) throw answer.error;
        return answer;
      },
      { tally, pacer: GUARD_PACER, ...(this.o.signal ? { signal: this.o.signal } : {}), pageKey },
    );
    tally.check();
    const items = conversations.results.flatMap((r) => r.value.items.map((i) => ({ ...i, conversation: r.item })));
    const bad = conversations.results.flatMap((r) => r.value.bad.map((key) => ({ key, containerKey: r.item })));
    const setAside = [
      ...conversations.setAside,
      ...this.faults(bad, 'message', MESSAGE_UNREADABLE, tally, `${pageKey}:m`, items.length),
    ];
    const keys = await this.keysOf(items.map((i) => i.message));
    const keyOf = (m: GraphMessage): string => keys.get(m.id) ?? m.id;
    const retained = this.o.ports.retained(items.map((i) => keyOf(i.message)));
    const mutations: SourceMutation[] = [];
    for (const item of items) {
      const { message } = item;
      const key = keyOf(message);
      const found = this.seen.get(message.parentFolderId) ?? new Set<string>();
      found.add(key);
      this.seen.set(message.parentFolderId, found);
      await this.verifyConversationBody(item, key);
      const m = this.mapped(item, retained.has(key), lower, key, {
        tally,
        into: setAside,
        containerKey: item.conversation,
      });
      if (m && m !== 'refused') mutations.push(m);
    }
    return { mutations, setAside, read: conversations.results.map((r) => r.item) };
  }
  /**
   * Reads held or failed ids again, folder first: 1 folder read for each `OWA_FOLDER_BATCH` ids. Missing → delete only
   * if held by Brief and only on Microsoft's answer (D137). A held message that is still in `folderId`, the folder that
   * Brief holds it in, needs no other read. A failed read is never a verdict: the id waits in the verification lists.
   * Each read of a message counts in the run's tally, and a fault of 1 message counts as its failure, so that a changed
   * form of the read stops the account (review S7).
   */
  private async verify(
    ids: readonly string[],
    lower: number,
    tally: ItemFaultTally,
    folderId: string | null = null,
  ): Promise<{ mutations: SourceMutation[]; failed: string[] }> {
    const retained = this.o.ports.retained(ids);
    const mutations: SourceMutation[] = [];
    const failed: string[] = [];
    // `ids` are record keys. The id of a message now can differ from its key after a move (review 14.1, finding 4).
    const held = new Map(this.o.ports.heldIdentities('nativeKey', ids).map((r) => [r.nativeKey, r]));
    const current = (key: string): string => held.get(key)?.messageId ?? key;
    // The folder of each id. A run that resumes after a relaunch has no ids found by the walk, so this read covers
    // every held message of the folder: it must cost 1 request for each batch, not 3 requests for each message.
    const folderOf = new Map<string, string | null>();
    for (let i = 0; i < ids.length; i += OWA_FOLDER_BATCH) {
      this.o.signal?.throwIfAborted();
      const batch = ids.slice(i, i + OWA_FOLDER_BATCH);
      try {
        const answer = await this.o.client.messageFolders(batch.map(current));
        for (const key of batch) if (answer.has(current(key))) folderOf.set(key, answer.get(current(key))!);
      } catch (error) {
        if (this.runEnding(error)) throw error;
      }
    }
    const one = async (key: string): Promise<SourceMutation | null> => {
      const kept = retained.has(key);
      const where = folderOf.get(key)!;
      const internetMessageId = held.get(key)?.internetMessageId ?? null;
      // Outlook's answer that the id no longer exists is not a deletion on its own: a move changes the id.
      if (where === null) return kept ? this.moved(key, internetMessageId, lower) : null;
      if (kept && where === folderId) return null;
      if (!kept && !this.ref(where).held) return null;
      const msg = await this.o.client.message(current(key));
      if (!msg) return kept ? this.moved(key, internetMessageId, lower) : null;
      const attachments = msg.hasAttachments ? await this.o.client.attachments(msg.id) : [];
      return this.upsert(msg, attachments, kept, lower, key);
    };
    const answered = ids.filter((id) => {
      if (folderOf.has(id)) return true;
      failed.push(id);
      return false;
    });
    tally.read('message', answered.length);
    for (let i = 0; i < answered.length; i += READ_PARALLEL) {
      this.o.signal?.throwIfAborted();
      const slice = answered.slice(i, i + READ_PARALLEL);
      const results = await Promise.allSettled(slice.map(one));
      for (const [j, r] of results.entries()) {
        if (r.status === 'fulfilled') {
          tally.passed();
          if (r.value) mutations.push(r.value);
        } else if (this.runEnding(r.reason)) throw r.reason;
        else {
          if (r.reason instanceof SourceItemError) tally.failed('message', r.reason.code, slice[j]!);
          failed.push(slice[j]!);
        }
      }
    }
    tally.check();
    this.o.signal?.throwIfAborted();
    return { mutations, failed };
  }

  /**
   * Reads the due set-aside items again with the retry unit of D6: a thread and a message by id, a folder by its first
   * page. A pass gives its mutations and a `restored` entry. A failure sets the item aside again, which moves its next
   * try. A message that Outlook no longer gives leaves the list and is in `gone`, for the verification list. A
   * conversation that no longer exists and a folder that is no longer held leave the list.
   */
  private async retry(
    due: ReadonlyArray<SetAsideItem>,
    lower: number,
    tally: ItemFaultTally,
    pageKey: string,
  ): Promise<{
    mutations: SourceMutation[];
    setAside: SetAsideItem[];
    restored: Array<{ kind: SetAsideKind; key: string }>;
    gone: string[];
  }> {
    const keysOf = (kind: SetAsideKind): string[] => due.filter((item) => item.kind === kind).map((item) => item.key);
    const guard = { tally, pacer: GUARD_PACER, ...(this.o.signal ? { signal: this.o.signal } : {}), pageKey };
    const restored: Array<{ kind: SetAsideKind; key: string }> = [];

    const threads = await this.readConversations(keysOf('thread'), lower, tally, pageKey);
    restored.push(...threads.read.map((key) => ({ kind: 'thread' as const, key })));

    const messageIds = keysOf('message');
    tally.read('message', messageIds.length);
    const messages = await readEach(
      messageIds,
      async (id) => {
        const message = await this.o.client.message(id);
        if (!message) return null;
        const attachments = message.hasAttachments ? await this.o.client.attachments(message.id) : [];
        return { message, attachments };
      },
      guard,
    );
    tally.check();
    const found = messages.results.flatMap((r) => (r.value ? [r.value] : []));
    const keys = await this.keysOf(found.map((f) => f.message));
    const keyOf = (m: GraphMessage): string => keys.get(m.id) ?? m.id;
    const retained = this.o.ports.retained(found.map((f) => keyOf(f.message)));
    const byKey = new Map<string, SourceMutation>();
    for (const m of threads.mutations) if (m.type === 'upsert') byKey.set(m.payload.nativeKey, m);
    // A due message that the mapper refuses again stays set aside (review M6).
    const refused: SetAsideItem[] = [];
    for (const r of messages.results) {
      if (!r.value) {
        restored.push({ kind: 'message', key: r.item });
        continue;
      }
      const key = keyOf(r.value.message);
      const m = this.mapped(r.value, retained.has(key), lower, key, { tally, into: refused });
      if (m === 'refused') continue;
      if (m) byKey.set(key, m);
      restored.push({ kind: 'message', key: r.item });
    }

    const folderIds = keysOf('folder');
    tally.read('folder', folderIds.length);
    const folders = await readEach(
      folderIds,
      async (id) => {
        // A folder that is no longer held is not walked: it leaves the list unread.
        if (this.folders.get(id)?.held) await this.o.client.conversationPage(id, null);
      },
      guard,
    );
    tally.check();
    // A held folder whose first page answered leaves the list only when its walk of this run ends with no failure
    // (review S8): a later page that fails then keeps its tries, and its wait grows.
    for (const { item } of folders.results)
      if (this.folders.get(item)?.held) this.restoreFolders.add(item);
      else restored.push({ kind: 'folder', key: item });

    return {
      mutations: [...threads.mutations.filter((m) => m.type !== 'upsert'), ...byKey.values()],
      setAside: [...threads.setAside, ...messages.setAside, ...refused, ...folders.setAside],
      restored,
      gone: messages.results.filter((r) => r.value === null).map((r) => r.item),
    };
  }

  async *backfill(): AsyncIterable<SourceEnvelope> {
    const days = this.o.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-outlook-mail-window');
    const stored = parse(this.o.ports.progress().checkpoint);
    let cp: OwaCheckpoint;
    if (!stored || stored.days !== days) cp = this.fresh(days, stored);
    else if (stored.phase === 'done')
      cp = {
        ...stored,
        phase: 'tree',
        verifyPending: stored.verifyLater,
        verifyLater: [],
        saved: null,
      };
    else cp = stored;
    const page = (
      next: OwaCheckpoint,
      mutations: SourceMutation[] = [],
      terminal = false,
      items: PageItems = {},
    ): SourceEnvelope => {
      cp = this.fit(next);
      return this.emit(cp, mutations, terminal, items);
    };
    // 1 tally for the run: many bad items of all pages together mean a changed page or an outage (D2).
    const tally = new ItemFaultTally();
    yield page(cp);
    const committed = (): void =>
      requireSource(
        canonical(parse(this.o.ports.progress().checkpoint)) === canonical(cp),
        'outlook-mail-uncommitted-delivery',
      );
    // Before new work, read again the items that earlier runs set aside and that are due (D6). The retry needs the
    // folder tree: a message is kept only in a held folder.
    const due = this.o.ports.dueSetAside?.(SET_ASIDE_RETRIES) ?? [];
    let treeRead = false;
    if (cp.phase !== 'tree' || due.length > 0) {
      await this.loadTree();
      treeRead = true;
    }
    if (due.length > 0) {
      committed();
      const retried = await this.retry(due, cp.lower, tally, pageKeyOf(cp));
      // A message that Outlook no longer gives goes to the verification list, which deletes only on Outlook's proof
      // (D137). The retry itself deletes nothing.
      yield page({ ...cp, verifyPending: append(cp.verifyPending, retried.gone) }, retried.mutations, false, {
        setAside: retried.setAside,
        restored: retried.restored,
      });
    }
    for (;;) {
      this.o.signal?.throwIfAborted();
      committed();
      if (cp.phase === 'tree') {
        if (!treeRead) await this.loadTree();
        treeRead = false;
        // Piggyback on the tree commit. Normal full-folder reconciliation covers readable legacy rows.
        const candidates = this.o.ports.repairItems?.(cp.lower, cp.bodyAfter ?? '') ?? [];
        const repairs: SourceMutation[] = [];
        const deferred: SetAsideItem[] = [];
        for (const candidate of candidates) {
          this.o.signal?.throwIfAborted();
          const { key, id, revision } = candidate;
          try {
            const msg = await this.o.client.message(id);
            if (
              !msg ||
              msg.id !== id ||
              !this.ref(msg.parentFolderId).held ||
              msg.bodyEvidence === 'missing' ||
              msg.bodyEvidence === 'truncated'
            )
              throw new NoVerdictError();
            const prior = this.o.ports.bodyState?.(key);
            if (
              !prior ||
              prior.revision !== revision ||
              prior.message_id !== id ||
              !msg.changeKey ||
              msg.changeKey !== prior.provider_revision
            )
              continue;
            if (!msg.body.content.trim() || msg.body.content === prior.body) continue;
            const stored = this.o.ports.storedItem?.(key);
            if (!stored || stored.folder.id !== msg.parentFolderId) continue;
            const mutation = this.upsert({ ...msg, bodyEvidence: 'full' }, [], true, cp.lower, key);
            if (mutation?.type === 'upsert' && mutation.payload.source === 'outlook-mail') {
              const { body, bodyFormat, bodyStatus } = mutation.payload;
              repairs.push({ type: 'upsert', payload: { ...stored, body, bodyFormat, bodyStatus } });
            }
          } catch (error) {
            if (this.runEnding(error)) throw error;
            deferred.push({ key: id, kind: 'message', code: MESSAGE_UNREADABLE });
          }
        }
        // Refresh individual flags even when the folder catch-up point and item revision are unchanged.
        const targets = this.o.ports.recentInbox?.(cp.readAfter ?? '', cp.lower) ?? [];
        const flags = await this.o.client.messageReadFlags?.(targets.map((t) => t.id));
        for (const { key, id } of targets) {
          this.o.signal?.throwIfAborted();
          const stored = this.o.ports.storedItem?.(key);
          if (!stored || stored.folder.role !== 'inbox') continue;
          try {
            const flag = flags?.get(id);
            const fresh = flags ? (flag ? { ...flag, id } : null) : await this.o.client.message(id);
            if (
              !fresh ||
              fresh.id !== id ||
              fresh.parentFolderId !== stored.folder.id ||
              typeof fresh.isRead !== 'boolean' ||
              fresh.isRead === stored.isRead
            )
              continue;
            const pending = repairs.find((m) => m.type === 'upsert' && m.payload.nativeKey === key);
            if (pending?.type === 'upsert' && pending.payload.source === 'outlook-mail')
              pending.payload.isRead = fresh.isRead;
            else repairs.push({ type: 'upsert', payload: { ...stored, isRead: fresh.isRead } });
          } catch (error) {
            if (this.runEnding(error)) throw error;
            // Leave absent or unreadable items to the normal folder verification.
          }
        }
        // Reconciliation: 1 held folder in full each check, in turn.
        const reconcile = this.nextHeld(cp.reconciled) ?? this.nextHeld(null);
        yield page(
          {
            ...cp,
            phase: 'walk',
            readAfter: targets.at(-1)?.cursor ?? '',
            ...(candidates.length ? { bodyAfter: candidates.at(-1)!.key } : {}),
            reconcile,
            folder: this.nextHeld(null),
            cursor: null,
            mode: null,
            top: null,
            pointFound: false,
            saved: null,
          },
          repairs,
          false,
          { setAside: deferred },
        );
      } else if (cp.phase === 'walk') {
        const folderId = cp.folder;
        if (folderId === null) {
          if (cp.verifyFolders.length || cp.verifyPending.length) {
            yield page({ ...cp, phase: 'verify', verifyAfter: '', saved: null });
            continue;
          }
          yield page(this.finish(cp), [], true);
          return;
        }
        // A folder deleted, or moved under an excluded one, since the walk began is no longer walked.
        if (!this.folders.get(folderId)?.held) {
          yield page(this.advance(cp, folderId));
          continue;
        }
        const stored = owaPointOf(this.folders.get(folderId)?.deltaLink);
        if (cp.mode === 'catchup' && stored === null) {
          // The point is gone since this pass began: walk the folder in full instead.
          yield page({ ...cp, mode: 'full', cursor: null, top: null, pointFound: false, saved: null });
          continue;
        }
        const mode: NonNullable<OwaCheckpoint['mode']> =
          cp.mode ?? (cp.rewalkAll || stored === null ? 'first' : folderId === cp.reconcile ? 'full' : 'catchup');
        // The place of the page in the folder's list names an entry with no id: the cursor is the offset of the page,
        // so the key is the same at every run for the same place (review S5). A catch-up reads the newest page again
        // at every run.
        const pageKey = folderPageKey(folderId, cp.cursor);
        // The folder's list goes through the item guard: a list that Outlook refuses twice sets the folder aside, and
        // the walk goes to the next folder (make-source-imports-resilient D7). The folder's catch-up point is not
        // saved, so the next pass reads the folder again from the point it has.
        tally.read('folder');
        const cursor = cp.cursor;
        const listed = await readEach([folderId], (id) => this.o.client.conversationPage(id, cursor), {
          tally,
          pacer: GUARD_PACER,
          ...(this.o.signal ? { signal: this.o.signal } : {}),
          pageKey,
        });
        tally.check();
        const listing = listed.results[0]?.value;
        if (!listing) {
          this.restoreFolders.delete(folderId);
          yield page(this.advance(cp, folderId), [], false, { setAside: listed.setAside });
          continue;
        }
        requireSource(listing.next === null || listing.next !== cp.cursor, 'outlook-mail-repeated-page');
        // A conversation entry of another form is set aside as 1 `thread` and read again by its id.
        const listFaults = this.faults(
          (listing.bad ?? []).map((key) => ({ key, containerKey: folderId })),
          'thread',
          CONVERSATION_UNREADABLE,
          tally,
          pageKey,
          listing.conversations.length,
        );
        const first = listing.conversations[0];
        const top = cp.top ?? (first ? { c: first.id, t: first.lastDeliveryMs } : null);
        const read: string[] = [];
        let done = listing.next === null;
        let found =
          cp.pointFound || (mode === 'catchup' && (listing.bad ?? []).includes((stored as OwaCatchUpPoint).c));
        for (const c of listing.conversations) {
          if (mode === 'catchup') {
            const at = stored as OwaCatchUpPoint;
            if (c.id === at.c) found = true;
            if (c.lastDeliveryMs > at.t || (c.lastDeliveryMs === at.t && c.id !== at.c)) read.push(c.id);
            else {
              done = true;
              break;
            }
          } else {
            if (c.lastDeliveryMs < cp.lower) {
              done = true;
              break;
            }
            read.push(c.id);
          }
        }
        const conversations = await this.readConversations(read, cp.lower, tally, pageKey, true);
        const { mutations } = conversations;
        // The set-aside items commit with the page (D4): the walk goes past them, and each is read again by its id.
        const items: PageItems = { setAside: [...listFaults, ...conversations.setAside] };
        if (!done) {
          yield page(
            { ...cp, mode, top, pointFound: found, cursor: listing.next, saved: null },
            mutations,
            false,
            items,
          );
          continue;
        }
        if (mode === 'catchup' && !found) {
          // The catch-up point is no longer listed: walk the folder again within the window. Nothing is deleted.
          yield page(
            { ...cp, mode: 'full', cursor: null, top: null, pointFound: false, saved: null },
            mutations,
            false,
            items,
          );
          continue;
        }
        const full = mode !== 'catchup';
        const next = {
          ...this.advance(cp, folderId),
          verifyFolders: full ? append(cp.verifyFolders, [folderId]) : cp.verifyFolders,
        };
        // The walk of the folder ended with no failure: a due folder leaves the list (review S8).
        const restoredFolder = this.restoreFolders.delete(folderId) ? [{ kind: 'folder' as const, key: folderId }] : [];
        yield page(
          top ? { ...next, saved: { folderId, deltaLink: `${OWA_POINT_PREFIX}${JSON.stringify(top)}` } } : next,
          mutations,
          false,
          { ...items, ...(restoredFolder.length > 0 ? { restored: restoredFolder } : {}) },
        );
      } else if (cp.phase === 'verify') {
        if (cp.verifyPending.length) {
          const ids = cp.verifyPending.slice(0, VERIFY_PAGE);
          const { mutations, failed } = await this.verify(ids, cp.lower, tally);
          yield page(
            {
              ...cp,
              verifyPending: cp.verifyPending.slice(VERIFY_PAGE),
              verifyLater: append(cp.verifyLater, failed),
              saved: null,
            },
            mutations,
          );
          continue;
        }
        const folderId = cp.verifyFolders[0];
        if (folderId !== undefined) {
          const rows = this.o.ports.retainedInFolder(folderId, cp.lower, cp.verifyAfter, VERIFY_PAGE);
          if (!rows.length) {
            yield page({ ...cp, verifyFolders: cp.verifyFolders.slice(1), verifyAfter: '', saved: null });
            continue;
          }
          const found = this.seen.get(folderId);
          const ids = rows.map((r) => r.nativeKey).filter((id) => !found?.has(id));
          const { mutations, failed } = await this.verify(ids, cp.lower, tally, folderId);
          yield page(
            { ...cp, verifyAfter: rows.at(-1)!.id, verifyLater: append(cp.verifyLater, failed), saved: null },
            mutations,
          );
          continue;
        }
        yield page(this.finish(cp), [], true);
        return;
      } else {
        return;
      }
    }
  }
}
