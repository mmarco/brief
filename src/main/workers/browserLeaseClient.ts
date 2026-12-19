import { withRequestTurns, type RequestTurns, type TurnKind } from '../../shared/node/browser-session/requestTurns';
import type { BrowserFeature } from '../../shared/web/browserFeatures';
/**
 * The page lease on the side of the process that uses a page (add-browser-session-sources D1). Main gives each feature its own page and serializes work on that page. Code that reads or writes an account's page calls `withWorkerAccountPage`: it asks for
 * the account's lease through a lease port, attaches to the Chrome that the grant names, runs with the account's
 * page and releases the lease after the run settles, also after a throw or an abort.
 *
 * Two ports exist. The backfill worker asks main through the backfill protocol (`createMessageLeasePort`). The
 * in-process arm (`BRIEF_BACKFILL_IN_PROCESS=1`) runs in main and takes the lease from main's leases directly
 * (`createLocalLeasePort`). Each process registers its port once with `setBrowserLeasePort`.
 */
import { randomUUID } from 'node:crypto';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { attachBrowser, type AttachedBrowser, type Page } from '../../shared/node/browser-session/attach';
import type { BrowserPageLeases, PageLease, YieldCallback } from '../browser-session/leases';
import type { BrowserRuntime } from '../browser-session/runtime';
import type { BrowserSessionSpec, MainLeaseMessage, WorkerLeaseMessage } from './backfill-protocol';

/** A granted lease: the account's page target in the Chrome at `endpoint`. */
export interface BrowserLeaseGrant {
  turns?: RequestTurns;
  requestId: string;
  targetId: string;
  endpoint: string;
}

export interface BrowserLeasePort {
  /**
   * `onYield` is called when another request waits for this granted lease: with `sign-in` for a sign-in (D3), with no
   * reason for a waiter of the same account. Each reason comes once at most. `purpose` `check` asks for the lease of
   * the recovery check of an account that shows "Brief needs an update" (D7).
   */
  acquire(
    account: BrowserAccountKey,
    signal: AbortSignal,
    onYield: YieldCallback | undefined,
    purpose: 'check' | undefined,
    feature: BrowserFeature,
  ): Promise<BrowserLeaseGrant>;
  release(requestId: string): void;
}

/** What main's browser session gives a lease port. `BrowserSession` satisfies it. */
export interface BrowserLeaseSource {
  leases: Pick<BrowserPageLeases, 'acquire'>;
  runtime: Pick<BrowserRuntime, 'endpoint'>;
}

