/** Outlook Mail acquisition (add-microsoft-outlook-mail): folder tree, per-folder delta walks, deletion only on proof (D137). */
import type { Connector } from '../types';
import { requireSource, type JsonValue, type SourceEnvelope, type SourceMutation } from '../../source/contract';
import { canonical } from '../../source/fingerprint';
import { ALLOWED_BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS } from '../../shared/web/backfillWindow';
import type {
  OutlookFolderInput,
  OutlookFolderRole,
  OutlookFolderView,
  OutlookMailFolderRef,
} from '../../source/payloads/outlook-mail';
import { OutlookGraphError, OutlookTokenExpiredError, type OutlookMailGraph } from './graph-client';
import { mapOutlookMessage } from './mapper';

export const OUTLOOK_MAIL_STREAM = 'outlook-mail-v1';
const VERIFY_PAGE = 25;
/** D137: at most 500 ids wait for verification; the oldest beyond that are left to a full verify pass. */
const MAX_LATER = 500;
/** The envelope refuses a checkpoint over 64 KB (src/source/contract.ts); the verification lists give way first. */
const CHECKPOINT_BUDGET = 60_000;
/** Expired change points of one folder in a row before the run gives up; another folder starts its own count. */
const MAX_RESTARTS = 2;
const FETCH_PARALLEL = 4;
/** Graph codes that end the run (the account must wait or reconnect); every other failed read is retried later. */
const RUN_ENDING_CODES: ReadonlySet<string> = new Set([
  'outlook-mail-rate-limited',
  'outlook-mail-token-rejected',
  'outlook-mail-credential-rejected',
]);

export interface OutlookMailCheckpoint {
  version: 1;
  days: number;
  lower: number;
  phase: 'tree' | 'walk' | 'verify' | 'done';
  /**
   * The held folder being walked. Folders are walked in folder-id order, so the next one is the first held id
   * above this one in the tree read this run (D143). null in `walk`: the last folder is done.
   */
  folder: string | null;
  nextLink: string | null;
  /** This check walks every held folder from the start, ignoring stored delta links (after an overflow, D137). */
  rewalkAll: boolean;
  /** Verify every retained message once this check's walk ends (after an expired change point or an overflow). */
  recovering: boolean;
  /** The folder whose stored change point expired: walked from scratch, ignoring its stored delta link. */
  rewalk: string | null;
  /** Expired change points of `rewalk` in a row. */
  restarts: number;
  verifyAfter: string;
  /** Ids whose read failed (removals, retained messages and additions): retried this run (verifyPending) or the next (verifyLater). */
  verifyPending: string[];
  verifyLater: string[];
  /** Ids were dropped from the lists: the next check verifies every retained message… */
  recoverNext: boolean;
  /** …and walks every held folder from the start first, so a dropped addition is found again. */
  rewalkAllNext: boolean;
  /** The page that finished a folder carries its new delta link; the driver saves it after commit (D143). */
  saved: { folderId: string; deltaLink: string } | null;
}
export interface OutlookMailPorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  retained(ids: readonly string[]): Set<string>;
  retainedPage(after: string, limit: number): Array<{ id: string; nativeKey: string }>;
  applyTree(folders: readonly OutlookFolderInput[]): OutlookFolderView[];
}
export interface OutlookMailSourceOptions {
  graph: OutlookMailGraph;
  accountId: string;
  accountKey: string;
  address: string;
  generation: number;
  operationId: string;
  ports: OutlookMailPorts;
  days?: number;
  workDomains: readonly string[];
  ownAddresses?: readonly string[];
  personalAddresses?: readonly string[];
  signal?: AbortSignal;
  now?: () => number;
  /** The cap on each verification list (default 500, D137); a test seam for overflow. */
  maxVerifyIds?: number;
}

