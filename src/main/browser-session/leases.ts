/**
 * Page leases (add-browser-session-sources D1, D2). Brief uses 1 page for each account and 1 request at a time
 * for each account, and main is the one owner of that rule. A process uses an account's page only while it
 * holds that account's lease, and the lease names the page by its DevTools target id.
 *
 * - `acquire` starts Chrome hidden when it is stopped and opens the account's page on first use. Leases of 1
 *   account are granted one after the other. Leases of different accounts do not wait for each other.
 * - `holdAll` waits until every held lease is released and then grants no lease until the hold is released.
 *   A visible sign-in uses it, so hidden work waits and does not fail (D3).
 * - Fair inside an account: the sources of 1 account share its 1 page. When another request of the same account waits
 *   and the held lease has held the page for `fairSliceMs`, the held lease that can yield is asked to yield, the same
 *   yield that a waiting sign-in uses (D3). The run ends at its next committed page (`runYieldingBrowserWork`), the
 *   waiter gets the page, and the yielded run asks again behind the others, so the sources take turns. A write does not
 *   yield, and a waiting write asks the held run to yield at once, with no slice.
 * - A write can also wait outside the leases: a WhatsApp write waits in its account's lane (`whatsappWork.ts`) while a
 *   history or media turn holds the page. `urgeYield` makes such a write count as a waiting write of the account: the
 *   held run is asked at once, and so is a run that gets the page while the ask is out (owner decision 2026-12-08).
 * - With no lease, no waiter and no hold, Chrome stops after `idleStopMs`.
 * - `blockProviders` grants no lease of those providers and no hold until a task ends: the replay of a journaled
 *   site-data removal (D11) runs first.
 */
