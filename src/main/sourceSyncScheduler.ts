import type { SyncBlockedReason } from '../db/source/sourceSyncSchedule';
import { SOURCE_KINDS, type SourceKind } from '../source/contract';
import { descriptorMap, SOURCE_DESCRIPTORS, type SourceLane } from '../shared/web/sourceDescriptors';
import type { AccountSyncOutcome } from './workers/backfill-protocol';
import { describeSyncError } from './sourceSyncErrors';

/**
 * Operations on one lane run one at a time; lanes run side by side. WhatsApp has
 * two of its own (add-whatsapp-source): its checks and older-history requests
 * wait on the network and the phone for minutes, so they must not hold up the
 * local Apple sources, and its media downloads take no store lock, so they run
 * beside them instead of after. Obsidian has its own too (add-obsidian-source
 * D95): a large vault's walk never waits behind, or delays, mail and messages.
 * Slack has two (add-slack-source): its checks wait on Slack at a fixed pace
 * (D119), and its file downloads run beside them, like WhatsApp's; both are
 * one queue per workspace (`laneQueue`), so workspaces never wait on each other. Its custom emoji runs
 * (add-slack-custom-emoji-images) have a third, `slack-emoji`, so they never hold up a check or a download.
 */
export type SyncLane = SourceLane | 'whatsapp-files' | 'slack-files' | 'slack-emoji';
export const SYNC_LANES: readonly SyncLane[] = [
  'local',
  'google',
  'microsoft',
  'whatsapp',
  'whatsapp-files',
  'obsidian',
  'slack',
  'slack-files',
  'slack-emoji',
];
/**
 * Derived from the ONE owner of a source's lane, SOURCE_DESCRIPTORS. The
 * coordinator adds only the runs whose
 * lane is not their source kind's: WhatsApp's and Slack's downloads
 * (`whatsapp-files`, `slack-files`).
 */
export const SOURCE_SYNC_LANE: Record<SourceKind, SyncLane> = descriptorMap((kind) => SOURCE_DESCRIPTORS[kind].lane);
/**
 * Lanes that are one queue PER ACCOUNT: Google's and Slack's. Each Google app
 * of each account waits on Google's network on its own, so Gmail, Calendar,
 * Contacts and Drive import side by side, and a second account never waits for
 * the first (show-import-progress D6); a Google source account is one app of
 * one Google account, so its queue is `google:<sourceAccountId>`. The gog
 * process budget keeps Gmail's fan-out at today's bound (gogProcessBudget.ts).
 * Each Slack workspace is its own Slack session at its own pace (D119), so one
 * workspace's long first import never holds up another's check or sign-in;
 * one request in flight per workspace is `withSlackHelperTurn`'s rule, and one
 * operation per account is the execution key's. Every other lane is one queue
 * for all its accounts.
 */
const PER_ACCOUNT_LANES = ['google', 'slack', 'slack-files', 'slack-emoji'] as const satisfies readonly SyncLane[];
type PerAccountLane = (typeof PER_ACCOUNT_LANES)[number];
/** The queue an operation waits in: its lane, or `<lane>:<accountId>` on a per-account lane. Operations of one queue run one at a time. */
export type LaneQueue = SyncLane | `mail-files:${string}` | `${PerAccountLane}:${string}`;
export function laneQueue(lane: SyncLane, accountId: string | undefined): LaneQueue {
  const perAccount = (PER_ACCOUNT_LANES as readonly SyncLane[]).includes(lane);
  if (perAccount && accountId === undefined) throw new Error(`lane ${lane} needs an account`);
  return perAccount ? `${lane as PerAccountLane}:${accountId!}` : lane;
}
export interface SyncKey {
  accountId: string;
  /** Store-wide drivers use one exclusion key for all accounts in that store. */
  executionKey: string;
  lane: SyncLane;
  generation: number;
}
export interface SyncDue extends SyncKey {
  nextEligibleAt: number;
  failureCount: number;
  cadenceMs: number;
  blockedReason: SyncBlockedReason | null;
}
/**
 * The conversations a run reads (messaging-polish D6): a hint that narrows the run. It never changes ownership: the
 * request waits for, or joins, the account's one run. Native conversation ids, as each source names them.
 */
