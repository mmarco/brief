import { currentTurns } from '../../shared/node/browser-session/requestTurns';
import { describe, expect, it } from 'vitest';
import type { AttachedBrowser, Page } from '../../shared/node/browser-session/attach';
import type { BrowserSessionSpec, MainLeaseMessage, WorkerLeaseMessage } from './backfill-protocol';
import {
  BrowserLeaseDeniedError,
  createLocalLeasePort,
  createMessageLeasePort,
  runYieldingBrowserWork,
  withWorkerAccountPage,
  type BrowserLeasePort,
} from './browserLeaseClient';

const SPEC: BrowserSessionSpec & { feature: 'gmail.sync' } = {
  feature: 'gmail.sync',
  endpoint: 'ws://127.0.0.1:9/devtools/browser/spec',
  account: { provider: 'google', accountKey: 'me@example.test' },
  origins: { signIn: 'http://127.0.0.1:1', app: { mail: 'http://127.0.0.1:2' }, siteDataDomains: ['127.0.0.1'] },
};

/** A fake main: it records what the worker posts and answers by hand. */
function fakeMain() {
  const posted: WorkerLeaseMessage[] = [];
  const { port, receive } = createMessageLeasePort((msg) => posted.push(msg));
  const lastRequest = (): Extract<WorkerLeaseMessage, { type: 'browser-lease-request' }> => {
    const found = posted.filter((m) => m.type === 'browser-lease-request').at(-1);
    if (!found || found.type !== 'browser-lease-request') throw new Error('no lease request');
    return found;
  };
  const answer = (msg: MainLeaseMessage): void => receive(structuredClone(msg));
  return { port, posted, lastRequest, answer };
}