import { randomUUID } from 'node:crypto';
import type { Page } from 'playwright-core';
import type { Db } from '../../db/index';
import { browserAccountState } from '../../db/browser/browserAccounts';
import type { BrowserAccountKey, BrowserProvider } from '../../shared/web/browserSession';
import { attachBrowser, type AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { Clock } from './clock';
import type { BrowserRuntime } from './runtime';

export interface PageLease {
  leaseId: string;
  targetId: string;
  release(): void;
}

export interface LeaseHold {
  release(): void;
}

export interface AcquireOptions {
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

interface Waiter {
  account: BrowserAccountKey;
  key: string;
  signal: AbortSignal;
  resolve(lease: PageLease): void;
  reject(error: Error): void;
  onAbort(): void;
  onYield?: YieldCallback;
  purpose: LeasePurpose;
}

export class AccountNotUsableError extends Error {
  constructor(account: BrowserAccountKey) {
    super(`the ${account.provider} account is not usable in the browser session`);
    this.name = 'AccountNotUsableError';
  }
}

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
  /** Account key to the lease id that holds it, from the grant decision until the release. */
  private readonly held = new Map<string, string>();
  /** The yield callback of each held lease that can yield and was not asked yet, by lease id. */
  private readonly yielders = new Map<string, YieldCallback>();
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
  /** The page of each account, valid only for the Chrome run of `endpoint`. */
  private readonly pages = new Map<string, { endpoint: string; targetId: string }>();
  private attached: { endpoint: string; browser: Promise<AttachedBrowser> } | null = null;
  private idleTimer: unknown = null;
  /** When each held lease was granted, by lease id: the start of its fair slice. */
  private readonly grantedAt = new Map<string, number>();
  private fairTimer: { handle: unknown; at: number } | null = null;
  private stopping: Promise<void> | null = null;

  constructor(private readonly deps: BrowserPageLeasesDeps) {}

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
    if (signal.aborted) return Promise.reject(abortError(signal));
    const purpose = o.purpose ?? 'work';
    if (!this.deps.isUsable(account, purpose)) return Promise.reject(new AccountNotUsableError(account));
    this.cancelIdleStop();
    return new Promise<PageLease>((resolve, reject) => {
      const waiter: Waiter = {
        account,
        key: accountKey(account),
        signal,
        resolve,
        reject,
        purpose,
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
    for (const provider of providers) this.blocked.set(provider, (this.blocked.get(provider) ?? 0) + 1);
    const unblock = (): void => {
      for (const provider of providers) {
        const left = (this.blocked.get(provider) ?? 1) - 1;
        if (left > 0) this.blocked.set(provider, left);
        else this.blocked.delete(provider);
      }
      this.pump();
    };
    until.then(unblock, unblock);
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
    if (!this.held.has(key)) return Promise.resolve();
    return new Promise<void>((resolve) => this.releaseWaiters.push({ key, resolve }));
  }

  /** The page of a held lease, through main's own attachment. */
  async pageOf(lease: PageLease): Promise<Page> {
    const endpoint = this.deps.runtime.endpoint();
    if (!endpoint) throw new Error('Chrome is not running');
    return (await this.attachment(endpoint)).pageByTarget(lease.targetId);
  }

  /** Cancels the idle stop and ends main's attachment. The caller stops the runtime. */
  async shutdown(): Promise<void> {
    this.cancelIdleStop();
    this.cancelFairTimer();
    this.pages.clear();
    await this.detach();
  }

  /** Grants what can be granted now. Runs after every change of state. */
  private pump(): void {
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
          this.pump();
        },
      });
      return;
    }
    for (const waiter of [...this.waiters]) {
      if (this.held.has(waiter.key) || this.blocked.has(waiter.account.provider)) continue;
      this.waiters.splice(this.waiters.indexOf(waiter), 1);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (!this.deps.isUsable(waiter.account, waiter.purpose)) {
        waiter.reject(new AccountNotUsableError(waiter.account));
        continue;
      }
      const leaseId = randomUUID();
      this.held.set(waiter.key, leaseId);
      void this.grant(waiter, leaseId);
    }
    this.yieldToWaiters();
    this.scheduleIdleStop();
  }

  /**
   * Asks each held lease that can yield, and that has held its page for the fair slice, to yield when another request
   * of the same account waits. Sets a timer for the next lease whose slice has not ended yet.
   */
  private yieldToWaiters(): void {
    const now = this.deps.clock.now();
    const slice = this.deps.fairSliceMs ?? FAIR_SLICE_MS;
    let next = Number.POSITIVE_INFINITY;
    for (const key of new Set([...this.waiters.map((waiter) => waiter.key), ...this.urgent.keys()])) {
      const leaseId = this.held.get(key);
      const onYield = leaseId === undefined ? undefined : this.yielders.get(leaseId);
      if (leaseId === undefined || !onYield) continue;
      // A waiter that cannot yield (a write, or a read for the user) gets no slice to wait out: the run is asked at once
      // and ends at its next committed page (task 17.13). A write that waits outside the leases counts the same.
      const urgent = this.urgent.has(key) || this.waiters.some((waiter) => waiter.key === key && !waiter.onYield);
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

  private async grant(waiter: Waiter, leaseId: string): Promise<void> {
    let targetId: string;
    try {
      targetId = await this.pageFor(waiter.key);
    } catch (error) {
      this.releaseSlot(waiter.key, leaseId);
      waiter.reject(error instanceof Error ? error : new Error(String(error)));
      return;
    }
    if (waiter.signal.aborted) {
      this.releaseSlot(waiter.key, leaseId);
      waiter.reject(abortError(waiter.signal));
      return;
    }
    this.grantedAt.set(leaseId, this.deps.clock.now());
    waiter.resolve({ leaseId, targetId, release: () => this.releaseSlot(waiter.key, leaseId) });
    if (!waiter.onYield || this.held.get(waiter.key) !== leaseId) return;
    // A hold that started to wait while this grant opened the page asks at once.
    if (this.pendingHolds.length > 0 && !this.holdActive) waiter.onYield('sign-in');
    else {
      this.yielders.set(leaseId, waiter.onYield);
      this.holdYielders.set(leaseId, waiter.onYield);
      // A source of the same account that waits already starts the fair slice of this grant.
      this.yieldToWaiters();
    }
  }

  private releaseSlot(key: string, leaseId: string): void {
    if (this.held.get(key) !== leaseId) return;
    this.held.delete(key);
    this.yielders.delete(leaseId);
    this.holdYielders.delete(leaseId);
    this.grantedAt.delete(leaseId);
    for (const waiter of this.releaseWaiters.filter((w) => w.key === key)) {
      this.releaseWaiters.splice(this.releaseWaiters.indexOf(waiter), 1);
      waiter.resolve();
    }
    this.pump();
  }

  /** The target id of the account's page in the running hidden Chrome. Opens the page if necessary. */
  private async pageFor(key: string): Promise<string> {
    await this.stopping;
    const { endpoint } = await this.deps.runtime.start('hidden');
    const browser = await this.attachment(endpoint);
    const known = this.pages.get(key);
    if (known?.endpoint === endpoint && (await browser.pages()).some((entry) => entry.targetId === known.targetId))
      return known.targetId;
    const { targetId } = await browser.newPage();
    this.pages.set(key, { endpoint, targetId });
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
    if (this.busy() || this.idleTimer !== null || this.deps.runtime.mode() === 'stopped') return;
    this.idleTimer = this.deps.clock.setTimeout(() => {
      this.idleTimer = null;
      if (this.busy()) return;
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
