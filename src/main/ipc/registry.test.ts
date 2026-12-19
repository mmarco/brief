import { describe, expect, it, vi } from 'vitest';
import {
  documentKey,
  isTrustedSender,
  mergeHandlers,
  registerAll,
  IpcArgumentError,
  IpcSenderError,
  type Handlers,
  type SenderCheck,
} from './registry';
import { REQUESTS, type RequestName } from '../../shared/web/ipc/contract';

const RENDERER = 'file:///Applications/Brief.app/Contents/Resources/app/out/renderer/index.html';
const contents = { id: 1 };
const check: SenderCheck = { rendererUrl: () => RENDERER, isBriefWindow: (c) => c === (contents as never) };
const frame = (url: string, parent: unknown = null) => ({ url, parent });
const event = (url = RENDERER, parent: unknown = null) =>
  ({ sender: contents, senderFrame: frame(url, parent) }) as never;

/** Every handler a stub that records its call. */
function allHandlers(calls: string[]): Handlers {
  return Object.fromEntries(
    (Object.keys(REQUESTS) as RequestName[]).map((name) => [
      name,
      (_e: unknown, ...args: unknown[]) => {
        calls.push(`${name}:${JSON.stringify(args)}`);
        return null;
      },
    ]),
  ) as unknown as Handlers;
}
function registered(handlers: Handlers) {
  const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  registerAll({ handle: (channel, fn) => map.set(channel, fn as never) }, handlers, check);
  return (name: RequestName, ev: never, ...args: unknown[]) => map.get(REQUESTS[name].channel)!(ev, ...args);
}

it('keeps opposite handler intents across interleaved awaits', async () => {
  const { currentReadLane } = await import('./readContext');
  const release = new Map<string, () => void>();
  const lanes = new Map<string, string[]>();
  const handlers = allHandlers([]);
  handlers.getContact = (async (_event, id) => {
    lanes.set(id, [currentReadLane()]);
    await new Promise<void>((resolve) => release.set(id, resolve));
    lanes.get(id)!.push(currentReadLane());
    return null;
  }) as Handlers['getContact'];
  const call = registered(handlers);
  const background = call('getContact', event(), { __briefRead: { lane: 'background', args: ['b'] } });
  const foreground = call('getContact', event(), 'f');
  release.get('f')!();
  await foreground;
  release.get('b')!();
  await background;
  expect(lanes.get('b')).toEqual(['background', 'background']);
  expect(lanes.get('f')).toEqual(['foreground', 'foreground']);
  expect(currentReadLane()).toBe('foreground');
});

it('unwraps validated background read intent without changing domain arguments', () => {
  const calls: string[] = [];
  const call = registered(allHandlers(calls));
  call('getContact', event(), { __briefRead: { lane: 'background', args: ['c1'] } });
  expect(calls).toEqual(['getContact:["c1"]']);
});

it('refuses invalid read envelopes and intent on effects before dispatch', () => {
  const calls: string[] = [];
  const call = registered(allHandlers(calls));
  for (const envelope of [
    { __briefRead: { lane: 'unknown', args: ['c1'] } },
    { __briefRead: { lane: 'background', args: [123] } },
    { __briefRead: { lane: 'background', args: ['c1'], sql: 'select 1' } },
  ])
    expect(() => call('getContact', event(), envelope)).toThrow();
  expect(() => call('setRecordRead', event(), { __briefRead: { lane: 'background', args: ['c1', true] } })).toThrow();
  expect(() =>
    call('getContact', event('https://foreign.test/'), { __briefRead: { lane: 'background', args: ['c1'] } }),
  ).toThrow();
  expect(calls).toEqual([]);
});

describe('sender check', () => {
  it("accepts Brief's top frame after hash navigation and reload", () => {
    for (const url of [RENDERER, `${RENDERER}#/contacts`, `${RENDERER}#/ask?chat=1`, `${RENDERER}#/settings`])
      expect(isTrustedSender({ sender: contents, senderFrame: frame(url) } as never, check), url).toBe(true);
    const dev: SenderCheck = { ...check, rendererUrl: () => 'http://localhost:5173/' };
    expect(
      isTrustedSender({ sender: contents, senderFrame: frame('http://localhost:5173/#/contacts') } as never, dev),
    ).toBe(true);
  });
  it("refuses a subframe, a foreign origin or path, and a window that is not Brief's", () => {
    expect(isTrustedSender({ sender: contents, senderFrame: frame(RENDERER, {}) } as never, check)).toBe(false);
    expect(isTrustedSender({ sender: contents, senderFrame: frame('https://example.com/') } as never, check)).toBe(
      false,
    );
    expect(isTrustedSender({ sender: contents, senderFrame: frame('file:///tmp/evil.html') } as never, check)).toBe(
      false,
    );
    expect(isTrustedSender({ sender: { id: 2 }, senderFrame: frame(RENDERER) } as never, check)).toBe(false);
    expect(isTrustedSender({ sender: contents, senderFrame: null } as never, check)).toBe(false);
    expect(documentKey('not a url')).toBeNull();
  });
});

