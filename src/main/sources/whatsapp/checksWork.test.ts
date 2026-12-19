import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WhatsappSourceAccount } from '../../../db/whatsapp/whatsappAccounts';
import type { WhatsappSourceSpec } from '../../whatsappSourceDriver';
import { runWhatsappWork } from '../../workers/whatsappWork';
import { RunSlots } from '../runSlots';
import { createWhatsappChecks } from './checks';
import type { WhatsappRuntime } from './runtime';

afterEach(() => vi.useRealTimers());

type Turn = boolean | { yielded: boolean; batchesProcessed: number; moreDue?: boolean; unreachable?: boolean };

function harness(results: Turn[]) {
  const account: WhatsappSourceAccount = { id: randomUUID(), key: 'whatsapp:+14155550100', generation: 1 };
  const calls: Array<{ step: string; sync?: boolean; maxPages?: number }> = [];
  const events: string[] = [];
  const runs = new RunSlots();
  const backfill = vi.fn(
    async (spec: WhatsappSourceSpec, _signal?: AbortSignal, _reason?: string, maxPages?: number) => {
      calls.push({
        step: spec.step,
        ...(spec.sync !== undefined ? { sync: spec.sync } : {}),
        ...(maxPages !== undefined ? { maxPages } : {}),
      });
      events.push('acquire');
      const next = results.shift() ?? false;
      return {
        batchesProcessed: typeof next === 'boolean' ? 1 : next.batchesProcessed,
        contactsSeen: 0,
        contentSeen: 1,
        durationMs: 0,
        yielded: typeof next === 'boolean' ? next : next.yielded,
        ...(typeof next !== 'boolean' && next.moreDue ? { moreDue: true } : {}),
        ...(typeof next !== 'boolean' && next.unreachable ? { unreachable: true } : {}),
      };
    },
  );
  const runtime = {
    ctx: { runs, backfill },
    runs,
    account: () => account,
    spec: (_account: WhatsappSourceAccount, step: WhatsappSourceSpec['step'], extra: Partial<WhatsappSourceSpec>) =>
      ({ kind: 'whatsapp', sourceAccount: account, step, ...extra }) as WhatsappSourceSpec,
    settle: () => undefined,
  } as unknown as WhatsappRuntime;
  return { account, calls, events, checks: createWhatsappChecks(runtime, () => undefined) };
}

describe('WhatsApp checked helper turns', () => {
  it('bounds startup when the worker repeatedly yields a committed page', async () => {
    const { account, calls, checks } = harness(Array<boolean>(100).fill(true));
    await checks.runImport(account, { sync: true });
    expect(calls).toHaveLength(25);
  });

  it('continues yielded import pages without repeating sync', async () => {
    const { account, calls, checks } = harness([true, true, false]);
    await checks.runImport(account, { sync: true });
    expect(calls).toEqual([
      { step: 'messages', sync: true, maxPages: 1 },
      { step: 'messages', sync: false, maxPages: 1 },
      { step: 'messages', sync: false, maxPages: 1 },
    ]);
  });

  it('stops a zero-page store-lock yield and retries the original sync on the next run', async () => {
    const { account, calls, checks } = harness([{ yielded: true, batchesProcessed: 0 }, false]);
    await checks.runImport(account, { sync: true });
    expect(calls).toEqual([{ step: 'messages', sync: true, maxPages: 1 }]);
    await checks.runImport(account, { sync: true });
    expect(calls).toEqual([
      { step: 'messages', sync: true, maxPages: 1 },
      { step: 'messages', sync: true, maxPages: 1 },
    ]);
  });

  it('reads the next batch of due chats at once while a read leaves due chats (browser path)', async () => {
    const due = { yielded: false, batchesProcessed: 1, moreDue: true };
    const { account, calls, checks } = harness([due, due, false]);
    await checks.runImport(account, { sync: true });
    // Each next batch is a new read of the page (sync), not an import of what the last read held.
    expect(calls).toEqual([
      { step: 'messages', sync: true, maxPages: 1 },
      { step: 'messages', sync: true, maxPages: 1 },
      { step: 'messages', sync: true, maxPages: 1 },
    ]);
  });

  it('does not read a next batch for an import without a read', async () => {
    const { account, calls, checks } = harness([{ yielded: false, batchesProcessed: 1, moreDue: true }, false]);
    await checks.runImport(account, { sync: false });
    expect(calls).toEqual([{ step: 'messages', sync: false, maxPages: 1 }]);
  });

  it('ends at once when the page did not load, also with due chats left from an earlier read', async () => {
    const { account, calls, checks } = harness([
      { yielded: false, batchesProcessed: 1, moreDue: true, unreachable: true },
      { yielded: false, batchesProcessed: 1, moreDue: true, unreachable: true },
      false,
    ]);
    await checks.runImport(account, { sync: true });
    expect(calls).toEqual([{ step: 'messages', sync: true, maxPages: 1 }]);
  });

  it('runs a queued acquisition between outbound parts on the same account', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
    vi.setSystemTime(0);
    const { account, events, checks } = harness([false]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const signal = new AbortController().signal;
    const first = runWhatsappWork(account.id, 'outbound', signal, async () => {
      events.push('part1');
      await held;
    });
    for (let i = 0; i < 10 && !events.length; i++) await Promise.resolve();
    expect(events).toEqual(['part1']);
    const second = runWhatsappWork(account.id, 'outbound', signal, async () => {
      events.push('part2');
    });
    const acquisition = checks.runImport(account, { sync: true });
    release();
    await Promise.all([first, acquisition]);
    expect(events).toEqual(['part1', 'acquire']);
    await vi.advanceTimersByTimeAsync(5_000);
    await second;
    expect(events).toEqual(['part1', 'acquire', 'part2']);
  });
});
