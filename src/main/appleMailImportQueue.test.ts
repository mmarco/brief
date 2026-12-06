import { it, expect } from 'vitest';
import { AppleMailImportQueue } from './appleMailImportQueue';
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
it('queues explicit activation and its captured window after an existing boot run', async () => {
  const entered = deferred(),
    release = deferred(),
    calls: Array<{ activate: boolean; days: number }> = [];
  const queue = new AppleMailImportQueue(async (request) => {
    calls.push(request);
    if (calls.length === 1) {
      entered.resolve();
      await release.promise;
    }
  });
  const boot = queue.run({ activate: false, days: 365 });
  await entered.promise;
  const request = { activate: true, days: 90 };
  const reimport = queue.run(request);
  request.days = 730;
  expect(queue.run({ activate: false, days: 180 })).toBe(reimport);
  expect(calls).toEqual([{ activate: false, days: 365 }]);
  release.resolve();
  await Promise.all([boot, reimport]);
  expect(calls).toEqual([
    { activate: false, days: 365 },
    { activate: true, days: 90 },
  ]);
  expect(queue.pending).toBeNull();
});
it('cancels the active import and queued activation without re-enabling after disconnect', async () => {
  const entered = deferred(),
    release = deferred();
  let calls = 0;
  const queue = new AppleMailImportQueue(async (_request, signal) => {
    calls++;
    entered.resolve();
    await release.promise;
    signal.throwIfAborted();
  });
  const boot = queue.run({ activate: false, days: 365 });
  await entered.promise;
  const reimport = queue.run({ activate: true, days: 90 });
  const settled = Promise.allSettled([boot, reimport]);
  queue.cancel();
  release.resolve();
  expect((await settled).map((r) => r.status)).toEqual(['rejected', 'rejected']);
  expect(calls).toBe(1);
  await queue.run({ activate: true, days: 180 });
  expect(calls).toBe(2);
});
it('runs an explicit reimport even when the preceding import fails', async () => {
  let calls = 0;
  const queue = new AppleMailImportQueue(async () => {
    if (++calls === 1) throw new Error('source unavailable');
  });
  const first = queue.run({ activate: false, days: 365 }),
    second = queue.run({ activate: true, days: 90 });
  expect((await Promise.allSettled([first, second])).map((r) => r.status)).toEqual(['rejected', 'fulfilled']);
  expect(calls).toBe(2);
});
