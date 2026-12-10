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

describe('WhatsApp page turns on the browser path (add-browser-session-sources task 9.4)', () => {
  it('a send queued during a check gets the next turn, and the check is not starved by later sends', async () => {
    const work = createWhatsappWorkCoordinator({ now: () => 0, wait: async () => undefined, outboundSpacingMs: 0 });
    const seen: string[] = [];
    const signal = new AbortController().signal;
    const sends: Array<Promise<void>> = [];
    // A check is one acquisition turn for each committed page, as pagedImport runs it; a download is one turn too.
    const check = (async () => {
      for (const page of [1, 2, 3])
        await work.runWhatsappWork('a', 'acquisition', signal, async () => {
          seen.push(`page${page}`);
          if (page === 1)
            for (const n of [1, 2, 3])
              sends.push(
                work.runWhatsappWork('a', 'outbound', signal, async () => {
                  seen.push(`send${n}`);
                }),
              );
        });
    })();
    const download = work.runWhatsappWork('a', 'acquisition', signal, async () => {
      seen.push('download');
    });
    await Promise.all([check, download, ...sends]);
    expect(seen.slice(0, 3)).toEqual(['page1', 'send1', 'send2']);
    // After 2 sends in a row, page work gets a turn; every send and page runs, 1 at a time.
    expect(seen[3]).toMatch(/^(download|page2)$/);
    expect([...seen].sort()).toEqual(['download', 'page1', 'page2', 'page3', 'send1', 'send2', 'send3']);
    expect(seen.indexOf('send3')).toBeLessThan(seen.indexOf('page3'));
  });
});

describe('a waiting write ends an acquisition turn early (owner decision 2026-12-08)', () => {
  /** Records each ask and its withdrawal in `seen`. */
  const asks = (seen: string[]) => (accountId: string) => {
    seen.push(`ask:${accountId}`);
    return () => void seen.push(`withdraw:${accountId}`);
  };

  // Value: protects=a WhatsApp write does not wait for a whole older-history or media turn (removal review 17.13,
  // owner decision 2026-12-08); fails_when=a write queued behind a running acquisition turn asks nothing of it, or the
  // ask stays after the turn ends; why_new=the lane had no way to ask a running turn to end early
  it('asks the running acquisition turn to end early when a write waits, and withdraws the ask when the turn ends', async () => {
    const seen: string[] = [];
    const work = createWhatsappWorkCoordinator({
      now: () => 0,
      wait: async () => undefined,
      outboundSpacingMs: 0,
      onWriteWaiting: asks(seen),
    });
    const hold = turn();
    const signal = new AbortController().signal;
    const history = work.runWhatsappWork('a', 'acquisition', signal, () => hold.held);
    await tick();
    expect(seen).toEqual([]);
    // A status read is not a write: it asks nothing.
    const status = work.runWhatsappWork('a', 'status', signal, async () => void seen.push('status'));
    await tick();
    expect(seen).toEqual([]);
    const send = work.runWhatsappWork('a', 'outbound', signal, async () => void seen.push('send'));
    await tick();
    expect(seen).toEqual(['ask:a']);
    hold.release();
    await Promise.all([history, send, status]);
    expect(seen).toEqual(['ask:a', 'withdraw:a', 'send', 'status']);
  });

  it('does not ask the page turn that 2 writes in a row gave to acquisition', async () => {
    const seen: string[] = [];
    const work = createWhatsappWorkCoordinator({
      now: () => 0,
      wait: async () => undefined,
      outboundSpacingMs: 0,
      onWriteWaiting: asks(seen),
    });
    const first = turn();
    const fair = turn();
    const signal = new AbortController().signal;
    const active = work.runWhatsappWork('a', 'acquisition', signal, () => first.held);
    const page = work.runWhatsappWork('a', 'acquisition', signal, async () => {
      seen.push('page');
      await fair.held;
    });
    const sends = [1, 2, 3].map((n) =>
      work.runWhatsappWork('a', 'outbound', signal, async () => void seen.push(`send${n}`)),
    );
    await tick();
    expect(seen).toEqual(['ask:a']);
    first.release();
    await Promise.all([active, sends[0], sends[1]]);
    await tick();
    // The fair page turn runs while send3 waits, and nobody asks it to end early.
    expect(seen).toEqual(['ask:a', 'withdraw:a', 'send1', 'send2', 'page']);
    fair.release();
    await Promise.all([page, ...sends]);
    expect(seen).toEqual(['ask:a', 'withdraw:a', 'send1', 'send2', 'page', 'send3']);
  });

  it('asks when a paced write becomes due, not while it waits for its spacing', async () => {
    let now = 0;
    const waits: Array<() => void> = [];
    const seen: string[] = [];
    const work = createWhatsappWorkCoordinator({
      now: () => now,
      wait: async () => new Promise<void>((resolve) => waits.push(resolve)),
      onWriteWaiting: asks(seen),
    });
    const signal = new AbortController().signal;
    await work.runWhatsappWork('a', 'outbound', signal, async () => void seen.push('first'));
    const hold = turn();
    const history = work.runWhatsappWork('a', 'acquisition', signal, () => hold.held);
    const second = work.runWhatsappWork('a', 'outbound', signal, async () => void seen.push('second'));
    await tick();
    expect(seen).toEqual(['first']);
    now = 5_000;
    waits.splice(0).forEach((resolve) => resolve());
    await tick();
    expect(seen).toEqual(['first', 'ask:a']);
    hold.release();
    await Promise.all([history, second]);
    expect(seen).toEqual(['first', 'ask:a', 'withdraw:a', 'second']);
  });

  it('withdraws the ask when the waiting write is cancelled', async () => {
    const seen: string[] = [];
    const work = createWhatsappWorkCoordinator({ onWriteWaiting: asks(seen) });
    const hold = turn();
    const history = work.runWhatsappWork('a', 'acquisition', new AbortController().signal, () => hold.held);
    const abort = new AbortController();
    const send = work.runWhatsappWork('a', 'outbound', abort.signal, async () => void seen.push('send'));
    await tick();
    abort.abort();
    await expect(send).rejects.toThrow();
    expect(seen).toEqual(['ask:a', 'withdraw:a']);
    hold.release();
    await history;
  });
});