/** Main refused the lease: the account is not usable, or main ended the request. */
export class BrowserLeaseDeniedError extends Error {
  constructor(readonly reason: 'not-usable' | 'aborted') {
    super(`the browser page lease was refused (${reason})`);
    this.name = 'BrowserLeaseDeniedError';
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException('The lease was aborted', 'AbortError');
}

/** The worker's port: lease requests go to main as messages, and `receive` takes main's replies. */
export function createMessageLeasePort(post: (msg: WorkerLeaseMessage) => void): {
  port: BrowserLeasePort;
  receive(msg: MainLeaseMessage): void;
} {
  const turns = new Map<string, { requestId: string; done(ok: boolean): void }>();
  function remoteTurns(requestId: string, signal: AbortSignal): RequestTurns {
    const active = new Map<TurnKind, string>();
    return {
      begin(kind) {
        signal.throwIfAborted();
        if (active.has(kind)) return Promise.reject(new Error('request-already-active'));
        const turnId = randomUUID();
        active.set(kind, turnId);
        return new Promise<void>((resolve, reject) => {
          const cancel = () => {
            turns.delete(turnId);
            reject(abortError(signal));
          };
          signal.addEventListener('abort', cancel, { once: true });
          turns.set(turnId, {
            requestId,
            done(ok) {
              signal.removeEventListener('abort', cancel);
              if (ok) resolve();
              else {
                if (active.get(kind) === turnId) active.delete(kind);
                reject(new BrowserLeaseDeniedError('not-usable'));
              }
            },
          });
          post({ type: 'browser-turn', requestId, turnId, kind, action: 'begin' });
        });
      },
      end(kind, retryMs) {
        const turnId = active.get(kind);
        if (!turnId) return;
        active.delete(kind);
        post({
          type: 'browser-turn',
          requestId,
          turnId,
          kind,
          action: 'end',
          ...(retryMs === undefined ? {} : { retryMs }),
        });
      },
    };
  }
  const waiting = new Map<string, { resolve(grant: BrowserLeaseGrant): void; reject(error: Error): void }>();
  /** The yield callback of each granted request and the reasons it got, until the request is released. */
  const yields = new Map<string, { onYield: YieldCallback; asked: boolean; signIn: boolean }>();
  const port: BrowserLeasePort = {
    acquire(account, signal, onYield, purpose, feature) {
      if (signal.aborted) return Promise.reject(abortError(signal));
      const requestId = randomUUID();
      return new Promise<BrowserLeaseGrant>((resolve, reject) => {
        const onAbort = (): void => {
          if (!waiting.delete(requestId)) return;
          post({ type: 'browser-lease-release', requestId });
          reject(abortError(signal));
        };
        waiting.set(requestId, {
          resolve: (grant) => {
            signal.removeEventListener('abort', onAbort);
            if (onYield) yields.set(requestId, { onYield, asked: false, signIn: false });
            resolve({ ...grant, turns: remoteTurns(requestId, signal) });
          },
          reject: (error) => {
            signal.removeEventListener('abort', onAbort);
            reject(error);
          },
        });
        signal.addEventListener('abort', onAbort, { once: true });
        post({ type: 'browser-lease-request', requestId, account, feature, ...(purpose ? { purpose } : {}) });
      });
    },
    release(requestId) {
      for (const [id, turn] of turns)
        if (turn.requestId === requestId) {
          turns.delete(id);
          turn.done(false);
        }
      yields.delete(requestId);
      post({ type: 'browser-lease-release', requestId });
    },
  };
  return {
    port,
    receive(msg) {
      if (msg.type === 'browser-turn-ready') {
        const turn = turns.get(msg.turnId);
        if (turn?.requestId === msg.requestId) {
          turns.delete(msg.turnId);
          turn.done(msg.ok);
        }
        return;
      }
      if (msg.type === 'browser-lease-yield') {
        const held = yields.get(msg.requestId);
        if (!held) return;
        if (msg.signIn) {
          if (held.signIn) return;
          held.signIn = held.asked = true;
          held.onYield('sign-in');
        } else if (!held.asked) {
          held.asked = true;
          held.onYield();
        }
        return;
      }
      const waiter = waiting.get(msg.requestId);
      if (!waiter) {
        // A grant for a request that ended already: give the lease back at once.
        if (msg.type === 'browser-lease-grant') post({ type: 'browser-lease-release', requestId: msg.requestId });
        return;
      }
      waiting.delete(msg.requestId);
      if (msg.type === 'browser-lease-grant')
        waiter.resolve({ requestId: msg.requestId, targetId: msg.targetId, endpoint: msg.endpoint });
      else waiter.reject(new BrowserLeaseDeniedError(msg.reason));
    },
  };
}

/**
 * The in-process port: main's own leases, with the same grant shape as the worker's port. A request with the purpose
 * `check` gets a check lease only while `checking` says that the account's recovery check runs (D7); any other
 * request asks for an ordinary lease.
 */
export function createLocalLeasePort(
  source: () => BrowserLeaseSource | Promise<BrowserLeaseSource>,
  o: { checking?: (account: BrowserAccountKey) => boolean } = {},
): BrowserLeasePort {
  const held = new Map<string, PageLease>();
  return {
    async acquire(account, signal, onYield, purpose, feature) {
      const session = await source();
      const check = purpose === 'check' && (o.checking?.(account) ?? false);
      const lease = await session.leases.acquire(account, signal, {
        feature,
        ...(onYield ? { onYield } : {}),
        ...(check ? { purpose: 'check' as const } : {}),
      });
      const endpoint = session.runtime.endpoint();
      if (!endpoint) {
        lease.release();
        throw new Error('Chrome is not running');
      }
      const requestId = randomUUID();
      held.set(requestId, lease);
      return { requestId, targetId: lease.targetId, endpoint, ...(lease.turns ? { turns: lease.turns } : {}) };
    },
    release(requestId) {
      held.get(requestId)?.release();
      held.delete(requestId);
    },
  };
}

let registeredPort: BrowserLeasePort | null = null;

/** Registers this process's lease port: the message port in the worker, the local port in main. */
export function setBrowserLeasePort(port: BrowserLeasePort | null): void {
  registeredPort = port;
}

type AttachFn = (endpoint: string) => Promise<AttachedBrowser>;

/** One attachment for each attach function, kept for the endpoint of the Chrome that runs now. */
const attachments = new WeakMap<AttachFn, { endpoint: string; browser: Promise<AttachedBrowser> }>();

function attachmentFor(attach: AttachFn, endpoint: string): Promise<AttachedBrowser> {
  const known = attachments.get(attach);
  if (known?.endpoint === endpoint) return known.browser;
  if (known) void known.browser.then((browser) => browser.close()).catch(() => undefined);
  const browser = attach(endpoint);
  const entry = { endpoint, browser };
  attachments.set(attach, entry);
  browser.catch(() => {
    if (attachments.get(attach) === entry) attachments.delete(attach);
  });
  return browser;
}

/**
 * Runs `run` with the page of the spec's account while this process holds that account's lease. The lease is
 * released after `run` settles. An abort while the lease is not yet granted ends the wait. An abort during `run`
 * reaches `run` through `signal`, and the lease stays held until `run` settles, so no other process uses the page
 * while `run` still does.
 */
export async function withWorkerAccountPage<T>(
  spec: BrowserSessionSpec & { feature: BrowserFeature },
  run: (page: Page) => Promise<T>,
  signal: AbortSignal,
  o: { port?: BrowserLeasePort; attach?: AttachFn; onYield?: YieldCallback } = {},
): Promise<T> {
  const port = o.port ?? registeredPort;
  if (!port) throw new Error('no browser lease port is registered in this process');
  const grant = await port.acquire(spec.account, signal, o.onYield, spec.purpose, spec.feature);
  try {
    const browser = await attachmentFor(o.attach ?? attachBrowser, grant.endpoint);
    const page = await browser.pageByTarget(grant.targetId);
    return await withRequestTurns(grant.turns, () => run(page));
  } finally {
    port.release(grant.requestId);
  }
}

/** The reason of a run's own signal when it gave its lease to a sign-in (D3). */
export class BrowserLeaseYieldError extends Error {
  constructor() {
    super('browser-lease-yield');
    this.name = 'BrowserLeaseYieldError';
  }
}

/** How long a run that committed a page may still read toward its next page after it was asked to yield. */
export const YIELD_GRACE_MS = 60_000;
/** How long a run that committed no page keeps its page after it was asked to yield. */
export const YIELD_MAX_MS = 300_000;
/**
 * How long a run keeps its page after a sign-in asked for it. The user waits for a window, so the time is short: a
 * page that is almost read can still commit, and any other run ends at its next request and reads that page again.
 */
export const YIELD_SIGN_IN_MS = 3_000;

/**
 * Runs an acquisition run that gives its account's page to a sign-in or to another source of its account (D1, D3).
 * `work` gets its own signal, the yield callback for its lease and `pageCommitted`, which it calls after each committed
 * page. After a yield the run ends at its next committed page: `pageCommitted` aborts the run's own signal and throws,
 * so the run keeps that page. A run that commits no page in time is aborted at its next request: after `graceMs` when
 * it committed a page before, after `maxMs` when it committed none. So every turn on the page commits at least 1 page
 * when a page can finish in `maxMs`, and a long page is never read again and again. A sign-in does not wait that long:
 * the run is aborted at its next request after `signInMs`, with or without a committed page. The result is then `yielded()`,
 * and the scheduler runs it again. An abort of `signal` (Cancel, Disconnect, quit) stays an abort. `yieldAsked` tells
 * the work that the run was asked: work with its own safe points (a WhatsApp older-history step, 1 chat at a time) stops
 * at the next one and says in its result that it yielded.
 */
export async function runYieldingBrowserWork<T>(
  signal: AbortSignal,
  work: (
    signal: AbortSignal,
    onYield: YieldCallback,
    pageCommitted: () => void,
    yieldAsked: () => boolean,
  ) => Promise<T>,
  yielded: () => T,
  o: { graceMs?: number; maxMs?: number; signInMs?: number } = {},
): Promise<T> {
  const yielding = new AbortController();
  const own = AbortSignal.any([signal, yielding.signal]);
  const stop = (): void => {
    if (!yielding.signal.aborted) yielding.abort(new BrowserLeaseYieldError());
  };
  let committed = 0;
  let asked = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let signIn = false;
  const onYield: YieldCallback = (why) => {
    if (why === 'sign-in') {
      if (signIn) return;
      signIn = asked = true;
      // A sign-in after a waiter's ask replaces the longer time.
      if (timer) clearTimeout(timer);
      timer = setTimeout(stop, o.signInMs ?? YIELD_SIGN_IN_MS);
      return;
    }
    if (asked) return;
    asked = true;
    timer = setTimeout(stop, committed > 0 ? (o.graceMs ?? YIELD_GRACE_MS) : (o.maxMs ?? YIELD_MAX_MS));
  };
  const pageCommitted = (): void => {
    committed++;
    if (!asked) return;
    stop();
    throw new BrowserLeaseYieldError();
  };
  try {
    return await work(own, onYield, pageCommitted, () => asked);
  } catch (error) {
    if (yielding.signal.aborted && !signal.aborted) return yielded();
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
