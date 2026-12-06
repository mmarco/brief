import { afterEach, it, expect, vi } from 'vitest';
import { QUIT_STEP_BOUND_MS, quitSteps, runQuitSequence } from './quitSequence';

afterEach(() => {
  vi.useRealTimers();
});

it('quits after every step even when dispose rejects and close throws', async () => {
  const ran: string[] = [],
    errors: string[] = [];
  let quits = 0;
  await runQuitSequence(
    [
      [
        'settle',
        async () => {
          ran.push('settle');
        },
      ],
      [
        'dispose',
        async () => {
          ran.push('dispose');
          throw new Error('kill failed');
        },
      ],
      [
        'close',
        () => {
          ran.push('close');
          throw new Error('database is busy');
        },
      ],
    ],
    () => {
      quits++;
    },
    (stage) => errors.push(stage),
  );
  expect(ran).toEqual(['settle', 'dispose', 'close']);
  expect(errors).toEqual(['dispose', 'close']);
  expect(quits).toBe(1);
});

it('still quits when the error logger itself throws', async () => {
  let quits = 0;
  await expect(
    runQuitSequence(
      [
        [
          'dispose',
          () => {
            throw new Error('kill failed');
          },
        ],
      ],
      () => {
        quits++;
      },
      () => {
        throw new Error('log failed');
      },
    ),
  ).rejects.toThrow('log failed');
  expect(quits).toBe(1);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

it('closes the database only after the retrieval worker has exited (14.7)', async () => {
  const order: string[] = [];
  const retrieval = deferred();
  let quits = 0;
  const done = runQuitSequence(
    quitSteps({
      settle: async () => {
        order.push('settled');
      },
      dispose: [
        async () => {
          order.push('backfill-exited');
        },
        () =>
          retrieval.promise.then(() => {
            order.push('retrieval-exited');
          }),
      ],
      close: () => {
        order.push('close');
      },
    }),
    () => {
      quits++;
    },
    () => undefined,
  );
  await flush();
  // The backfill worker is gone, but the retrieval worker still holds the database.
  expect(order).toEqual(['settled', 'backfill-exited']);
  expect(quits).toBe(0);
  retrieval.resolve();
  await done;
  expect(order).toEqual(['settled', 'backfill-exited', 'retrieval-exited', 'close']);
  expect(quits).toBe(1);
});

it('waits for the retrieval worker even when the backfill worker fails to stop', async () => {
  const order: string[] = [],
    errors: string[] = [];
  const retrieval = deferred();
  const done = runQuitSequence(
    quitSteps({
      settle: async () => undefined,
      dispose: [
        async () => {
          throw new Error('kill failed');
        },
        () =>
          retrieval.promise.then(() => {
            order.push('retrieval-exited');
          }),
      ],
      close: () => {
        order.push('close');
      },
    }),
    () => undefined,
    (stage) => errors.push(stage),
  );
  await flush();
  expect(order).toEqual([]);
  retrieval.resolve();
  await done;
  expect(order).toEqual(['retrieval-exited', 'close']);
  expect(errors).toEqual(['dispose']);
});

it('closes the database after a bounded wait when a worker never exits', async () => {
  vi.useFakeTimers();
  const order: string[] = [];
  let quits = 0;
  const done = runQuitSequence(
    quitSteps({
      settle: async () => undefined,
      dispose: [async () => undefined, () => new Promise<void>(() => undefined)],
      close: () => {
        order.push('close');
      },
    }),
    () => {
      quits++;
    },
    () => undefined,
  );
  await vi.advanceTimersByTimeAsync(QUIT_STEP_BOUND_MS - 1);
  expect(order).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(order).toEqual(['close']);
  expect(quits).toBe(1);
});

it('bounds the settle wait the same way', async () => {
  vi.useFakeTimers();
  const order: string[] = [];
  const done = runQuitSequence(
    quitSteps({
      settle: () => new Promise<void>(() => undefined),
      dispose: [
        async () => {
          order.push('disposed');
        },
      ],
      close: () => {
        order.push('close');
      },
    }),
    () => undefined,
    () => undefined,
  );
  await vi.advanceTimersByTimeAsync(QUIT_STEP_BOUND_MS);
  await done;
  expect(order).toEqual(['disposed', 'close']);
});

it('waits for a draining mail Send past the step bound, up to its own bound, before the database closes', async () => {
  vi.useFakeTimers();
  const order: string[] = [];
  const sending = deferred();
  const done = runQuitSequence(
    quitSteps({
      compose: () =>
        sending.promise.then(() => {
          order.push('compose-stopped');
        }),
      composeBoundMs: 45_000,
      settle: async () => {
        order.push('settled');
      },
      dispose: [],
      close: () => {
        order.push('close');
      },
    }),
    () => undefined,
    () => undefined,
  );
  await vi.advanceTimersByTimeAsync(QUIT_STEP_BOUND_MS * 2);
  expect(order).toEqual([]);
  sending.resolve();
  await done;
  expect(order).toEqual(['compose-stopped', 'settled', 'close']);
});

it('closes the database once a draining mail Send outlasts its own bound', async () => {
  vi.useFakeTimers();
  const order: string[] = [];
  const done = runQuitSequence(
    quitSteps({
      compose: () => new Promise<void>(() => undefined),
      composeBoundMs: 45_000,
      settle: async () => undefined,
      dispose: [],
      close: () => {
        order.push('close');
      },
    }),
    () => undefined,
    () => undefined,
  );
  await vi.advanceTimersByTimeAsync(45_000 - 1);
  expect(order).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await done;
  expect(order).toEqual(['close']);
});

it('launch-location step drains before the profile closes (complete-uat-ws10-navigation-recovery D2)', async () => {
  const ran: string[] = [];
  let release: () => void = () => undefined;
  const draining = new Promise<void>((resolve) => {
    release = resolve;
  });
  const done = runQuitSequence(
    quitSteps({
      settle: async () => ran.push('settle'),
      dispose: [async () => ran.push('dispose')],
      launchLocation: () => draining.then(() => ran.push('launch-location')),
      close: () => ran.push('close'),
    }),
    () => ran.push('quit'),
    () => undefined,
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ran).toEqual(['settle', 'dispose']);
  release();
  await done;
  expect(ran).toEqual(['settle', 'dispose', 'launch-location', 'close', 'quit']);
});