/** Fake attachments that hand out one plain object as the page of each target. */
function fakeAttach() {
  const endpoints: string[] = [];
  const pages = new Map<string, Page>();
  const attach = async (endpoint: string): Promise<AttachedBrowser> => {
    endpoints.push(endpoint);
    return {
      pageByTarget: async (targetId) => {
        const page = pages.get(targetId) ?? ({ targetId } as unknown as Page);
        pages.set(targetId, page);
        return page;
      },
      newPage: async () => {
        throw new Error('the worker opens no page');
      },
      pages: async () => [],
      close: async () => undefined,
      quitBrowser: async () => {
        throw new Error('the worker never quits Chrome');
      },
    };
  };
  return { attach, endpoints, pages };
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

describe('withWorkerAccountPage over the message port', () => {
  it('requests the lease of the spec account, runs with the granted page, and releases after success', async () => {
    const main = fakeMain();
    const { attach, endpoints } = fakeAttach();
    const done = withWorkerAccountPage(
      SPEC,
      async (page) => (page as unknown as { targetId: string }).targetId,
      new AbortController().signal,
      { port: main.port, attach },
    );
    await flush();
    const request = main.lastRequest();
    expect(request.account).toEqual(SPEC.account);
    expect(request.feature).toBe('gmail.sync');
    main.answer({
      type: 'browser-lease-grant',
      requestId: request.requestId,
      targetId: 'T1',
      endpoint: 'ws://127.0.0.1:7/devtools/browser/now',
    });
    await expect(done).resolves.toBe('T1');
    // The grant names the running Chrome: a restart since the spec was built gives a new endpoint.
    expect(endpoints).toEqual(['ws://127.0.0.1:7/devtools/browser/now']);
    expect(main.posted.at(-1)).toEqual({ type: 'browser-lease-release', requestId: request.requestId });
  });

  it('asks for the lease with the purpose of the spec: check for the recovery check of a needs-update account (D7)', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    const checked = withWorkerAccountPage(
      { ...SPEC, purpose: 'check' },
      async () => 'read',
      new AbortController().signal,
      { port: main.port, attach },
    );
    await flush();
    const request = main.lastRequest();
    expect(request).toMatchObject({ account: SPEC.account, purpose: 'check' });
    main.answer({ type: 'browser-lease-grant', requestId: request.requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await expect(checked).resolves.toBe('read');

    const plain = withWorkerAccountPage(SPEC, async () => 'read', new AbortController().signal, {
      port: main.port,
      attach,
    });
    await flush();
    const second = main.lastRequest();
    expect(second).not.toHaveProperty('purpose');
    main.answer({ type: 'browser-lease-grant', requestId: second.requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await expect(plain).resolves.toBe('read');
  });

  it('releases after a throw and passes the error on', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    const done = withWorkerAccountPage(
      SPEC,
      async () => {
        throw new Error('collector failed');
      },
      new AbortController().signal,
      { port: main.port, attach },
    );
    await flush();
    const { requestId } = main.lastRequest();
    main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await expect(done).rejects.toThrow('collector failed');
    expect(main.posted.at(-1)).toEqual({ type: 'browser-lease-release', requestId });
  });

  it('releases after an abort while it waits, and releases a grant that arrives late', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    const controller = new AbortController();
    let ran = false;
    const done = withWorkerAccountPage(
      SPEC,
      async () => {
        ran = true;
      },
      controller.signal,
      { port: main.port, attach },
    );
    await flush();
    const { requestId } = main.lastRequest();
    controller.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(main.posted.at(-1)).toEqual({ type: 'browser-lease-release', requestId });
    main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    expect(main.posted.at(-1)).toEqual({ type: 'browser-lease-release', requestId });
    expect(ran).toBe(false);
  });

  it('releases only after the run settles when the abort comes during the run', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    const controller = new AbortController();
    let finish: () => void = () => undefined;
    const done = withWorkerAccountPage(
      SPEC,
      (_page) =>
        new Promise<void>((_resolve, reject) => {
          finish = () => reject(new DOMException('aborted', 'AbortError'));
        }),
      controller.signal,
      { port: main.port, attach },
    );
    await flush();
    const { requestId } = main.lastRequest();
    main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await flush();
    controller.abort();
    await flush();
    // The page is still in use: no other process may get it yet.
    expect(main.posted.filter((m) => m.type === 'browser-lease-release')).toEqual([]);
    finish();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(main.posted.at(-1)).toEqual({ type: 'browser-lease-release', requestId });
  });

  it('refuses with the reason main gives and runs nothing', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    let ran = false;
    const done = withWorkerAccountPage(
      SPEC,
      async () => {
        ran = true;
      },
      new AbortController().signal,
      { port: main.port, attach },
    );
    await flush();
    const { requestId } = main.lastRequest();
    main.answer({ type: 'browser-lease-denied', requestId, reason: 'not-usable' });
    await expect(done).rejects.toBeInstanceOf(BrowserLeaseDeniedError);
    await expect(done).rejects.toMatchObject({ reason: 'not-usable' });
    expect(ran).toBe(false);
  });

  it('uses one attachment for each endpoint', async () => {
    const main = fakeMain();
    const { attach, endpoints } = fakeAttach();
    for (let i = 0; i < 2; i++) {
      const done = withWorkerAccountPage(SPEC, async () => undefined, new AbortController().signal, {
        port: main.port,
        attach,
      });
      await flush();
      const { requestId } = main.lastRequest();
      main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
      await done;
    }
    expect(endpoints).toEqual([SPEC.endpoint]);
  });
});

describe('the in-process arm uses the same lease port', () => {
  it('acquires from main’s leases directly and releases after the run', async () => {
    const released: string[] = [];
    const acquired: unknown[] = [];
    const port: BrowserLeasePort = createLocalLeasePort(() => ({
      leases: {
        acquire: async (account) => {
          acquired.push(account);
          return { leaseId: 'L1', targetId: 'T9', release: () => released.push('L1') };
        },
      },
      runtime: { endpoint: () => 'ws://127.0.0.1:5/devtools/browser/main' },
    }));
    const { attach, endpoints } = fakeAttach();
    const result = await withWorkerAccountPage(
      SPEC,
      async (page) => (page as unknown as { targetId: string }).targetId,
      new AbortController().signal,
      { port, attach },
    );
    expect(result).toBe('T9');
    expect(acquired).toEqual([SPEC.account]);
    expect(endpoints).toEqual(['ws://127.0.0.1:5/devtools/browser/main']);
    expect(released).toEqual(['L1']);
  });
});