describe('registerAll', () => {
  it('runs a valid request exactly as declared', () => {
    const calls: string[] = [];
    const invoke = registered(allHandlers(calls));
    invoke('listContactsPage', event(), { limit: 50, filter: 'people' });
    invoke('connectConnector', event(), 'gmail');
    expect(calls).toEqual(['listContactsPage:[{"limit":50,"filter":"people"}]', 'connectConnector:["gmail"]']);
  });
  it('refuses a foreign frame before any work', () => {
    const calls: string[] = [];
    const invoke = registered(allHandlers(calls));
    expect(() => invoke('getContact', event('https://evil.example/'), 'c1')).toThrow(IpcSenderError);
    expect(() => invoke('getWhatsappHistory', event('https://evil.example/'))).toThrow(IpcSenderError);
    expect(() => invoke('chatNavigation', event(RENDERER, {}))).toThrow(IpcSenderError);
    expect(() => invoke('addChatDraftFiles', event(RENDERER, {}), '00000000-0000-4000-8000-000000000001')).toThrow(
      IpcSenderError,
    );
    expect(() => invoke('revealChatDraftFile', event('https://evil.example/'), 'a'.repeat(64))).toThrow(IpcSenderError);
    expect(() =>
      invoke('whatsappSendAction', event('https://evil.example/'), { action: 'check', operationId: 'op' }),
    ).toThrow(IpcSenderError);
    expect(() =>
      invoke('chatThreads', event('https://evil.example/'), { scope: { sources: [], accountIds: [] } }),
    ).toThrow(IpcSenderError);
    expect(() =>
      invoke('chatThreads', event(RENDERER, {}), { scope: { sources: [], accountIds: [] }, followed: true }),
    ).toThrow(IpcSenderError);
    expect(calls).toEqual([]);
  });
  it('refuses a malformed paging request, naming the field and not the value', () => {
    const calls: string[] = [];
    const invoke = registered(allHandlers(calls));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => invoke('listContactsPage', event(), { limit: -1 })).toThrow(
      new IpcArgumentError('listContactsPage', '0.limit'),
    );
    expect(() => invoke('listContactsPage', event(), { limit: 10, cursor: 5 })).toThrow(/listContactsPage: 0\.cursor/);
    expect(() => invoke('listContactsPage', event(), { limit: 10, secret: 'x' })).toThrow(IpcArgumentError);
    expect(() => invoke('getContact', event(), 'c1', 'extra')).toThrow(IpcArgumentError);
    expect(calls).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
  it('refuses an identity with an unknown kind in a Contact decision', () => {
    const calls: string[] = [];
    const invoke = registered(allHandlers(calls));
    expect(() => invoke('splitContactIdentity', event(), 'c1', { kind: 'fax', value: '1' })).toThrow(
      /splitContactIdentity: 1\.kind/,
    );
    expect(() =>
      invoke('undoContactDecision', event(), 'c1', {
        decision: 'split',
        decidedAt: 1,
        pairs: [{ a: { kind: 'email', value: 'a@b' }, b: { kind: 'x', value: 'y' } }],
      }),
    ).toThrow(IpcArgumentError);
    expect(calls).toEqual([]);
  });
  it('refuses a path or a source name in a file request', () => {
    const calls: string[] = [];
    const invoke = registered(allHandlers(calls));
    for (const id of ['/etc/passwd', '../source-files/gmail/x', 'gmail', 'ABCDEF'.repeat(11).slice(0, 64)])
      expect(() => invoke('attachmentAction', event(), id, 'reveal'), id).toThrow(IpcArgumentError);
    invoke('attachmentAction', event(), 'a'.repeat(64), 'reveal');
    expect(calls).toEqual([`attachmentAction:["${'a'.repeat(64)}","reveal"]`]);
  });
  it('refuses a handler set that misses a request or answers an undeclared one', () => {
    const handlers = allHandlers([]) as unknown as Record<string, unknown>;
    const { getStats: _drop, ...missing } = handlers;
    expect(() => registerAll({ handle: () => undefined }, missing as unknown as Handlers, check)).toThrow(
      /missing getStats/,
    );
    expect(() =>
      registerAll({ handle: () => undefined }, { ...handlers, madeUp: () => null } as unknown as Handlers, check),
    ).toThrow(/undeclared madeUp/);
  });
  it('merges domains and refuses a request handled twice', () => {
    expect(mergeHandlers({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
    expect(() => mergeHandlers({ a: 1 }, { a: 2 })).toThrow('IPC request a is declared twice');
  });
});

describe('main-thread guard (move-list-reads-off-main)', () => {
  /** A clock the handler advances, so "held" is exact and the test takes no real time. */
  function guarded(handler: (clock: { t: number }) => unknown) {
    const clock = { t: 0 };
    const lines: string[] = [];
    const handlers = { ...allHandlers([]), getContact: () => handler(clock) } as unknown as Handlers;
    const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    registerAll({ handle: (channel, fn) => map.set(channel, fn as never) }, handlers, check, {
      now: () => clock.t,
      log: (line) => lines.push(line),
    });
    return { call: (id: string) => map.get(REQUESTS.getContact.channel)!(event(), id), lines };
  }

  it('logs a synchronous handler over 100 ms once, by request name only', () => {
    const { call, lines } = guarded((clock) => {
      clock.t += 150;
      return { displayName: 'Ana Silva' };
    });
    call('secret-contact-id');
    expect(lines).toEqual(['[ipc] getContact held the main thread 150 ms']);
    expect(lines.join()).not.toMatch(/Ana|secret/);
  });

  it('logs a handler that throws after holding the thread', () => {
    const { call, lines } = guarded((clock) => {
      clock.t += 400;
      throw new Error('boom');
    });
    expect(() => call('x')).toThrow('boom');
    expect(lines).toEqual(['[ipc] getContact held the main thread 400 ms']);
  });

  it('does not count time spent awaiting another process', async () => {
    const { call, lines } = guarded((clock) => {
      clock.t += 5;
      return new Promise((resolve) =>
        setTimeout(() => {
          clock.t += 2_000;
          resolve(null);
        }, 0),
      );
    });
    await call('x');
    expect(lines).toEqual([]);
  });

  it('stays quiet at or under 100 ms', () => {
    const { call, lines } = guarded((clock) => {
      clock.t += 100;
      return null;
    });
    call('x');
    expect(lines).toEqual([]);
  });
});

// Value: protects=a quit closes the database without late renderer requests failing in main ("DB not open" logged for
// each one); fails_when=a request that arrives after the quit started reaches its handler or throws; why_new=first
// real app import 2026-12-06; seam=none
describe('requests after the quit started', () => {
  it('dispatches sign-in cancellation with the exact attempt id', () => {
    const calls: string[] = [];
    const call = registered(allHandlers(calls));
    call('browserSignInCancel', event(), 17);
    expect(calls).toEqual(['browserSignInCancel:[17]']);
    expect(() => call('browserSignInCancel', event(), 0)).toThrow();
    expect(calls).toHaveLength(1);
  });

  it('does not run a request that arrives after the quit started, and does not throw', async () => {
    const calls: string[] = [];
    const handlers = allHandlers(calls);
    const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    let quitting = false;
    registerAll(
      { handle: (channel, fn) => map.set(channel, fn as never) },
      handlers,
      check,
      undefined,
      undefined,
      () => quitting,
    );
    const call = (name: RequestName, ...args: unknown[]) => map.get(REQUESTS[name].channel)!(event(), ...args);
    call('getContact', 'a');
    expect(calls).toEqual(['getContact:["a"]']);
    quitting = true;
    const late = call('getContact', 'b');
    const effect = call('browserRepairStart');
    expect(calls).toEqual(['getContact:["a"]']);
    // The renderer's call stays open: the window closes with the quit, and main logs nothing.
    let settled = false;
    void Promise.resolve(late).then(() => (settled = true));
    void Promise.resolve(effect).then(() => (settled = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
  });

  it('routes a late send to the coordinator for durable quit refusal', () => {
    const calls: string[] = [];
    const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
    registerAll(
      { handle: (channel, fn) => map.set(channel, fn as never) },
      allHandlers(calls),
      check,
      undefined,
      undefined,
      () => true,
    );
    const call = (name: RequestName, ...args: unknown[]) => map.get(REQUESTS[name].channel)!(event(), ...args);
    void call('composeSend', 'c1', 1);
    expect(calls).toEqual(['composeSend:["c1",1]']);
  });
});