export interface SyncScope {
  conversations: readonly string[];
}
export interface SyncTrigger extends SyncKey {
  priority: 'automatic' | 'manual';
  /** Absent: the whole account. */
  scope?: SyncScope;
}
export type SyncRunResult =
  | { state: 'completed'; reconciliationDueAt?: number; accountOutcomes?: readonly AccountSyncOutcome[] }
  | { state: 'yielded'; reconciliationDueAt?: number; accountOutcomes?: readonly AccountSyncOutcome[] }
  | {
      state: 'failed';
      retryAfterMs?: number;
      errorCode?: string;
      recoveryOperation?: string;
      accountOutcomes?: readonly AccountSyncOutcome[];
    }
  | { state: 'blocked'; reason: SyncBlockedReason; errorCode?: string; accountOutcomes?: readonly AccountSyncOutcome[] }
  /**
   * The source asked not to be checked before `notBefore` and checked nothing
   * (Slack's 15-minute pause, D119): no success and no failure. The next check
   * is planned then; the failure count, last success and error stay as they were.
   */
  | { state: 'deferred'; notBefore: number };

export interface SyncClock {
  now(): number;
  setTimeout(fn: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  random(): number;
}
export interface SyncSchedulerPort {
  due(): readonly SyncDue[];
  /** Called only after ownership is acquired; the port must fence persistence by generation. */
  attempt(key: SyncKey, now: number): boolean;
  run(key: SyncTrigger): Promise<SyncRunResult>;
  /**
   * D10: a key that must not start now (compose holds the Gmail account). It stays queued, costs its lane nothing,
   * and starts at the first drain after it stops being held (main wakes the scheduler when a hold ends).
   */
  held?(key: SyncKey): boolean;
  settle(key: SyncKey, result: SyncRunResult, nextEligibleAt: number, now: number): void;
}

const MAX_TIMER_MS = 60_000;
const INITIAL_RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60_000;
const MANUAL_AGING_MS = 30_000;

/** Retry delay after `failures` consecutive failures: 30 s doubling to 30 min, with ±10% jitter. */
export function retryDelayMs(failures: number, random: number): number {
  const retry = Math.min(MAX_RETRY_MS, INITIAL_RETRY_MS * 2 ** Math.min(Math.max(failures, 1) - 1, 16));
  return Math.round(retry * (0.9 + random * 0.2));
}

/** One process-local owner for finite source cycles. Durable progress lives in the port. */
export class SourceSyncScheduler {
  private readonly pending = new Map<string, SyncTrigger & { enqueuedAt: number }>();
  private readonly busy = new Set<string>();
  private readonly active = new Map<string, SyncTrigger>();
  private readonly lanes = new Set<LaneQueue>();
  private readonly failures = new Map<string, number>();
  private timer: unknown;
  private stopped = true;
  private draining = false;
  private lastNow = -Infinity;

  constructor(
    private readonly clock: SyncClock,
    private readonly port: SyncSchedulerPort,
  ) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.tick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
    // In-flight ownership is held until the run settles, even during sleep.
  }

  /** A wake coalesces missed intervals rather than enqueuing one per interval. */
  wake(): void {
    if (this.stopped) return;
    this.tick();
  }

  remove(executionKey: string): void {
    this.pending.delete(executionKey);
    this.failures.delete(executionKey);
    this.planTimer();
  }

  removePrefix(prefix: string): void {
    for (const key of new Set([...this.pending.keys(), ...this.failures.keys()]))
      if (key.startsWith(prefix)) this.remove(key);
  }

  /**
   * The source of the operation holding the queue this account's pending
   * operation waits in, when it is another source's (show-import-progress D3):
   * after the Google split, only Apple's shared `local` queue does this.
   */
  waitingBehind(accountId: string): SourceKind | null {
    const waiting = [...this.pending.values()].find((item) => item.accountId === accountId);
    if (!waiting) return null;
    const queue = queueOf(waiting);
    const holder = [...this.active.values()].find((item) => queueOf(item) === queue);
    if (!holder) return null;
    const source = sourceOfKey(holder.executionKey);
    return source !== null && source !== sourceOfKey(waiting.executionKey) ? source : null;
  }

