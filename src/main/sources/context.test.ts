import { describe, expect, it } from 'vitest';
import { runScheduledCheck, type SourceContext } from './context';
import { RunSlots } from './runSlots';

function context(): SourceContext {
  return {
    db: undefined,
    runs: new RunSlots(),
    connectorStatus: new Map(),
    setStatus: (id, status) => ({ id, status }),
    backfill: () => Promise.reject(new Error('unused')),
    scheduledAborts: new Map(),
    scheduledSettlements: new Map(),
    stopScheduled: async () => undefined,
  };
}

describe('runScheduledCheck', () => {
  it('holds the check under its key so quiesce can abort and wait for it, then frees the key', async () => {
    const ctx = context();
    let seen: AbortSignal | undefined;
    const check = runScheduledCheck(ctx, 'imessage:a', (signal) => {
      seen = signal;
      return new Promise((resolve) => signal.addEventListener('abort', () => resolve({ state: 'yielded' })));
    });
    expect(ctx.scheduledSettlements.has('imessage:a')).toBe(true);
    ctx.scheduledAborts.get('imessage:a')!.abort();
    await ctx.scheduledSettlements.get('imessage:a');
    await expect(check).resolves.toEqual({ state: 'yielded' });
    expect(seen?.aborted).toBe(true);
    expect(ctx.scheduledAborts.size + ctx.scheduledSettlements.size).toBe(0);
  });

  it('a failed check rejects to its caller but never to quiesce, and frees the key', async () => {
    const ctx = context();
    const check = runScheduledCheck(ctx, 'gmail:a', async () => {
      throw new Error('boom');
    });
    await expect(ctx.scheduledSettlements.get('gmail:a')).resolves.toBeUndefined();
    await expect(check).rejects.toThrow('boom');
    expect(ctx.scheduledAborts.size + ctx.scheduledSettlements.size).toBe(0);
  });

  it('an older check settling never frees a newer one under the same key', async () => {
    const ctx = context();
    let finishFirst!: () => void;
    const first = runScheduledCheck(
      ctx,
      'k',
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve({ state: 'completed' });
        }),
    );
    const second = runScheduledCheck(ctx, 'k', () => new Promise(() => undefined));
    const newer = ctx.scheduledAborts.get('k');
    finishFirst();
    await first;
    expect(ctx.scheduledAborts.get('k')).toBe(newer);
    expect(ctx.scheduledSettlements.has('k')).toBe(true);
    void second;
  });
});
