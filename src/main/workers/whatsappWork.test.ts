import { describe, expect, it } from 'vitest';
import { createWhatsappWorkCoordinator } from './whatsappWork';

const turn = () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
};
const tick = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe('WhatsApp account turns', () => {
  it('serializes session-owning work while another account advances', async () => {
    const work = createWhatsappWorkCoordinator();
    const hold = turn();
    const seen: string[] = [];
    const first = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, async () => {
      seen.push('sync');
      await hold.held;
    });
    const later = work.runWhatsappWork('a', 'outbound', new AbortController().signal, async () => {
      seen.push('send');
    });
    const other = work.runWhatsappWork('b', 'acquisition', new AbortController().signal, async () => {
      seen.push('other');
    });
    await other;
    expect(seen).toEqual(['sync', 'other']);
    hold.release();
    await Promise.all([first, later]);
    expect(seen).toEqual(['sync', 'other', 'send']);
  });

  it('gives waiting outbound the next safe turn, then one acquisition after two parts', async () => {
    const work = createWhatsappWorkCoordinator({ now: () => 0, wait: async () => undefined, outboundSpacingMs: 0 });
    const hold = turn();
    const seen: string[] = [];
    const active = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, async () => {
      await hold.held;
    });
    const acquire = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, async () => {
      seen.push('acquire');
    });
    const sends = [1, 2, 3].map((n) =>
      work.runWhatsappWork('a', 'outbound', new AbortController().signal, async () => {
        seen.push(`part${n}`);
      }),
    );
    hold.release();
    await Promise.all([active, acquire, ...sends]);
    expect(seen).toEqual(['part1', 'part2', 'acquire', 'part3']);
  });

  it('removes an aborted queued turn without running its work', async () => {
    const work = createWhatsappWorkCoordinator();
    const hold = turn();
    const active = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, () => hold.held);
    const abort = new AbortController();
    let ran = false;
    const queued = work.runWhatsappWork('a', 'outbound', abort.signal, async () => {
      ran = true;
    });
    abort.abort();
    await expect(queued).rejects.toThrow();
    hold.release();
    await active;
    expect(ran).toBe(false);
  });

  it('keeps quiescence pending until the active callback settles', async () => {
    const work = createWhatsappWorkCoordinator();
    const hold = turn();
    const active = work.runWhatsappWork('a', 'lifecycle', new AbortController().signal, () => hold.held);
    let quiet = false;
    const waiting = work.quiesceWhatsappWork('a', 7).then(() => {
      quiet = true;
    });
    await tick();
    expect(quiet).toBe(false);
    hold.release();
    await Promise.all([active, waiting]);
    expect(quiet).toBe(true);
  });

  it('waits five seconds between outbound dispatches without giving a timed wait write authority', async () => {
    let now = 0;
    const waits: Array<() => void> = [];
    const work = createWhatsappWorkCoordinator({
      now: () => now,
      wait: async () => new Promise<void>((resolve) => waits.push(resolve)),
    });
    const seen: string[] = [];
    await work.runWhatsappWork('a', 'outbound', new AbortController().signal, async () => {
      seen.push('first');
    });
    const second = work.runWhatsappWork('a', 'outbound', new AbortController().signal, async () => {
      seen.push('second');
    });
    await tick();
    expect(seen).toEqual(['first']);
    const acquisition = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, async () => {
      seen.push('acquire');
    });
    await acquisition;
    expect(seen).toEqual(['first', 'acquire']);
    now = 5_000;
    waits.splice(0).forEach((resolve) => resolve());
    await second;
    expect(seen).toEqual(['first', 'acquire', 'second']);
  });

  it('paces a second outbound part from the first part settling after a long upload', async () => {
    let now = 0;
    const waits: Array<() => void> = [];
    const work = createWhatsappWorkCoordinator({
      now: () => now,
      wait: async () => new Promise<void>((resolve) => waits.push(resolve)),
    });
    const hold = turn();
    const seen: string[] = [];
    const signal = new AbortController().signal;
    const first = work.runWhatsappWork('a', 'outbound', signal, async () => {
      seen.push('first:start');
      await hold.held;
      seen.push('first:settled');
    });
    await tick();
    const second = work.runWhatsappWork('a', 'outbound', signal, async () => {
      seen.push('second:start');
    });
    now = 60_000;
    hold.release();
    await first;
    await tick();
    expect(seen).toEqual(['first:start', 'first:settled']);
    now = 65_000;
    waits.splice(0).forEach((resolve) => resolve());
    await second;
    expect(seen).toEqual(['first:start', 'first:settled', 'second:start']);
  });
});