  stateFor(accountId: string): 'queued' | 'checking' | null {
    if ([...this.active.values()].some((item) => item.accountId === accountId)) return 'checking';
    if ([...this.pending.values()].some((item) => item.accountId === accountId)) return 'queued';
    return null;
  }

  /**
   * One pending entry per execution key. A request of the same generation merges into it: a manual request raises its
   * priority, the conversations of two scoped requests join, and a request without a scope widens it to the whole
   * account. A request of another generation replaces it (the port's attempt drops a stale one).
   */
  request(key: SyncTrigger): void {
    if (this.stopped) return;
    const previous = this.pending.get(key.executionKey);
    if (!previous || previous.generation !== key.generation) {
      this.pending.set(key.executionKey, { ...key, enqueuedAt: this.now() });
    } else {
      const base = key.priority === 'manual' ? { ...key, enqueuedAt: this.now() } : previous;
      const { scope: _scope, ...entry } = base;
      const scope = mergeScope(previous.scope, key.scope);
      this.pending.set(key.executionKey, { ...entry, ...(scope ? { scope } : {}) });
    }
    this.drain();
  }

  private now(): number {
    // A backwards wall clock must not manufacture infinite immediate retries.
    this.lastNow = Math.max(this.lastNow, this.clock.now());
    return this.lastNow;
  }

  private tick(): void {
    if (this.stopped) return;
    try {
      const now = this.now();
      const rows = this.port.due();
      this.refreshFailures(rows);
      for (const due of rows) {
        if (due.blockedReason === null && due.nextEligibleAt <= now)
          this.request({
            accountId: due.accountId,
            executionKey: due.executionKey,
            lane: due.lane,
            generation: due.generation,
            priority: 'automatic',
          });
      }
      this.drain();
    } catch (error) {
      // A transient database fault (SQLITE_BUSY) must not stop automatic checks until resume.
      logSchedulerFault('tick', error);
    } finally {
      this.planTimer();
    }
  }

  private drain(): void {
    if (this.draining || this.stopped) return;
    this.draining = true;
    try {
      // Each queue (a lane, or one account's queue on a per-account lane) with work waiting.
      for (const lane of new Set([...this.pending.values()].map(queueOf))) {
        if (this.lanes.has(lane)) continue;
        const now = this.now();
        const candidates = [...this.pending.values()].filter(
          (item) => queueOf(item) === lane && !this.busy.has(item.executionKey) && !this.port.held?.(item),
        );
        // A waiting automatic item ages past repeated user actions; ties are FIFO.
        candidates.sort((a, b) => {
          const score = (item: typeof a): number =>
            item.priority === 'manual' ? 1 : (now - item.enqueuedAt) / MANUAL_AGING_MS;
          return score(b) - score(a) || a.enqueuedAt - b.enqueuedAt || a.executionKey.localeCompare(b.executionKey);
        });
        // A stale head (Disconnect/Reimport since it was queued) must not cost
        // the lane this drain: fall through to the next candidate.
        let item: (typeof candidates)[number] | undefined;
        for (const candidate of candidates) {
          this.pending.delete(candidate.executionKey);
          if (this.port.attempt(candidate, now)) {
            item = candidate;
            break;
          }
        }
        if (!item) continue;
        this.busy.add(item.executionKey);
        this.active.set(item.executionKey, item);
        this.lanes.add(lane);
        let run: Promise<SyncRunResult>;
        try {
          run = this.port.run(item);
        } catch (error) {
          run = Promise.reject(error);
        }
        void run.then(
          (result) => this.finish(item, result),
          () => this.finish(item, { state: 'failed' }),
        );
      }
    } finally {
      this.draining = false;
    }
  }

