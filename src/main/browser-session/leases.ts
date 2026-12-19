import { PACING } from '../../shared/node/browser-session/pacing';
import { abortableSleep } from '../../shared/node/browser-session/clock';
import type { RequestTurns } from '../../shared/node/browser-session/requestTurns';
/** Main owns persistent feature targets. Grants serialize only users of the same target.
 * Exclusive sign-in, site-data holds and account disconnect still drain all affected grants.
 */
import { browserFeatureFor, tabForFeature, type BrowserFeature } from '../../shared/web/browserFeatures';
import type { FeatureTabKey } from './featureTabs';
import { checkConflict, connectionCheckLimit } from './checkPolicy';
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import type { Db } from '../../db/index';
import { browserAccountState } from '../../db/browser/browserAccounts';
import type { BrowserAccountKey, BrowserProvider } from '../../shared/web/browserSession';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { Clock } from './clock';
import type { BrowserRuntime } from './runtime';

export interface PageLease {
  turns?: RequestTurns;
  leaseId: string;
  targetId: string;
  release(): void;
}

export interface LeaseHold {
  release(): void;
}

export interface AcquireOptions {
  feature?: BrowserFeature;
  /**
   * Called when another request waits for this held lease. With no reason, a source or a write of the same account
   * waits: an acquisition run ends at its next committed page and releases the lease. With `sign-in`, a hold waits
   * (D3): the user waits for a window, so the run ends at its next request after a short time
   * (`YIELD_SIGN_IN_MS`). Each reason is given once at most; `sign-in` can come after the other. A lease without it
   * (a write) settles as it is.
   */
  onYield?: YieldCallback;
  /**
   * `check`: the check of an account that shows "Brief needs an update" (`updateCheck.ts`). Such an account gets no
   * lease for work, but it gets one for the check: its identity read, and the read of the source that stopped it
   * (`checkRuns.ts`). Both only read.
   */
  purpose?: LeasePurpose;
  /** An identity check. It declines an exclusive hold or a duplicate check. */
  background?: boolean;
}

export type LeasePurpose = 'work' | 'check';

/** Why a held lease is asked to yield: `sign-in` for a hold, nothing for a waiter of the same account. */
export type YieldReason = 'sign-in';
export type YieldCallback = (why?: YieldReason) => void;

/** How long a run keeps its account's page while another source of the same account waits for it. */
export const FAIR_SLICE_MS = 30_000;

export interface BrowserPageLeasesDeps {
  runtime: Pick<BrowserRuntime, 'start' | 'stop' | 'endpoint' | 'mode'>;
  clock: Clock;
  idleStopMs: number;
  /** The fair slice inside an account. Defaults to `FAIR_SLICE_MS`. */
  fairSliceMs?: number;
  isUsable(account: BrowserAccountKey, purpose?: LeasePurpose): boolean;
  /** Attaches to the running Chrome. Defaults to `attachBrowser`. */
  attach?(endpoint: string): Promise<AttachedBrowser>;
}

const FILE_GRANTS_PER_PAGE = 10;

interface Waiter {
  warmup: boolean;
  account: BrowserAccountKey;
  key: string;
  signal: AbortSignal;
  resolve(lease: PageLease): void;
  reject(error: Error): void;
  onAbort(): void;
  onYield?: YieldCallback;
  purpose: LeasePurpose;
  background: boolean;
  generation?: string;
}

export class BackgroundLeaseBusyError extends Error {
  constructor() {
    super('background-lease-busy');
    this.name = 'BackgroundLeaseBusyError';
  }
}

export class AccountNotUsableError extends Error {
  constructor(account: BrowserAccountKey) {
    super(`the ${account.provider} account is not usable in the browser session`);
    this.name = 'AccountNotUsableError';
  }
}

const tabKey = (account: BrowserAccountKey, feature?: BrowserFeature): string =>
  feature ? accountKey(account) + '\0' + tabForFeature(feature) : accountKey(account);
