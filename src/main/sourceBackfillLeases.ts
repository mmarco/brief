import type { RequestTurns, TurnKind } from '../shared/node/browser-session/requestTurns';
/**
 * Main's side of the backfill worker's page leases (add-browser-session-sources D1). The worker asks for an
 * account's lease with a `browser-lease-request` message. The broker takes the lease from main's one lease owner
 * and answers that worker with a grant or a refusal. A lease belongs to the worker that asked: a release message
 * gives it back, and the exit of the worker gives back every lease it held and ends every request that still waits.
 */
import { parseWorkerLeaseMessage, type MainLeaseMessage } from './workers/backfill-protocol.js';
import { createLocalLeasePort, type BrowserLeaseSource } from './workers/browserLeaseClient.js';
import { browserAccountInCheck } from './browser-session/checkRuns.js';
import type { WorkerHandle } from './workers/utility-client.js';

export type { BrowserLeaseSource } from './workers/browserLeaseClient.js';

export interface WorkerLeaseBroker {
  /** Handles one side-channel message of `owner`. Ignores a message that is not a lease message. */
  receive(raw: unknown, owner: WorkerHandle): void;
  /** Gives back every lease of `owner` and ends its waiting requests. Main calls it when the worker exits. */
  releaseOwner(owner: WorkerHandle): void;
}

interface Request {
  owner: WorkerHandle;
  controller: AbortController;
  /** The local port's id once granted. */
  granted: string | null;
  turns?: RequestTurns;
  active: Map<TurnKind, string>;
  /** Main asked the lease to yield (D3): for a sign-in, or for a waiter of the account. Told to the worker after its grant. */
  yieldAsked: 'sign-in' | 'waiter' | null;
}

const yieldMessage = (requestId: string, why?: 'sign-in'): MainLeaseMessage => ({
  type: 'browser-lease-yield',
  requestId,
  ...(why === 'sign-in' ? { signIn: true as const } : {}),
});

export function createWorkerLeaseBroker(
  source: () => BrowserLeaseSource | Promise<BrowserLeaseSource>,
): WorkerLeaseBroker {
  // A worker's check request gets a check lease only while main runs that account's recovery check (D7).
  const port = createLocalLeasePort(source, { checking: browserAccountInCheck });
  /** By the worker's request id. A worker makes random ids, so 2 workers do not share one. */
  const requests = new Map<string, Request>();

  const reply = (owner: WorkerHandle, msg: MainLeaseMessage): void => {
    try {
      owner.postMessage(msg);
    } catch {
      // A worker whose channel is closing: its exit gives the lease back.
    }
  };

  const end = (requestId: string): void => {
    const request = requests.get(requestId);
    if (!request) return;
    requests.delete(requestId);
    if (request.granted) port.release(request.granted);
    else request.controller.abort();
  };

  const acquire = async (
    requestId: string,
    request: Request,
    account: Parameters<typeof port.acquire>[0],
    feature: Parameters<typeof port.acquire>[4],
    purpose?: 'check',
  ) => {
    try {
      const grant = await port.acquire(
        account,
        request.controller.signal,
        (why) => {
          request.yieldAsked = why === 'sign-in' ? 'sign-in' : (request.yieldAsked ?? 'waiter');
          if (request.granted && requests.get(requestId) === request)
            reply(request.owner, yieldMessage(requestId, why));
        },
        purpose,
        feature,
      );
      if (requests.get(requestId) !== request) {
        // The worker released the request or exited while main granted it.
        port.release(grant.requestId);
        return;
      }
      request.granted = grant.requestId;
      if (grant.turns) request.turns = grant.turns;
      reply(request.owner, {
        type: 'browser-lease-grant',
        requestId,
        targetId: grant.targetId,
        endpoint: grant.endpoint,
      });
      if (request.yieldAsked)
        reply(request.owner, yieldMessage(requestId, request.yieldAsked === 'sign-in' ? 'sign-in' : undefined));
    } catch {
      if (requests.get(requestId) !== request) return;
      requests.delete(requestId);
      // Any refusal other than the worker's own abort says the account cannot use the browser now, for example
      // an account that is not usable or a Chrome that is not installed.
      reply(request.owner, {
        type: 'browser-lease-denied',
        requestId,
        reason: request.controller.signal.aborted ? 'aborted' : 'not-usable',
      });
    }
  };

  return {
    receive(raw, owner) {
      const msg = parseWorkerLeaseMessage(raw);
      if (!msg) return;
      if (msg.type === 'browser-turn') {
        const request = requests.get(msg.requestId);
        if (!request || request.owner !== owner || !request.granted) return;
        if (msg.action === 'end') {
          if (request.active.get(msg.kind) === msg.turnId) {
            request.active.delete(msg.kind);
            request.turns?.end(msg.kind, msg.retryMs);
          }
          return;
        }
        const done = (ok: boolean) => {
          if (requests.get(msg.requestId) === request)
            reply(owner, { type: 'browser-turn-ready', requestId: msg.requestId, turnId: msg.turnId, ok });
        };
        if (!request.turns || request.active.has(msg.kind)) {
          done(false);
          return;
        }
        request.active.set(msg.kind, msg.turnId);
        void request.turns.begin(msg.kind).then(
          () => done(true),
          () => {
            if (request.active.get(msg.kind) === msg.turnId) request.active.delete(msg.kind);
            done(false);
          },
        );
        return;
      }
      if (msg.type === 'browser-lease-release') {
        if (requests.get(msg.requestId)?.owner === owner) end(msg.requestId);
        return;
      }
      if (requests.has(msg.requestId)) return;
      const request: Request = {
        active: new Map(),
        owner,
        controller: new AbortController(),
        granted: null,
        yieldAsked: null,
      };
      requests.set(msg.requestId, request);
      void acquire(msg.requestId, request, msg.account, msg.feature, msg.purpose);
    },
    releaseOwner(owner) {
      for (const [requestId, request] of [...requests]) if (request.owner === owner) end(requestId);
    },
  };
}