  private finish(item: SyncTrigger, result: SyncRunResult): void {
    this.busy.delete(item.executionKey);
    this.active.delete(item.executionKey);
    this.lanes.delete(queueOf(item));
    // A tick during this run is already satisfied by its terminal result.
    // Explicit reimport intent, however, must survive the running operation. A scoped run read only its
    // conversations, so it satisfies no whole-account tick.
    if (
      !item.scope &&
      (result.state === 'completed' || result.state === 'deferred') &&
      this.pending.get(item.executionKey)?.priority === 'automatic'
    )
      this.pending.delete(item.executionKey);
    try {
      const now = this.now();
      try {
        this.refreshFailures(this.port.due());
      } catch (error) {
        logSchedulerFault('refresh', error);
      }
      const previous = this.failures.get(item.executionKey) ?? 0;
      const failures = result.state === 'failed' ? previous + 1 : result.state === 'deferred' ? previous : 0;
      this.failures.set(item.executionKey, failures);
      const random = this.clock.random();
      const row =
        result.state === 'completed'
          ? this.port.due().find((due) => due.executionKey === item.executionKey)
          : undefined;
      const next =
        // A completed scoped run keeps the account's planned ordinary check.
        item.scope && result.state === 'completed' && row
          ? row.nextEligibleAt
          : result.state === 'failed'
            ? now + Math.max(retryDelayMs(failures, random), result.retryAfterMs ?? 0)
            : result.state === 'yielded'
              ? now
              : result.state === 'deferred'
                ? Math.max(now, result.notBefore)
                : now + Math.round((row?.cadenceMs ?? MAX_TIMER_MS) * (0.9 + random * 0.2));
      this.port.settle(item, result, next, now);
    } catch (error) {
      logSchedulerFault('settle', error);
    }
    if (this.stopped) return;
    try {
      this.drain();
    } catch (error) {
      logSchedulerFault('drain', error);
    } finally {
      this.planTimer();
    }
  }

  /**
   * The durable count is the truth the next backoff grows from. A manual
   * Reimport or a new generation resets it outside this scheduler, so a lower
   * stored count replaces the remembered one (a store key takes its highest
   * member's count).
   */
  private refreshFailures(rows: readonly SyncDue[]): void {
    const stored = new Map<string, number>();
    for (const row of rows) stored.set(row.executionKey, Math.max(stored.get(row.executionKey) ?? 0, row.failureCount));
    for (const [key, count] of stored) {
      const known = this.failures.get(key);
      if (known === undefined || count < known) this.failures.set(key, count);
    }
  }

  private planTimer(): void {
    if (this.timer !== undefined) this.clock.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped) return;
    const now = this.now();
    let next = Infinity;
    try {
      next = this.port
        .due()
        .filter(
          (due) =>
            due.blockedReason === null &&
            !this.busy.has(due.executionKey) &&
            !this.pending.has(due.executionKey) &&
            !this.lanes.has(queueOf(due)),
        )
        .reduce((min, due) => Math.min(min, due.nextEligibleAt), Infinity);
    } catch (error) {
      // Re-arm at the ceiling so a failed read is retried rather than ending the loop.
      logSchedulerFault('plan', error);
    }
    // Even on a clock rollback, wait at least one turn and re-evaluate.
    const delay = Number.isFinite(next) ? Math.max(1, Math.min(MAX_TIMER_MS, next - now)) : MAX_TIMER_MS;
    this.timer = this.clock.setTimeout(() => {
      this.timer = undefined;
      this.tick();
    }, delay);
  }
}

/** The source kind an execution key belongs to (`${kind}:…`). */
function sourceOfKey(executionKey: string): SourceKind | null {
  return [...SOURCE_KINDS].sort((a, b) => b.length - a.length).find((kind) => executionKey.startsWith(kind)) ?? null;
}

/** The scope of two merged requests: their conversations joined, or the whole account when either has no scope. */
function mergeScope(a: SyncScope | undefined, b: SyncScope | undefined): SyncScope | undefined {
  if (!a || !b) return undefined;
  return { conversations: [...new Set([...a.conversations, ...b.conversations])] };
}

function queueOf(key: SyncKey): LaneQueue {
  return laneQueue(key.lane, key.accountId);
}

/** Fault codes only: a database or port error may carry paths or record text. */
function logSchedulerFault(stage: string, error: unknown): void {
  console.warn(`[source-sync] ${stage} failed`, describeSyncError(error));
}