const accountKey = (account: BrowserAccountKey): string => `${account.provider}\u0000${account.accountKey}`;

/**
 * The usable rule of main's leases: an account is usable only while its browser account is `connected` (D7, D11). A
 * disconnected account has no row, so a scheduled check of it gets no page. The check of an account that needs an
 * update gets its page too: it only reads (`updateCheck.ts`, `checkRuns.ts`).
 */
export function browserAccountUsable(
  db: () => Db | undefined,
): (account: BrowserAccountKey, purpose?: LeasePurpose) => boolean {
  return (account, purpose = 'work') => {
    const open = db();
    if (open === undefined) return false;
    const state = browserAccountState(open, account);
    return state === 'connected' || (purpose === 'check' && state === 'needs-update');
  };
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new DOMException('The lease request was aborted', 'AbortError');
}

export class BrowserPageLeases {
  /** Main keeps these targets until the source or account changes. */
  private desired = new Map<string, FeatureTabKey>();
  private readonly retiring = new Set<string>();
  private readonly opening = new Set<string>();
  private warming: Promise<void> | null = null;
  private stopped = false;
  private retryTimer: unknown = null;
  private retryDelay = 1000;
  private readonly requestLanes = new Map<string, { tail: Promise<void>; due: number }>();
  private readonly teamsActions = new Set<string>();
  private maintenance: { owner: string; ready: () => void } | null = null;
  private readonly held = new Map<string, string>();
  /** The yield callback of each held lease that can yield and was not asked yet, by lease id. */
  private readonly yielders = new Map<string, YieldCallback>();
  /** Identity checks share a concurrency limit and yield to exclusive holds. */
  private readonly background = new Map<string, BrowserAccountKey>();
  /** The held leases that a hold has not asked yet. A lease stays here after a waiter of its account asked it. */
  private readonly holdYielders = new Map<string, YieldCallback>();
  private readonly waiters: Waiter[] = [];
  /** The count of writes that wait outside the leases (`urgeYield`), by account key. */
  private readonly urgent = new Map<string, number>();
  private readonly pendingHolds: Array<(hold: LeaseHold) => void> = [];
  /** Callers that wait until an account holds no lease. */
  private readonly releaseWaiters: Array<{ key: string; resolve(): void }> = [];
  private holdActive = false;
  /** Providers whose leases wait, and the count of blocks of each. */
  private readonly blocked = new Map<BrowserProvider, number>();
  /** The page of each feature, valid only for the Chrome run of `endpoint`. */
  private readonly fileGrants = new WeakMap<Page, number>();
  private readonly pages = new Map<string, { endpoint: string; targetId: string; page: Page }>();
  private attached: { endpoint: string; browser: Promise<AttachedBrowser> } | null = null;
  private idleTimer: unknown = null;
  /** When each held lease was granted, by lease id: the start of its fair slice. */
  private readonly grantedAt = new Map<string, number>();
  private fairTimer: { handle: unknown; at: number } | null = null;
  private stopping: Promise<void> | null = null;

  constructor(private readonly deps: BrowserPageLeasesDeps) {}