const strings = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === 'string');
const nullableString = (v: unknown): boolean => v === null || typeof v === 'string';
function parse(value: JsonValue): OutlookMailCheckpoint | null {
  if (value === null) return null;
  requireSource(typeof value === 'object' && !Array.isArray(value), 'invalid-outlook-mail-checkpoint');
  const c = value as unknown as OutlookMailCheckpoint;
  const saved = c.saved as unknown;
  requireSource(
    c.version === 1 &&
      typeof c.days === 'number' &&
      typeof c.lower === 'number' &&
      ['tree', 'walk', 'verify', 'done'].includes(c.phase) &&
      nullableString(c.folder) &&
      nullableString(c.nextLink) &&
      typeof c.rewalkAll === 'boolean' &&
      typeof c.recovering === 'boolean' &&
      nullableString(c.rewalk) &&
      Number.isSafeInteger(c.restarts) &&
      typeof c.verifyAfter === 'string' &&
      strings(c.verifyPending) &&
      strings(c.verifyLater) &&
      typeof c.recoverNext === 'boolean' &&
      typeof c.rewalkAllNext === 'boolean' &&
      (saved === null ||
        (typeof saved === 'object' &&
          !Array.isArray(saved) &&
          typeof (saved as Record<string, unknown>).folderId === 'string' &&
          typeof (saved as Record<string, unknown>).deltaLink === 'string')),
    'invalid-outlook-mail-checkpoint',
  );
  return c;
}
/** `ids` appended after `list`, each id once, at its newest position. */
const append = (list: readonly string[], ids: readonly string[]): string[] => [
  ...list.filter((id) => !ids.includes(id)),
  ...new Set(ids),
];
interface Item {
  id: string;
  /** Reported removed from a folder, or waiting in a verification list: its folder is read before its body. */
  removed: boolean;
}

