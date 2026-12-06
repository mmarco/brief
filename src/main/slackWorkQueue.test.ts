import { expect, it, vi } from 'vitest';
import { createSlackWorkQueue } from './slackWorkQueue';

const signal = () => new AbortController().signal;
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
it('yields at the current read boundary and serializes full account operations', async () => {
  const yieldRead = vi.fn(),
    queue = createSlackWorkQueue({ yieldRead, sleep: async () => {} });
  const held = deferred(),
    order: string[] = [];
  const read = queue.run('A', 'acquire', signal(), async () => {
    order.push('read');
    await held.promise;
    order.push('settled');
  });
  await Promise.resolve();
  const send = queue.run('A', 'send', signal(), async () => {
    order.push('send');
  });
  await queue.run('B', 'send', signal(), async () => {
    order.push('other');
  });
  expect(yieldRead).toHaveBeenCalledWith('A');
  expect(order).toEqual(['read', 'other']);
  held.resolve();
  await Promise.all([read, send]);
  expect(order).toEqual(['read', 'other', 'settled', 'send']);
});
it('gives a waiting acquisition a turn after three sends and spaces dispatches', async () => {
  let now = 0;
  const waits: number[] = [];
  const queue = createSlackWorkQueue({
    now: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  });
  const held = deferred(),
    order: string[] = [];
  const first = queue.run('A', 'send', signal(), async () => {
    order.push('s0');
    await held.promise;
  });
  await Promise.resolve();
  const sends = [1, 2, 3, 4].map((i) =>
    queue.run('A', 'send', signal(), async () => {
      order.push(`s${i}`);
    }),
  );
  const read = queue.run('A', 'acquire', signal(), async () => {
    order.push('read');
  });
  held.resolve();
  await Promise.all([first, ...sends, read]);
  expect(order).toEqual(['s0', 's1', 's2', 'read', 's3', 's4']);
  expect(waits).toEqual([1000, 1000, 1000, 1000]);
});
it('aborts waiting work without releasing an active lease and quiesces before release', async () => {
  const queue = createSlackWorkQueue(),
    held = deferred(),
    controller = new AbortController(),
    work = vi.fn();
  const read = queue.run('A', 'acquire', signal(), async () => held.promise);
  const pending = queue.run('A', 'send', controller.signal, work);
  controller.abort(new Error('cancelled'));
  await expect(pending).rejects.toThrow('cancelled');
  let quiet = false;
  const quiesced = queue.quiesce('A').then(() => {
    quiet = true;
  });
  await Promise.resolve();
  expect(quiet).toBe(false);
  expect(work).not.toHaveBeenCalled();
  held.resolve();
  await read;
  await quiesced;
  expect(quiet).toBe(true);
});
// add-slack-custom-emoji-images D5: a background run (emoji downloads) gives way to every other run of its workspace.
it('tells a background run when any other work of its workspace starts to wait, and says whether work waits', async () => {
  const queue = createSlackWorkQueue({ sleep: async () => {} });
  const held = deferred(),
    asked: string[] = [];
  expect(queue.waiting('A')).toBe(false);
  const background = queue.run('A', 'acquire', signal(), async () => {
    const stop = queue.background('A', () => asked.push('yield'));
    await held.promise;
    stop();
  });
  await Promise.resolve();
  expect(queue.waiting('A')).toBe(false);
  const check = queue.run('A', 'acquire', signal(), async () => {});
  expect(asked).toEqual(['yield']);
  expect(queue.waiting('A')).toBe(true);
  expect(queue.waiting('B')).toBe(false);
  await queue.run('B', 'acquire', signal(), async () => {});
  expect(asked).toEqual(['yield']);
  held.resolve();
  await Promise.all([background, check]);
  // The registration ended with the run: later work asks nothing.
  await queue.run('A', 'acquire', signal(), async () => {});
  expect(asked).toEqual(['yield']);
});

// interleave-slack-emoji-downloads D1: the background run learns what kind of work waits.
it('tells a background run the kind of the waiting work, and says what kind waits now', async () => {
  const queue = createSlackWorkQueue({ sleep: async () => {} });
  const held = deferred(),
    asked: string[] = [];
  expect(queue.waitingKind('A')).toBe('none');
  const background = queue.run('A', 'acquire', signal(), async () => {
    const stop = queue.background('A', (kind) => asked.push(kind));
    await held.promise;
    stop();
  });
  await Promise.resolve();
  const check = queue.run('A', 'acquire', signal(), async () => {});
  expect(queue.waitingKind('A')).toBe('acquire');
  const send = queue.run('A', 'send', signal(), async () => {});
  expect(queue.waitingKind('A')).toBe('urgent');
  expect(asked).toEqual(['acquire', 'send']);
  held.resolve();
  await Promise.all([background, check, send]);
  expect(queue.waitingKind('A')).toBe('none');
});