  /** Refresh the enabled set. A generation change retires the old page only after its active grant settles. */
  reconcile(tabs: readonly FeatureTabKey[]): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const next = new Map(tabs.map((tab) => [tabKey(tab, tab.feature), tab]));
    for (const [key, previous] of this.desired) {
      if (next.get(key)?.generation === previous.generation) continue;
      if (this.held.has(key)) this.retiring.add(key);
      else this.retire(key);
    }
    this.desired = next;
    if (next.size) this.cancelIdleStop();
    else {
      this.cancelRetry();
      this.scheduleIdleStop();
    }
    return this.warm();
  }

  private retire(key: string): void {
    this.retiring.delete(key);
    const known = this.pages.get(key);
    this.pages.delete(key);
    if (known) void known.page.close().catch(() => undefined);
  }

  private cancelRetry(): void {
    if (this.retryTimer !== null) this.deps.clock.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.retryDelay = 1000;
  }

  private retry(): void {
    if (this.retryTimer !== null || this.stopped || !this.desired.size) return;
    this.retryTimer = this.deps.clock.setTimeout(() => {
      this.retryTimer = null;
      void this.warm();
    }, this.retryDelay);
    this.retryDelay = Math.min(60000, this.retryDelay * 2);
  }

  private warm(): Promise<void> {
    if (this.warming) return this.warming;
    if (
      this.stopped ||
      this.holdActive ||
      this.pendingHolds.length ||
      this.blocked.size ||
      this.retryTimer !== null ||
      !this.desired.size
    )
      return Promise.resolve();
    const next = async () => {
      while (
        !this.stopped &&
        !this.holdActive &&
        !this.pendingHolds.length &&
        !this.blocked.size &&
        this.retryTimer === null
      ) {
        const entry = [...this.desired].find(
          ([key, tab]) =>
            tab.feature !== 'verify' &&
            !this.held.has(key) &&
            !this.opening.has(key) &&
            this.pages.get(key)?.endpoint !== this.deps.runtime.endpoint(),
        );
        if (!entry) return;
        const [key, tab] = entry;
        this.opening.add(key);
        try {
          const grant = await this.enqueue(tab, new AbortController().signal, { feature: tab.feature }, true);
          grant.release();
        } catch {
          this.retry();
          return;
        } finally {
          this.opening.delete(key);
        }
      }
    };
    const run = Promise.all([next(), next()]).then(() => undefined);
    this.warming = run;
    void run.finally(() => {
      if (this.warming === run) this.warming = null;
    });
    return run;
  }

  /** Aggregate counts only. Neither account keys nor target IDs leave the broker. */
  tabCounts(): { enabled: number; open: number } {
    let open = 0;
    for (const key of this.desired.keys()) if (this.pages.get(key)?.endpoint === this.deps.runtime.endpoint()) open++;
    return { enabled: this.desired.size, open };
  }

  /** True while a lease is held, a request waits or a hold is active or waiting. */
  busy(): boolean {
    return (
      this.held.size > 0 ||
      this.waiters.length > 0 ||
      this.holdActive ||
      this.pendingHolds.length > 0 ||
      this.blocked.size > 0
    );
  }

  acquire(account: BrowserAccountKey, signal: AbortSignal, o: AcquireOptions = {}): Promise<PageLease> {
    return this.enqueue(account, signal, o, false);
  }

  private enqueue(
    account: BrowserAccountKey,
    signal: AbortSignal,
    o: AcquireOptions,
    warmup: boolean,
  ): Promise<PageLease> {
    if (signal.aborted) return Promise.reject(abortError(signal));
    const purpose = o.purpose ?? 'work';
    const feature = o.feature ?? (purpose === 'check' ? 'verify' : undefined);
    const key = tabKey(account, feature);
    if (
      this.stopped ||
      (feature && (!browserFeatureFor(account.provider, feature) || (feature === 'verify' && purpose !== 'check')))
    )
      return Promise.reject(new AccountNotUsableError(account));
    const generation = this.desired.get(key)?.generation;
    if (!this.deps.isUsable(account, purpose)) return Promise.reject(new AccountNotUsableError(account));
    if (o.background) {
      if (purpose !== 'check' || !o.onYield) return Promise.reject(new Error('background-check-requires-yield'));
      if (
        (this.held.has(key) && !this.opening.has(key)) ||
        this.background.size >= connectionCheckLimit('startup') ||
        [...this.background.values()].some((other) => checkConflict(account, other)) ||
        this.waiters.some((w) => w.key === key) ||
        this.holdActive ||
        this.pendingHolds.length > 0 ||
        this.blocked.has(account.provider) ||
        this.stopping ||
        this.deps.runtime.mode() === 'visible'
      )
        return Promise.reject(new BackgroundLeaseBusyError());
    }
    this.cancelIdleStop();
    return new Promise<PageLease>((resolve, reject) => {
      const waiter: Waiter = {
        warmup,
        account,
        key,
        signal,
        resolve,
        reject,
        purpose,
        background: o.background === true,
        ...(generation !== undefined ? { generation } : {}),
        ...(o.onYield ? { onYield: o.onYield } : {}),
        onAbort: () => {
          const index = this.waiters.indexOf(waiter);
          if (index < 0) return;
          this.waiters.splice(index, 1);
          reject(abortError(signal));
          this.pump();
        },
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      this.waiters.push(waiter);
      this.pump();
    });
  }

  holdAll(): Promise<LeaseHold> {
    this.cancelIdleStop();
    this.yieldBackground('sign-in');
    return new Promise<LeaseHold>((resolve) => {
      this.pendingHolds.push(resolve);
      this.pump();
    });
  }

  /**
   * Grants no lease of `providers` and no hold until `until` settles. Leases of other providers continue. The task
   * that `until` tracks uses Chrome outside the leases, so a hold, which restarts Chrome, waits for it too.
   */
  blockProviders(providers: readonly BrowserProvider[], until: Promise<unknown>): void {
    if (providers.length === 0) return;
    this.cancelIdleStop();
    this.yieldBackground();
    for (const provider of providers) this.blocked.set(provider, (this.blocked.get(provider) ?? 0) + 1);
    const unblock = (): void => {
      for (const provider of providers) {
        const left = (this.blocked.get(provider) ?? 1) - 1;
        if (left > 0) this.blocked.set(provider, left);
        else this.blocked.delete(provider);
      }
      this.pump();
    };
    until
      .then(unblock, unblock)
      .then(() => this.warm())
      .catch(() => undefined);
  }

  /**
   * A write of `account` waits outside the leases: the WhatsApp lane holds it behind a history or media turn. Until the
   * returned function is called, the account's held run that can yield is asked at once, as for a waiting write, and so
   * is a run that gets the page in that time. The ask grants nothing and holds no page.
   */
  urgeYield(account: BrowserAccountKey): () => void {
    const key = accountKey(account);
    this.urgent.set(key, (this.urgent.get(key) ?? 0) + 1);
    this.yieldToWaiters();
    let withdrawn = false;
    return () => {
      if (withdrawn) return;
      withdrawn = true;
      const left = (this.urgent.get(key) ?? 1) - 1;
      if (left > 0) this.urgent.set(key, left);
      else this.urgent.delete(key);
    };
  }

  /**
   * Resolves when `account` holds no lease. Disconnect calls it after the account stopped being usable, so no new
   * lease is granted to it and its request in flight settles.
   */
  whenReleased(account: BrowserAccountKey): Promise<void> {
    const key = accountKey(account);
    if (!this.accountHeld(key)) return Promise.resolve();
    return new Promise<void>((resolve) => this.releaseWaiters.push({ key, resolve }));
  }

  private accountHeld(key: string): boolean {
    return [...this.held.keys()].some((k) => k === key || k.startsWith(key + '\0'));
  }

  /** The page of a held lease, through main's own attachment. */
  async pageOf(lease: PageLease): Promise<Page> {
    const endpoint = this.deps.runtime.endpoint();
    if (!endpoint) throw new Error('Chrome is not running');
    if (![...this.held].some(([key, id]) => id === lease.leaseId && this.pages.get(key)?.targetId === lease.targetId))
      throw Error('stale-browser-lease');
    return (await this.attachment(endpoint)).pageByTarget(lease.targetId);
  }

  /** Cancels the idle stop and ends main's attachment. The caller stops the runtime. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    this.cancelRetry();
    this.desired.clear();
    for (const waiter of this.waiters.splice(0)) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.reject(new AccountNotUsableError(waiter.account));
    }
    this.cancelIdleStop();
    this.cancelFairTimer();
    this.pages.clear();
    await this.detach();
  }

  /** Grants what can be granted now. Runs after every change of state. */
  private pump(): void {
    if (this.stopped) return;
    if (this.holdActive) return;
    const nextHold = this.pendingHolds[0];
    if (nextHold && this.blocked.size > 0) return;
    if (nextHold) {
      // A waiting hold blocks every new grant, so the held leases drain. Each held lease that can yield is asked to.
      if (this.held.size > 0) {
        for (const [leaseId, onYield] of [...this.holdYielders]) {
          this.holdYielders.delete(leaseId);
          this.yielders.delete(leaseId);
          onYield('sign-in');
        }
        return;
      }
      this.pendingHolds.shift();
      this.holdActive = true;
      let released = false;
      nextHold({
        release: () => {
          if (released) return;
          released = true;
          this.holdActive = false;
          void this.warm();
          this.pump();
        },
      });
      return;
    }
    for (const waiter of [...this.waiters]) {
      const teamsAction = /\0teams\.(send|edit|delete)$/.test(waiter.key);
      if (teamsAction && this.maintenance) continue;
      if (this.held.has(waiter.key) || this.blocked.has(waiter.account.provider)) continue;
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (!this.valid(waiter)) {
        waiter.reject(new AccountNotUsableError(waiter.account));
        continue;
      }
      const leaseId = randomUUID();
      this.held.set(waiter.key, leaseId);
      if (teamsAction) this.teamsActions.add(leaseId);
      if (waiter.background) this.background.set(leaseId, waiter.account);
      void this.grant(waiter, leaseId);
    }
    this.yieldToWaiters();
    this.scheduleIdleStop();
  }

  private yieldBackground(why?: YieldReason): void {
    for (const leaseId of this.background.keys()) {
      const onYield = this.yielders.get(leaseId);
      if (!onYield) continue;
      this.yielders.delete(leaseId);
      this.holdYielders.delete(leaseId);
      onYield(why);
    }
  }

  /**
   * Asks each held lease that can yield, and that has held its page for the fair slice, to yield when another request
   * of the same account waits. Sets a timer for the next lease whose slice has not ended yet.
   */
  private yieldToWaiters(): void {
    const now = this.deps.clock.now();
    const slice = this.deps.fairSliceMs ?? FAIR_SLICE_MS;
    let next = Number.POSITIVE_INFINITY;
    const priorityKeys = new Set<string>();
    for (const account of this.urgent.keys()) {
      priorityKeys.add(account);
      for (const key of this.held.keys()) if (key.startsWith(account + '\0whatsapp.')) priorityKeys.add(key);
    }
    for (const key of new Set([...this.waiters.map((waiter) => waiter.key), ...priorityKeys])) {
      const leaseId = this.held.get(key);
      const onYield = leaseId === undefined ? undefined : this.yielders.get(leaseId);
      if (leaseId === undefined || !onYield) continue;
      // A waiter that cannot yield (a write, or a read for the user) gets no slice to wait out: the run is asked at once
      // and ends at its next committed page (task 17.13). A write that waits outside the leases counts the same.
      const urgent = priorityKeys.has(key) || this.waiters.some((waiter) => waiter.key === key && !waiter.onYield);
      const ends = urgent ? now : (this.grantedAt.get(leaseId) ?? now) + slice;
      if (ends > now) {
        next = Math.min(next, ends);
        continue;
      }
      this.yielders.delete(leaseId);
      onYield();
    }
    if (next === Number.POSITIVE_INFINITY || (this.fairTimer && this.fairTimer.at <= next)) return;
    this.cancelFairTimer();
    const at = next;
    this.fairTimer = {
      at,
      handle: this.deps.clock.setTimeout(() => {
        if (this.fairTimer?.at !== at) return;
        this.fairTimer = null;
        this.pump();
      }, at - now),
    };
  }

  private cancelFairTimer(): void {
    if (!this.fairTimer) return;
    this.deps.clock.clearTimeout(this.fairTimer.handle);
    this.fairTimer = null;
  }

  // Pace after acquiring a turn. Provider delays belong to the identity, including across process boundaries.
  private requestTurns(waiter: Waiter, id: string): RequestTurns & { dispose(): void } {
    const key = accountKey(waiter.account);
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, waiter.signal]);
    const clock = this.deps.clock;
    let finish: ((retry?: number) => void) | undefined;
    const end: RequestTurns['end'] = (kind, retry) => {
      if (kind === 'maintenance') {
        if (this.maintenance?.owner === id) {
          this.maintenance.ready();
          this.maintenance = null;
          this.pump();
        }
      } else {
        finish?.(retry);
        finish = undefined;
      }
    };
    const begin: RequestTurns['begin'] = async (kind) => {
      signal.throwIfAborted();
      if (!this.valid(waiter) || this.held.get(waiter.key) !== id) throw new AccountNotUsableError(waiter.account);
      if (kind === 'maintenance') {
        if (!waiter.key.endsWith('\0teams.history') || this.maintenance) throw Error('teams-origin-busy');
        await new Promise<void>((resolve) => {
          this.maintenance = { owner: id, ready: resolve };
          if (!this.teamsActions.size) resolve();
        });
        signal.throwIfAborted();
        return;
      }
      if (finish) throw Error('request-already-active');
      const lane = this.requestLanes.get(key) ?? { tail: Promise.resolve(), due: 0 };
      this.requestLanes.set(key, lane);
      const previous = lane.tail;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      lane.tail = previous.then(() => held);
      let started = false;
      const complete = (retry?: number) => {
        if (started && retry !== undefined) lane.due = Math.max(lane.due, clock.now() + retry);
        release();
      };
      finish = complete;
      try {
        await new Promise<void>((resolve, reject) => {
          const cancel = () => reject(abortError(signal));
          signal.addEventListener('abort', cancel, { once: true });
          void previous.then(() => {
            signal.removeEventListener('abort', cancel);
            resolve();
          });
        });
        signal.throwIfAborted();
        const delay = lane.due - clock.now();
        if (delay > 0) await abortableSleep(clock, delay, signal);
        signal.throwIfAborted();
        if (finish !== complete || !this.valid(waiter)) throw new AccountNotUsableError(waiter.account);
        lane.due = clock.now() + PACING[waiter.account.provider].delayMs;
        started = true;
      } catch (error) {
        complete();
        throw error;
      }
    };
    return {
      begin,
      end,
      dispose: () => {
        abort.abort();
        end('request');
        end('maintenance');
      },
    };
  }

  private valid(waiter: Waiter): boolean {
    return (
      !this.stopped &&
      this.deps.isUsable(waiter.account, waiter.purpose) &&
      (waiter.generation === undefined || this.desired.get(waiter.key)?.generation === waiter.generation)
    );
  }

  private async grant(waiter: Waiter, leaseId: string): Promise<void> {
    let targetId: string;
    try {
      targetId = await this.pageFor(waiter.key);
    } catch (error) {
      this.releaseSlot(waiter.key, leaseId);
      waiter.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (!this.valid(waiter)) {
      this.retiring.add(waiter.key);
      this.releaseSlot(waiter.key, leaseId);
      waiter.reject(new AccountNotUsableError(waiter.account));
      return;
    }
    if (waiter.signal.aborted) {
      this.releaseSlot(waiter.key, leaseId);
      waiter.reject(abortError(waiter.signal));
      return;
    }
    this.grantedAt.set(leaseId, this.deps.clock.now());
    const turns = this.requestTurns(waiter, leaseId);
    waiter.resolve({
      leaseId,
      targetId,
      turns,
      release: () => {
        turns.dispose();
        this.releaseSlot(waiter.key, leaseId, waiter);
      },
    });
    if (!waiter.onYield || this.held.get(waiter.key) !== leaseId) return;
    if (waiter.background) {
      this.yielders.set(leaseId, waiter.onYield);
      this.holdYielders.set(leaseId, waiter.onYield);
      if (this.pendingHolds.length > 0) this.yieldBackground('sign-in');
      return;
    }
    // A hold that started to wait while this grant opened the page asks at once.
    if (this.pendingHolds.length > 0 && !this.holdActive) waiter.onYield('sign-in');
    else {
      this.yielders.set(leaseId, waiter.onYield);
      this.holdYielders.set(leaseId, waiter.onYield);
      // A source of the same account that waits already starts the fair slice of this grant.
      this.yieldToWaiters();
    }
  }

  private releaseSlot(key: string, leaseId: string, completed?: Waiter): void {
    if (this.held.get(key) !== leaseId) return;
    this.held.delete(key);
    if (this.teamsActions.delete(leaseId) && !this.teamsActions.size) this.maintenance?.ready();
    this.yielders.delete(leaseId);
    this.background.delete(leaseId);
    this.holdYielders.delete(leaseId);
    this.grantedAt.delete(leaseId);
    const feature = key.split('\0')[2];
    const page = this.pages.get(key)?.page;
    if (feature === 'verify') this.retire(key);
    else if (page && completed && !completed.warmup && feature?.endsWith('.files')) {
      // One file grant covers one queue job. Wait for release even when the job is cancelled.
      const count = (this.fileGrants.get(page) ?? 0) + 1;
      if (completed.signal.aborted || count >= FILE_GRANTS_PER_PAGE) this.retire(key);
      else this.fileGrants.set(page, count);
    }
    if (this.retiring.has(key)) this.retire(key);
    for (const waiter of this.releaseWaiters.filter((w) => !this.accountHeld(w.key))) {
      this.releaseWaiters.splice(this.releaseWaiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    this.pump();
    if (!this.pages.has(key) && this.desired.has(key)) void this.warm();
  }

  /** The target id of the feature page in the running hidden Chrome. Opens the page if necessary. */
  private async pageFor(key: string): Promise<string> {
    await this.stopping;
    const { endpoint } = await this.deps.runtime.start('hidden');
    const browser = await this.attachment(endpoint);
    const known = this.pages.get(key);
    if (known?.endpoint === endpoint && (await browser.pages()).some((entry) => entry.targetId === known.targetId))
      return known.targetId;
    const { targetId, page } = await browser.newPage();
    if (this.stopped) {
      await page.close().catch(() => undefined);
      throw Error('browser-session-stopped');
    }
    this.pages.set(key, { endpoint, targetId, page });
    const lost = () => {
      if (this.pages.get(key)?.page !== page) return;
      this.pages.delete(key);
      if (this.desired.has(key)) this.retry();
    };
    page.once('close', lost);
    page.once('crash', () => {
      lost();
      void page.close().catch(() => undefined);
    });
    return targetId;
  }

  private attachment(endpoint: string): Promise<AttachedBrowser> {
    if (this.attached?.endpoint === endpoint) return this.attached.browser;
    void this.detach();
    const browser = (this.deps.attach ?? attachBrowser)(endpoint);
    const entry = { endpoint, browser };
    this.attached = entry;
    browser.catch(() => {
      if (this.attached === entry) this.attached = null;
    });
    return browser;
  }

  private async detach(): Promise<void> {
    const previous = this.attached;
    this.attached = null;
    if (!previous) return;
    try {
      await (await previous.browser).close();
    } catch {
      // The attachment is gone already.
    }
  }

  private scheduleIdleStop(): void {
    if (
      this.stopped ||
      this.desired.size ||
      this.busy() ||
      this.idleTimer !== null ||
      this.deps.runtime.mode() === 'stopped'
    )
      return;
    this.idleTimer = this.deps.clock.setTimeout(() => {
      this.idleTimer = null;
      if (this.desired.size || this.busy()) return;
      const stopping = this.idleStop();
      this.stopping = stopping;
      void stopping.finally(() => {
        if (this.stopping === stopping) this.stopping = null;
      });
    }, this.deps.idleStopMs);
  }

  private cancelIdleStop(): void {
    if (this.idleTimer === null) return;
    this.deps.clock.clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private async idleStop(): Promise<void> {
    this.pages.clear();
    await this.detach();
    await this.deps.runtime.stop();
  }
}