describe('a browser run yields its lease to a sign-in (D3)', () => {
  it('main asks the worker to yield: the run gets the request through its lease', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    let yields = 0;
    let granted!: () => void;
    const running = new Promise<void>((resolve) => (granted = resolve));
    let finish!: () => void;
    const done = withWorkerAccountPage(
      SPEC,
      () => {
        granted();
        return new Promise<void>((resolve) => (finish = resolve));
      },
      new AbortController().signal,
      { port: main.port, attach, onYield: () => (yields += 1) },
    );
    await flush();
    const { requestId } = main.lastRequest();
    // A yield for a request that is not granted yet is ignored.
    main.answer({ type: 'browser-lease-yield', requestId });
    expect(yields).toBe(0);
    main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await running;
    main.answer({ type: 'browser-lease-yield', requestId });
    expect(yields).toBe(1);
    finish();
    await done;
    main.answer({ type: 'browser-lease-yield', requestId });
    expect(yields).toBe(1);
  });

  it('a yield aborts only the run’s own signal, and the run ends as yielded', async () => {
    const outer = new AbortController();
    const result = await runYieldingBrowserWork(
      outer.signal,
      async (signal, onYield, pageCommitted) => {
        pageCommitted();
        onYield();
        signal.throwIfAborted();
        await new Promise((r) => setTimeout(r, 50));
        signal.throwIfAborted();
        return 'finished';
      },
      () => 'yielded',
      { graceMs: 10, maxMs: 1_000 },
    );
    expect(result).toBe('yielded');
    expect(outer.signal.aborted).toBe(false);
  });

  it('a run that committed no page keeps its page until its first committed page, then ends there as yielded', async () => {
    // The first real import (2026-12-06): a Gmail page that takes longer than the fair slice was asked to yield in the
    // middle of every page, so it never committed one and its account stayed at the same count in every run.
    const pages: number[] = [];
    const result = await runYieldingBrowserWork(
      new AbortController().signal,
      async (signal, onYield, pageCommitted) => {
        onYield();
        for (let page = 1; page <= 3; page++) {
          await new Promise((r) => setTimeout(r, 30));
          signal.throwIfAborted();
          pages.push(page);
          pageCommitted();
        }
        return 'finished';
      },
      () => 'yielded',
      { graceMs: 10, maxMs: 1_000 },
    );
    expect(result).toBe('yielded');
    expect(pages).toEqual([1]);
  });

  // Value: protects=a WhatsApp history turn can see that a waiting write asked for the page and stop at its next chat
  // (owner decision 2026-12-08); fails_when=the work cannot tell that the run was asked to yield; why_new=only a
  // committed page ended a run that was asked
  it('tells the work that the run was asked to yield', async () => {
    const seen: boolean[] = [];
    const result = await runYieldingBrowserWork(
      new AbortController().signal,
      async (_signal, onYield, _pageCommitted, yieldAsked) => {
        seen.push(yieldAsked());
        onYield();
        seen.push(yieldAsked());
        return 'stopped early';
      },
      () => 'yielded',
      { graceMs: 10, maxMs: 1_000 },
    );
    expect(seen).toEqual([false, true]);
    expect(result).toBe('stopped early');
  });

  // Value: protects=a sign-in window opens soon while an import runs; fails_when=a run that a sign-in asked keeps its
  // page until its next committed page or the long limits, or a sign-in after a waiter's ask keeps the longer time;
  // why_new=owner report of 2026-12-08 (the WhatsApp window took long while Google and Microsoft imported)
  it('a run that a sign-in asked ends at its next request after the short sign-in time', async () => {
    for (const first of ['sign-in', 'waiter'] as const) {
      const started = Date.now();
      const result = await runYieldingBrowserWork(
        new AbortController().signal,
        async (signal, onYield) => {
          if (first === 'waiter') onYield();
          onYield('sign-in');
          for (;;) {
            await new Promise((r) => setTimeout(r, 5));
            signal.throwIfAborted();
          }
        },
        () => 'yielded',
        { graceMs: 60_000, maxMs: 60_000, signInMs: 20 },
      );
      expect(result).toBe('yielded');
      expect(Date.now() - started).toBeLessThan(5_000);
    }
  });

  it('the worker gets the sign-in reason once, also after a waiter asked', async () => {
    const main = fakeMain();
    const { attach } = fakeAttach();
    const reasons: string[] = [];
    let granted!: () => void;
    const running = new Promise<void>((resolve) => (granted = resolve));
    let finish!: () => void;
    const done = withWorkerAccountPage(
      SPEC,
      () => {
        granted();
        return new Promise<void>((resolve) => (finish = resolve));
      },
      new AbortController().signal,
      { port: main.port, attach, onYield: (why) => reasons.push(why ?? 'waiter') },
    );
    await flush();
    const { requestId } = main.lastRequest();
    main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
    await running;
    main.answer({ type: 'browser-lease-yield', requestId });
    main.answer({ type: 'browser-lease-yield', requestId });
    main.answer({ type: 'browser-lease-yield', requestId, signIn: true });
    main.answer({ type: 'browser-lease-yield', requestId, signIn: true });
    main.answer({ type: 'browser-lease-yield', requestId });
    expect(reasons).toEqual(['waiter', 'sign-in']);
    finish();
    await done;
  });

  it('a run that was asked to yield and commits no page ends after the longest wait', async () => {
    const result = await runYieldingBrowserWork(
      new AbortController().signal,
      async (signal, onYield) => {
        onYield();
        await new Promise((r) => setTimeout(r, 200));
        signal.throwIfAborted();
        return 'finished';
      },
      () => 'yielded',
      { graceMs: 10, maxMs: 20 },
    );
    expect(result).toBe('yielded');
  });

  it('a run that ends before it checks again keeps its own result, and a Cancel is still a Cancel', async () => {
    const finished = await runYieldingBrowserWork(
      new AbortController().signal,
      async (_signal, onYield) => {
        onYield();
        return 'finished';
      },
      () => 'yielded',
    );
    expect(finished).toBe('finished');
    const outer = new AbortController();
    await expect(
      runYieldingBrowserWork(
        outer.signal,
        async (signal, onYield) => {
          onYield();
          outer.abort();
          signal.throwIfAborted();
          return 'finished';
        },
        () => 'yielded',
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

it('binds worker request turns to a grant and returns provider delays to main', async () => {
  const main = fakeMain();
  const { attach } = fakeAttach();
  const done = withWorkerAccountPage(
    SPEC,
    async () => {
      const turns = currentTurns();
      if (!turns) return false;
      await turns.begin('request');
      turns.end('request', 8000);
      return true;
    },
    new AbortController().signal,
    { port: main.port, attach },
  );
  await flush();
  const { requestId } = main.lastRequest();
  main.answer({ type: 'browser-lease-grant', requestId, targetId: 'T1', endpoint: SPEC.endpoint });
  await flush();
  const start = main.posted.at(-1);
  expect(start).toMatchObject({ type: 'browser-turn', kind: 'request', requestId, action: 'begin' });
  if (start?.type !== 'browser-turn') throw Error('missing turn');
  main.answer({ type: 'browser-turn-ready', turnId: start.turnId, requestId, ok: true });
  await expect(done).resolves.toBe(true);
  expect(main.posted.at(-2)).toMatchObject({ type: 'browser-turn', kind: 'request', action: 'end', retryMs: 8000 });
});
