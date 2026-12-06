import { expect, it, vi } from 'vitest';
import { MediaClient } from './media-client';
import type { WorkerHandle } from './utility-client';
import { EventEmitter } from 'node:events';
it('kills the actual utility and waits for exit rather than only discarding a decode reply', async () => {
  let reply!: (message: unknown) => void,
    exit!: (code: number) => void,
    killed = false,
    requestId = 0;
  const child: WorkerHandle = {
    on: (event, cb) => {
      if (event === 'message') reply = cb as (message: unknown) => void;
      else exit = cb as (code: number) => void;
    },
    kill: () => {
      killed = true;
      return true;
    },
    postMessage: (msg) => {
      requestId = (msg as { id: number }).id;
    },
  };
  const client = new MediaClient('/owned/worker', () => child),
    abort = new AbortController();
  const run = client.run(
    { type: 'image', input: '/owned/input', output: '/owned/output', conversion: 'tiff', page: 0, font: '/owned/font' },
    abort.signal,
    30000,
  );
  let settled = false;
  const cancelled = expect(
    run.finally(() => {
      settled = true;
    }),
  ).rejects.toThrow('preview-cancelled');
  abort.abort();
  await Promise.resolve();
  expect(killed).toBe(true);
  expect(settled).toBe(false);
  reply({ id: requestId, type: 'result', value: 'stale' });
  exit(0);
  await cancelled;
  expect(settled).toBe(true);
  await expect(
    client.run(
      { type: 'image', input: 'x', output: 'y', conversion: 'tiff', page: 0, font: 'z' },
      new AbortController().signal,
      1,
    ),
  ).rejects.toThrow('preview-cancelled');
});
it('fences a crashed worker reply and starts a fresh child for the next request', async () => {
  const children: Array<{ reply: (message: unknown) => void; exit: (code: number) => void; id: number }> = [];
  const client = new MediaClient('/owned/worker', () => {
    const events = { reply: (_message: unknown) => {}, exit: (_code: number) => {}, id: 0 };
    children.push(events);
    return {
      on: (event, callback) => {
        if (event === 'message') events.reply = callback as typeof events.reply;
        else events.exit = callback as typeof events.exit;
      },
      postMessage: (message) => {
        events.id = (message as { id: number }).id;
      },
      kill: () => {
        queueMicrotask(() => events.exit(0));
        return true;
      },
    };
  });
  const work = { type: 'image', input: 'owned', output: 'owned', conversion: 'tiff', page: 0, font: 'owned' } as const;
  const first = client.run(work, new AbortController().signal, 30000);
  const failed = expect(first).rejects.toThrow('media worker exited');
  children[0]!.exit(1);
  await failed;
  const second = client.run(work, new AbortController().signal, 30000);
  children[0]!.reply({ id: children[0]!.id, type: 'result', value: 'stale' });
  children[1]!.reply({ id: children[1]!.id, type: 'result', value: 'current' });
  expect(await second).toBe('current');
  await client.stop();
});
it('enforces a deadline and waits for the owned exit under an injected clock', async () => {
  vi.useFakeTimers();
  let exit = (_code: number) => {},
    killed = false;
  const client = new MediaClient('/owned/worker', () => ({
    on: (event, callback) => {
      if (event === 'exit') exit = callback as typeof exit;
    },
    postMessage: () => {},
    kill: () => {
      killed = true;
      return true;
    },
  }));
  try {
    const work = {
      type: 'image',
      input: 'owned',
      output: 'owned',
      conversion: 'tiff',
      page: 0,
      font: 'owned',
    } as const;
    let settled = false;
    const run = client.run(work, new AbortController().signal, 30).finally(() => {
      settled = true;
    });
    const failed = expect(run).rejects.toThrow('preview-timeout');
    await vi.advanceTimersByTimeAsync(30);
    expect(killed).toBe(true);
    expect(settled).toBe(false);
    exit(0);
    await failed;
    expect(settled).toBe(true);
  } finally {
    vi.useRealTimers();
    await client.stop();
  }
});
it('defers an early kill until Electron supplies its spawned PID, then awaits exit', async () => {
  let kills = 0;
  const child = Object.assign(new EventEmitter(), {
    pid: undefined as number | undefined,
    postMessage: () => {},
    kill: () => {
      kills++;
      return true;
    },
  });
  const client = new MediaClient('owned', () => child as unknown as WorkerHandle),
    abort = new AbortController();
  const run = client.run(
    { type: 'image', input: 'owned', output: 'owned', conversion: 'tiff', page: 0, font: 'owned' },
    abort.signal,
    30000,
  );
  let settled = false;
  const failed = expect(
    run.finally(() => {
      settled = true;
    }),
  ).rejects.toThrow('preview-cancelled');
  abort.abort();
  await Promise.resolve();
  expect(kills).toBe(0);
  expect(settled).toBe(false);
  child.pid = 42;
  child.emit('spawn');
  expect(kills).toBe(1);
  expect(settled).toBe(false);
  child.emit('exit', 0);
  await failed;
  expect(client.pid).toBeUndefined();
});
