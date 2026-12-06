import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Db } from '../../db/index';
import { safeSyncError } from '../sourceSyncErrors';
import type { SourceContext } from './context';
import { drainFiles, type DrainOptions } from './drainFiles';
import { RunSlots } from './runSlots';

const KEY = 'gmail:files';

function context(options: { db?: Db | undefined } = { db: {} as Db }): SourceContext {
  return {
    db: options.db,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus: (id, status) => ({ id, status }),
    backfill: () => Promise.reject(new Error('unused')),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  };
}

/** A queue of `n` files; each batch takes one. A runaway drain fails the test instead of spinning. */
function queue(n: number, batch?: (left: number, signal: AbortSignal) => Promise<void> | void) {
  const state = { left: n, batches: 0 };
  const options: DrainOptions = {
    key: KEY,
    label: 'test-drain',
    tolerateFailures: false,
    remaining: () => (state.left > 0 ? String(state.left) : ''),
    batch: async (signal) => {
      state.batches++;
      if (state.batches > 20) throw new Error('runaway drain');
      state.left = Math.max(0, state.left - 1);
      await batch?.(state.left, signal);
    },
  };
  return { state, options };
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const credentialError = (): Error => Object.assign(new Error('token revoked'), { name: 'GmailAuthRevokedError' });
const permissionError = (): Error => Object.assign(new Error('denied'), { code: 'permission-denied' });

describe('drainFiles', () => {
  let warn: MockInstance<typeof console.warn>;
  let error: MockInstance<typeof console.error>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs no batch when nothing is queued', async () => {
    const ctx = context();
    const { state, options } = queue(0);
    await expect(drainFiles(ctx, options)).resolves.toBeUndefined();
    expect(state.batches).toBe(0);
  });

  it('runs no batch without an open database', async () => {
    const { state, options } = queue(3);
    await drainFiles(context({ db: undefined }), options);
    expect(state.batches).toBe(0);
  });

  it('atLeastOnce runs exactly one batch, on the first pass only, when nothing is queued', async () => {
    const ctx = context();
    // remaining(): '' before pass 1, 'x' after it (so the drain loops), '' before pass 2.
    const script = ['', 'x', ''];
    let batches = 0;
    await drainFiles(ctx, {
      key: KEY,
      label: 'test-drain',
      tolerateFailures: false,
      atLeastOnce: true,
      remaining: () => script.shift() ?? '',
      batch: async () => {
        batches++;
      },
    });
    expect(batches).toBe(1);
    expect(script).toEqual([]);
  });

  it('keeps running batches while the queue moves', async () => {
    const ctx = context();
    const { state, options } = queue(3);
    await drainFiles(ctx, options);
    expect(state).toEqual({ left: 0, batches: 3 });
  });

  it('stops after a pass that leaves the queue unchanged', async () => {
    const ctx = context();
    let batches = 0;
    await drainFiles(ctx, {
      key: KEY,
      label: 'test-drain',
      tolerateFailures: false,
      remaining: () => '2',
      batch: async () => {
        if (++batches > 20) throw new Error('runaway drain');
      },
    });
    expect(batches).toBe(1);
  });

  it('ends quietly before a batch when ready() turns false', async () => {
    const ctx = context();
    const never = queue(3);
    await expect(drainFiles(ctx, { ...never.options, ready: () => false })).resolves.toBeUndefined();
    expect(never.state.batches).toBe(0);

    let ready = true;
    const once = queue(3, () => {
      ready = false;
    });
    await expect(drainFiles(ctx, { ...once.options, ready: () => ready })).resolves.toBeUndefined();
    expect(once.state).toEqual({ left: 2, batches: 1 });
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('the test errors map to the categories that end a tolerant drain', () => {
    expect(safeSyncError(new Error('boom')).category).toBe('transient');
    expect(safeSyncError(credentialError()).category).toBe('credential');
    expect(safeSyncError(permissionError()).category).toBe('permission');
  });

  it('tolerates an ordinary failed batch, logging it, and drains the rest', async () => {
    const ctx = context();
    const { state, options } = queue(3, (left) => {
      if (left === 2) throw new Error('boom');
    });
    await expect(drainFiles(ctx, { ...options, tolerateFailures: true })).resolves.toBeUndefined();
    expect(state).toEqual({ left: 0, batches: 3 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[test-drain] file batch failed',
      expect.stringMatching(/^source-check-failed \(Error at [\w./-]+:\d+:\d+\)$/),
    );
  });

  it.each([
    ['credential', credentialError],
    ['permission', permissionError],
  ] as const)('a %s failure ends even a tolerant drain by rejecting', async (_category, make) => {
    const ctx = context();
    const failure = make();
    const { state, options } = queue(3, () => {
      throw failure;
    });
    await expect(drainFiles(ctx, { ...options, tolerateFailures: true })).rejects.toBe(failure);
    expect(state.batches).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('an intolerant drain rejects on any failure', async () => {
    const ctx = context();
    const failure = new Error('boom');
    const { state, options } = queue(3, () => {
      throw failure;
    });
    await expect(drainFiles(ctx, options)).rejects.toBe(failure);
    expect(state.batches).toBe(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('settleQuietly logs the failure that ends it and resolves', async () => {
    const ctx = context();
    const { state, options } = queue(3, () => {
      throw new Error('boom');
    });
    await expect(drainFiles(ctx, { ...options, settleQuietly: true })).resolves.toBeUndefined();
    expect(state.batches).toBe(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      '[test-drain] file drain stopped:',
      expect.stringMatching(/^source-check-failed \(Error at [\w./-]+:\d+:\d+\)$/),
    );
  });

  it('settleQuietly does not log a failure after the drain was aborted', async () => {
    const ctx = context();
    const { state, options } = queue(3, () => {
      ctx.runs.abort(KEY);
      throw new Error('boom');
    });
    await expect(drainFiles(ctx, { ...options, tolerateFailures: true, settleQuietly: true })).resolves.toBeUndefined();
    expect(state.batches).toBe(1);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('a second call with the same key joins the running drain and runs no extra batch', async () => {
    const ctx = context();
    const gate = deferred();
    const { state, options } = queue(2, async () => {
      await gate.promise;
    });
    const first = drainFiles(ctx, options);
    const second = queue(5);
    const joined = drainFiles(ctx, second.options);
    expect(joined).toBe(first);
    gate.resolve();
    await first;
    expect(state).toEqual({ left: 0, batches: 2 });
    expect(second.state.batches).toBe(0);
  });

  it('aborting the slot stops further batches, resolves, and releases the key for a new drain', async () => {
    const ctx = context();
    const gate = deferred();
    let seen: AbortSignal | undefined;
    const { state, options } = queue(5, async (_left, signal) => {
      seen = signal;
      await gate.promise;
    });
    const run = drainFiles(ctx, options);
    expect(ctx.runs.running(KEY)).toBe(run);
    expect(ctx.runs.controller(KEY)).not.toBeNull();
    await vi.waitFor(() => {
      expect(seen).toBeDefined();
    });
    ctx.runs.abort(KEY);
    expect(seen!.aborted).toBe(true);
    gate.resolve();
    await expect(run).resolves.toBeUndefined();
    expect(state.batches).toBe(1);
    expect(ctx.runs.running(KEY)).toBeNull();
    expect(ctx.runs.controller(KEY)).toBeNull();

    const next = queue(1);
    const later = drainFiles(ctx, next.options);
    expect(later).not.toBe(run);
    await later;
    expect(next.state.batches).toBe(1);
  });
});