export class OutlookMailSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'outlook-mail';
  readonly source = 'outlook-mail' as const;
  readonly defaultContext = 'ambiguous' as const;
  private folders = new Map<string, OutlookFolderView>();
  /** This run's held folder ids, ascending: the walk order. */
  private order: string[] = [];
  constructor(private readonly o: OutlookMailSourceOptions) {}
  private now(): number {
    return (this.o.now ?? Date.now)();
  }
  async initialize(): Promise<void> {
    this.o.signal?.throwIfAborted();
    const me = await this.o.graph.me();
    const mine = [me.userPrincipalName, me.mail ?? '', ...me.proxyAddresses.map((p) => p.replace(/^smtp:/i, ''))].map(
      (a) => a.trim().toLowerCase(),
    );
    requireSource(mine.includes(this.o.address.trim().toLowerCase()), 'outlook-mail-account-mismatch');
  }
  watch(): AsyncIterable<SourceEnvelope> {
    return this.backfill();
  }
  private fresh(days: number): OutlookMailCheckpoint {
    return {
      version: 1,
      days,
      lower: this.now() - days * 86_400_000,
      phase: 'tree',
      folder: null,
      nextLink: null,
      // A new or changed window walks every folder from its own lower bound; a stored link would skip older mail.
      rewalkAll: true,
      recovering: false,
      rewalk: null,
      restarts: 0,
      verifyAfter: '',
      verifyPending: [],
      verifyLater: [],
      recoverNext: false,
      rewalkAllNext: false,
      saved: null,
    };
  }
  /**
   * Keeps both verification lists within their cap and the checkpoint within its budget, dropping the oldest
   * ids first (verifyLater before verifyPending). Nothing dropped is forgotten: any drop makes the next check
   * re-walk every held folder from the start and then verify every retained message (D137).
   */
  private fit(cp: OutlookMailCheckpoint): OutlookMailCheckpoint {
    const cap = this.o.maxVerifyIds ?? MAX_LATER;
    const pending = cp.verifyPending.slice(-cap);
    const later = cp.verifyLater.slice(-cap);
    let dropped = pending.length < cp.verifyPending.length || later.length < cp.verifyLater.length;
    let excess =
      Buffer.byteLength(JSON.stringify({ ...cp, verifyPending: pending, verifyLater: later })) - CHECKPOINT_BUDGET;
    while (excess > 0 && (later.length || pending.length)) {
      excess -= Buffer.byteLength(JSON.stringify((later.length ? later : pending).shift())) + 1;
      dropped = true;
    }
    if (!dropped) return cp;
    return {
      ...cp,
      verifyPending: pending,
      verifyLater: later,
      recoverNext: true,
      rewalkAllNext: true,
    };
  }
  private emit(cp: OutlookMailCheckpoint, mutations: SourceMutation[], terminal: boolean): SourceEnvelope {
    const { sequence } = this.o.ports.progress();
    return {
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
    const [folders, known] = await Promise.all([this.o.graph.folders(), this.o.graph.wellKnownFolderIds()]);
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
  /** The first held folder after `after` in walk order (the first of all when null). */
  private nextHeld(after: string | null): string | null {
    return this.order.find((id) => after === null || id > after) ?? null;
  }
  /** Leave `folderId` for the next held folder; a folder pass that completes, or is skipped, ends its recovery count. */
  private advance(cp: OutlookMailCheckpoint, folderId: string): OutlookMailCheckpoint {
    const own = cp.rewalk === folderId;
    return {
      ...cp,
      folder: this.nextHeld(folderId),
      nextLink: null,
      rewalk: own ? null : cp.rewalk,
      restarts: own ? 0 : cp.restarts,
      saved: null,
    };
  }
  /** The check is done: this check's recovery ends; the next check's flags stay for it. */
  private finish(cp: OutlookMailCheckpoint): OutlookMailCheckpoint {
    return {
      ...cp,
      phase: 'done',
      recovering: false,
      rewalkAll: false,
      rewalk: null,
      restarts: 0,
      verifyAfter: '',
      saved: null,
    };
  }
  private ref(folderId: string): OutlookMailFolderRef {
    const v = this.folders.get(folderId);
    // A folder the tree has not shown yet is not held until the next tree read says so.
    return v
      ? { id: v.id, role: v.role, name: v.name, held: v.held }
      : { id: folderId, role: null, name: '', held: false };
  }
  /**
   * One message as a mutation, or null when nothing changes. Missing → delete only if held by Brief (D137).
   * A removed id's folder is read first, so a message Brief does not hold, now outside the held folders, costs no body read.
   */
  private async read(item: Item, retained: Set<string>, lower: number): Promise<SourceMutation | null> {
    const kept = retained.has(item.id);
    if (item.removed) {
      const where = await this.o.graph.messageFolder(item.id);
      if (where === null) return kept ? { type: 'delete', nativeKey: item.id } : null;
      if (!kept && !this.ref(where).held) return null;
    }
    const msg = await this.o.graph.message(item.id);
    if (!msg) return kept ? { type: 'delete', nativeKey: item.id } : null;
    const folder = this.ref(msg.parentFolderId);
    const received = Date.parse(msg.receivedDateTime ?? '');
    if (!kept && (!folder.held || !(received >= lower))) return null;
    const attachments = msg.hasAttachments ? await this.o.graph.attachments(item.id) : [];
    return {
      type: 'upsert',
      payload: mapOutlookMessage(msg, folder, attachments, {
        selfEmail: this.o.address,
        workDomains: this.o.workDomains,
        ownAddresses: this.o.ownAddresses ?? [],
        personalAddresses: this.o.personalAddresses ?? [],
      }),
    };
  }
  /**
   * Token expiry, a long pause, a refused credential, a lost network and cancellation end the run; they are never a
   * verdict on one message. A network failure (`outlook-mail-unavailable` with no HTTP status, unlike a server's
   * 5xx) fails every read alike, so the page replays from its committed checkpoint rather than queueing each id for
   * verification (R1-M1).
   */
  private runEnding(error: unknown): boolean {
    return (
      error instanceof OutlookTokenExpiredError ||
      (error instanceof OutlookGraphError && RUN_ENDING_CODES.has(error.code)) ||
      (error instanceof OutlookGraphError && error.code === 'outlook-mail-unavailable' && error.status === null) ||
      (error instanceof Error && error.name === 'AbortError') ||
      this.o.signal?.aborted === true
    );
  }
  /**
   * Read items FETCH_PARALLEL at a time. Any other failed read is never a guess: the id (a removal, a retained
   * message or an addition) waits in the bounded verification lists and is read again, folder first.
   */
  private async readAll(
    items: readonly Item[],
    lower: number,
  ): Promise<{ mutations: SourceMutation[]; verify: string[] }> {
    const retained = this.o.ports.retained(items.map((i) => i.id));
    const mutations: SourceMutation[] = [];
    const verify: string[] = [];
    for (let i = 0; i < items.length; i += FETCH_PARALLEL) {
      this.o.signal?.throwIfAborted();
      const slice = items.slice(i, i + FETCH_PARALLEL);
      // Every read settles before the page resolves, so no request outlives it.
      const results = await Promise.allSettled(slice.map((item) => this.read(item, retained, lower)));
      for (const [j, r] of results.entries()) {
        if (r.status === 'fulfilled') {
          if (r.value) mutations.push(r.value);
        } else if (this.runEnding(r.reason)) throw r.reason;
        else verify.push(slice[j]!.id);
      }
    }
    this.o.signal?.throwIfAborted();
    return { mutations, verify };
  }
  async *backfill(): AsyncIterable<SourceEnvelope> {
    const days = this.o.days ?? DEFAULT_BACKFILL_DAYS;
    requireSource((ALLOWED_BACKFILL_DAYS as readonly number[]).includes(days), 'invalid-outlook-mail-window');
    let cp = parse(this.o.ports.progress().checkpoint) ?? this.fresh(days);
    // A changed window re-walks every folder without its link, which reports no removal; so it then verifies every
    // retained message, and the ids still waiting for verification are carried into this check (D137).
    if (cp.days !== days)
      cp = {
        ...this.fresh(days),
        recovering: true,
        verifyPending: append(cp.verifyPending, cp.verifyLater),
      };
    else if (cp.phase === 'done')
      cp = {
        ...cp,
        phase: 'tree',
        folder: null,
        nextLink: null,
        saved: null,
        verifyPending: cp.verifyLater,
        verifyLater: [],
        // The previous check's overflow is this check's recovery: re-walk every folder, then verify.
        recovering: cp.recoverNext,
        recoverNext: false,
        rewalkAll: cp.rewalkAllNext,
        rewalkAllNext: false,
      };
    // Every checkpoint goes out fitted to the envelope.
    const page = (next: OutlookMailCheckpoint, mutations: SourceMutation[] = [], terminal = false): SourceEnvelope => {
      cp = this.fit(next);
      return this.emit(cp, mutations, terminal);
    };
    yield page(cp);
    if (cp.phase !== 'tree') await this.loadTree();
    for (;;) {
      this.o.signal?.throwIfAborted();
      requireSource(
        canonical(parse(this.o.ports.progress().checkpoint)) === canonical(cp),
        'outlook-mail-uncommitted-delivery',
      );
      if (cp.phase === 'tree') {
        await this.loadTree();
        yield page({
          ...cp,
          phase: 'walk',
          folder: this.nextHeld(null),
          nextLink: null,
          saved: null,
        });
      } else if (cp.phase === 'walk') {
        const folderId: string | null = cp.folder;
        if (folderId === null) {
          if (cp.recovering || cp.verifyPending.length) {
            yield page({ ...cp, phase: 'verify', saved: null });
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
        // A re-walk (this folder's change point expired, or every folder after an overflow) starts without the stored link.
        const stored = cp.rewalkAll || cp.rewalk === folderId ? null : (this.folders.get(folderId)?.deltaLink ?? null);
        let delta;
        try {
          delta = await this.o.graph.messageDelta(folderId, cp.nextLink ?? stored, cp.lower);
        } catch (error) {
          if (!(error instanceof OutlookGraphError) || error.code !== 'outlook-mail-delta-expired') throw error;
          // Each folder has its own count, so several folders expiring in one check all recover.
          const restarts = cp.rewalk === folderId ? cp.restarts + 1 : 1;
          requireSource(restarts <= MAX_RESTARTS, 'outlook-mail-recovery-exhausted');
          yield page({
            ...cp,
            nextLink: null,
            rewalk: folderId,
            recovering: true,
            restarts,
            saved: null,
          });
          continue;
        }
        requireSource(delta.nextLink === null || delta.nextLink !== cp.nextLink, 'outlook-mail-repeated-page');
        const done = delta.nextLink === null;
        requireSource(!done || delta.deltaLink !== null, 'outlook-mail-invalid-response');
        // One read per id, in the state the page reports last; a removal is just an id to read again.
        const items = [...new Map(delta.items.map((i) => [i.id, { id: i.id, removed: i.removed }])).values()];
        const { mutations, verify } = await this.readAll(items, cp.lower);
        const next = { ...cp, verifyPending: append(cp.verifyPending, verify) };
        if (!done) {
          yield page({ ...next, nextLink: delta.nextLink, saved: null }, mutations);
          continue;
        }
        // The finished folder's new change point is always saved; a failed read waits in the verification lists.
        yield page({ ...this.advance(next, folderId), saved: { folderId, deltaLink: delta.deltaLink! } }, mutations);
      } else if (cp.phase === 'verify') {
        if (cp.verifyPending.length) {
          const ids = cp.verifyPending.slice(0, VERIFY_PAGE);
          const { mutations, verify } = await this.readAll(
            ids.map((id) => ({ id, removed: true })),
            cp.lower,
          );
          yield page(
            {
              ...cp,
              verifyPending: cp.verifyPending.slice(VERIFY_PAGE),
              verifyLater: append(cp.verifyLater, verify),
              saved: null,
            },
            mutations,
          );
          continue;
        }
        if (cp.recovering) {
          const rows = this.o.ports.retainedPage(cp.verifyAfter, VERIFY_PAGE);
          if (rows.length) {
            const { mutations, verify } = await this.readAll(
              rows.map((r) => ({ id: r.nativeKey, removed: false })),
              cp.lower,
            );
            yield page(
              { ...cp, verifyAfter: rows.at(-1)!.id, verifyLater: append(cp.verifyLater, verify), saved: null },
              mutations,
            );
            continue;
          }
        }
        yield page(this.finish(cp), [], true);
        return;
      } else {
        return;
      }
    }
  }
}
