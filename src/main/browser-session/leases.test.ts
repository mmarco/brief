import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { attachBrowser } from '../../shared/node/browser-session/attach';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import { systemClock } from './clock';
import { BrowserPageLeases, FAIR_SLICE_MS, type LeasePurpose, type PageLease } from './leases';
import { BrowserRuntime } from './runtime';
import { FakeBrowsers, FakeClock, FakeRuntime } from './testing/fakes';

const gmail: BrowserAccountKey = { provider: 'google', accountKey: 'a@example.com' };
const slack: BrowserAccountKey = { provider: 'slack', accountKey: 'T0001' };
const whatsapp: BrowserAccountKey = { provider: 'whatsapp', accountKey: '+15550001' };

const IDLE_MS = 60_000;

function fakeLeases(o: { isUsable?: (account: BrowserAccountKey, purpose?: LeasePurpose) => boolean } = {}) {
  const clock = new FakeClock();
  const runtime = new FakeRuntime();
  const browsers = new FakeBrowsers();
  const leases = new BrowserPageLeases({
    runtime,
    clock,
    idleStopMs: IDLE_MS,
    isUsable: o.isUsable ?? (() => true),
    attach: browsers.attach,
  });
  return { clock, runtime, browsers, leases };
}

/** Lets every queued promise callback run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const never = () => new AbortController().signal;

describe('BrowserPageLeases with fakes', () => {
  it('keeps Microsoft verification, sync, files and Teams independent across idle time', async () => {
    const { leases, clock, runtime } = fakeLeases();
    const account = { provider: 'microsoft', accountKey: 'tenant:ada@example.org' } as const;
    const asked: string[] = [];
    const tabs = (['teams.history', 'outlook-mail.sync', 'outlook-mail.files', 'verify'] as const).map((feature) => ({
      ...account,
      feature,
      generation: '1',
    }));
    await leases.reconcile(tabs);
    expect(runtime.mode()).toBe('hidden');
    expect(leases.tabCounts()).toEqual({ enabled: 4, open: 3 });
    const grants = await Promise.all(
      tabs.map(({ feature }) =>
        leases.acquire(account, never(), {
          feature,
          onYield: () => asked.push(feature),
          ...(feature === 'verify' ? { purpose: 'check', background: true } : {}),
        }),
      ),
    );
    expect(new Set(grants.map((g) => g.targetId)).size).toBe(4);
    let released = false;
    const done = leases.whenReleased(account).then(() => {
      released = true;
    });
    grants.slice(1).forEach((g) => g.release());
    await settle();
    expect(released).toBe(false);
    grants[0]!.release();
    await done;
    clock.advance(IDLE_MS * 2);
    await settle();
    expect(asked).toEqual([]);
    const again = await leases.acquire(account, never(), { feature: 'teams.history' });
    expect(again.targetId).toBe(grants[0]!.targetId);
    again.release();
    await leases.reconcile([]);
    clock.advance(IDLE_MS);
    await settle();
    expect(runtime.mode()).toBe('stopped');
  });

  it('keeps a check running alongside new work and yields to visible sign-in', async () => {
    const { leases } = fakeLeases();
    const asked: string[] = [];
    const check = await leases.acquire(gmail, never(), {
      purpose: 'check',
      background: true,
      onYield: () => asked.push('check'),
    });
    const other = await leases.acquire(gmail, never(), { feature: 'gmail.sync' });
    expect(asked).toEqual([]);
    const hold = leases.holdAll();
    expect(asked).toEqual(['check']);
    other.release();
    check.release();
    (await hold).release();
  });

  it('declines a background check during a visible sign-in', async () => {
    const { leases, runtime } = fakeLeases();
    await runtime.startVisible([]);
    await expect(
      leases.acquire(gmail, never(), { purpose: 'check', background: true, onYield: () => undefined }),
    ).rejects.toThrow('background-lease-busy');
    runtime.quit();
  });
  it('blocks the leases of a provider and every hold until its task ends', async () => {
    // Spec: scenario "Brief stops during Disconnect": the replayed removal runs before work of that provider.
    const { leases } = fakeLeases();
    let finish: () => void = () => undefined;
    leases.blockProviders(['google'], new Promise<void>((resolve) => (finish = resolve)));
    let gmailGranted = false;
    let held = false;
    const gmailLease = leases.acquire(gmail, never()).then((lease) => ((gmailGranted = true), lease));
    const slackLease = await leases.acquire(slack, never());
    slackLease.release();
    const hold = leases.holdAll().then((h) => ((held = true), h));
    await settle();
    expect(gmailGranted).toBe(false);
    expect(held).toBe(false);
    finish();
    // The hold waited first, so it is granted first.
    (await hold).release();
    (await gmailLease).release();
    expect(gmailGranted && held).toBe(true);
  });

  it('starts Chrome hidden on first use and opens 1 page for each account', async () => {
    const { runtime, browsers, leases } = fakeLeases();
    const [a, b, c] = await Promise.all([gmail, slack, whatsapp].map((account) => leases.acquire(account, never())));
    expect(runtime.starts).toEqual(['hidden']);
    expect(new Set([a!.targetId, b!.targetId, c!.targetId]).size).toBe(3);
    expect(browsers.pageCount(runtime.endpoint())).toBe(3);
    a!.release();
    b!.release();
    c!.release();
  });

  it('reuses the page of an account for its next lease', async () => {
    const { runtime, browsers, leases } = fakeLeases();
    const first = await leases.acquire(gmail, never());
    first.release();
    const second = await leases.acquire(gmail, never());
    expect(second.targetId).toBe(first.targetId);
    expect(second.leaseId).not.toBe(first.leaseId);
    expect(browsers.pageCount(runtime.endpoint())).toBe(1);
    second.release();
  });

  it('grants 2 leases of 1 account one after the other', async () => {
    const { leases } = fakeLeases();
    const first = await leases.acquire(gmail, never());
    let second: PageLease | undefined;
    const pending = leases.acquire(gmail, never()).then((lease) => (second = lease));
    await settle();
    expect(second).toBeUndefined();
    first.release();
    await pending;
    expect(second?.targetId).toBe(first.targetId);
    second?.release();
  });

  it('does not let one account wait for another', async () => {
    const { leases } = fakeLeases();
    const held = await leases.acquire(gmail, never());
    const other = await leases.acquire(slack, never());
    expect(other.targetId).not.toBe(held.targetId);
    held.release();
    other.release();
  });

  it('a waiting hold asks each held lease that can yield to yield, once, and is granted after they release', async () => {
    // D3: a sign-in waits only for the request in flight of each account, not for a whole import run.
    const { leases } = fakeLeases();
    const asked: string[] = [];
    const run = await leases.acquire(gmail, never(), { onYield: () => asked.push('gmail') });
    const write = await leases.acquire(slack, never());
    let hold: { release(): void } | undefined;
    const holding = leases.holdAll().then((h) => (hold = h));
    await settle();
    expect(asked).toEqual(['gmail']);
    // A second pump (another request that waits) does not ask again.
    const queued = leases.acquire(whatsapp, never());
    await settle();
    expect(asked).toEqual(['gmail']);
    run.release();
    await settle();
    // The lease that cannot yield (a write) still settles first.
    expect(hold).toBeUndefined();
    write.release();
    await holding;
    hold!.release();
    (await queued).release();
    // A lease granted after the hold is not asked for an earlier hold.
    const again = await leases.acquire(gmail, never(), { onYield: () => asked.push('again') });
    again.release();
    expect(asked).toEqual(['gmail']);
  });

  // Value: protects=a sign-in window opens soon while imports run: the hold tells each run that a sign-in waits, also a
  // run that a waiter of its account asked before; fails_when=the hold gives no reason, or skips a run that was asked
  // already, so the run keeps its page until its next committed page (up to 5 minutes);
  // why_new=owner report of 2026-12-08: the WhatsApp window took long while Google and Microsoft imported; seam=none
  it('a waiting hold tells each held run that a sign-in waits, also a run that a waiter asked before', async () => {
    const { leases } = fakeLeases();
    const asked: string[] = [];
    const run = await leases.acquire(whatsapp, never(), {
      onYield: (why) => asked.push(`whatsapp:${why ?? 'waiter'}`),
    });
    const other = await leases.acquire(gmail, never(), { onYield: (why) => asked.push(`gmail:${why ?? 'waiter'}`) });
    // A write of the same account waits: the run is asked with no reason.
    const write = leases.acquire(whatsapp, never());
    await settle();
    expect(asked).toEqual(['whatsapp:waiter']);
    let hold: { release(): void } | undefined;
    const holding = leases.holdAll().then((h) => (hold = h));
    await settle();
    expect(asked).toEqual(['whatsapp:waiter', 'whatsapp:sign-in', 'gmail:sign-in']);
    // A later pump does not ask again.
    const queued = leases.acquire(slack, never());
    await settle();
    expect(asked).toHaveLength(3);
    run.release();
    other.release();
    await holding;
    hold!.release();
    (await write).release();
    (await queued).release();
  });

  // Value: protects=the 4 Google apps of 1 account share 1 page fairly: a long Gmail walk gives the page to a waiting
  // Calendar run within the slice, round-robin; fails_when=a waiting source of the same account waits for the whole
  // run, or a run that nobody waits for is asked to yield; why_new=first real app import 2026-12-06 (Calendar, Contacts
  // and Drive imported nothing for 7.7 min); seam=none
  it('asks a long run to yield when another source of the same account waits, after the fair slice', async () => {
    const { clock, leases } = fakeLeases();
    const asked: string[] = [];
    const gmailRun = await leases.acquire(gmail, never(), { onYield: () => asked.push('gmail') });
    // Nobody waits: the run keeps the page.
    clock.advance(FAIR_SLICE_MS * 3);
    await settle();
    expect(asked).toEqual([]);

    let calendar: PageLease | undefined;
    const calendarWait = leases
      .acquire(gmail, never(), { onYield: () => asked.push('calendar') })
      .then((lease) => (calendar = lease));
    await settle();
    // The Gmail run held the page longer than the slice: it is asked at once, only once.
    expect(asked).toEqual(['gmail']);
    // Another account's lease is not asked: it does not share the page.
    const slackRun = await leases.acquire(slack, never(), { onYield: () => asked.push('slack') });
    clock.advance(FAIR_SLICE_MS);
    await settle();
    expect(asked).toEqual(['gmail']);
    // The run ends at its next request and releases the page; the waiting Calendar run gets it.
    gmailRun.release();
    await calendarWait;
    expect(calendar?.targetId).toBe(gmailRun.targetId);

    // Round-robin: the yielded Gmail run asks again, and Calendar gives the page back after its own slice.
    let gmailAgain: PageLease | undefined;
    const gmailWait = leases
      .acquire(gmail, never(), { onYield: () => asked.push('gmail-again') })
      .then((lease) => (gmailAgain = lease));
    await settle();
    expect(asked).toEqual(['gmail']);
    clock.advance(FAIR_SLICE_MS - 1);
    await settle();
    expect(asked).toEqual(['gmail']);
    clock.advance(1);
    await settle();
    expect(asked).toEqual(['gmail', 'calendar']);
    calendar!.release();
    await gmailWait;
    expect(gmailAgain).toBeDefined();
    gmailAgain!.release();
    slackRun.release();
  });

  // Value: protects=a write never waits a fair slice behind an import of its account (D1, D6); fails_when=a waiting
  // write (a lease that cannot yield) waits up to 30 s before the import is asked to yield; why_new=removal review
  // 17.13 item 8 (a WhatsApp write waited about 1 minute behind an import turn)
  it('asks a run to yield at once when a write of the same account waits', async () => {
    const { leases } = fakeLeases();
    const asked: string[] = [];
    const run = await leases.acquire(whatsapp, never(), { onYield: () => asked.push('import') });
    let write: PageLease | undefined;
    const writeWait = leases.acquire(whatsapp, never()).then((lease) => (write = lease));
    await settle();
    expect(asked).toEqual(['import']);
    expect(write).toBeUndefined();
    run.release();
    await writeWait;
    write!.release();
  });

  // Value: protects=a WhatsApp write that waits in its account's lane ends a running history or media turn early
  // (owner decision 2026-12-08); fails_when=a write that waits outside the leases asks nothing of the held run, or a
  // run granted after the ask is not asked; why_new=removal review 17.13 open item (the write waited in the lane)
  it('asks the held run to yield at once for a write that waits outside the leases, until the ask is withdrawn', async () => {
    const { leases } = fakeLeases();
    const asked: string[] = [];
    const run = await leases.acquire(whatsapp, never(), { onYield: () => asked.push('history') });
    const withdraw = leases.urgeYield(whatsapp);
    await settle();
    expect(asked).toEqual(['history']);
    run.release();
    // A run that gets the page while the ask is still out is asked at its grant.
    const next = await leases.acquire(whatsapp, never(), { onYield: () => asked.push('media') });
    await settle();
    expect(asked).toEqual(['history', 'media']);
    next.release();
    withdraw();
    withdraw();
    // After the ask is withdrawn, a run keeps its page; a run of another account was never asked.
    const later = await leases.acquire(whatsapp, never(), { onYield: () => asked.push('later') });
    const other = await leases.acquire(slack, never(), { onYield: () => asked.push('slack') });
    const otherWithdraw = leases.urgeYield(gmail);
    await settle();
    expect(asked).toEqual(['history', 'media']);
    otherWithdraw();
    later.release();
    other.release();
  });

  it('holdAll waits for held leases and grants nothing until the hold is released', async () => {
    const { leases } = fakeLeases();
    const held = await leases.acquire(gmail, never());
    let hold: { release(): void } | undefined;
    const holding = leases.holdAll().then((h) => (hold = h));
    await settle();
    expect(hold).toBeUndefined();

    let queued: PageLease | undefined;
    const waiting = leases.acquire(slack, never()).then((lease) => (queued = lease));
    held.release();
    await holding;
    await settle();
    expect(hold).toBeDefined();
    expect(queued).toBeUndefined();
    expect(leases.busy()).toBe(true);

    hold!.release();
    await waiting;
    expect(queued).toBeDefined();
    queued!.release();
  });

  it('stops Chrome after idleStopMs with no lease and no waiter', async () => {
    const { clock, runtime, leases } = fakeLeases();
    const lease = await leases.acquire(gmail, never());
    clock.advance(IDLE_MS * 2);
    expect(runtime.mode()).toBe('hidden');
    lease.release();
    expect(leases.busy()).toBe(false);
    clock.advance(IDLE_MS - 1);
    await settle();
    expect(runtime.mode()).toBe('hidden');
    clock.advance(1);
    await settle();
    expect(runtime.mode()).toBe('stopped');
    expect(runtime.stops).toBe(1);
  });

  it('does not stop Chrome while a hold is active', async () => {
    const { clock, runtime, leases } = fakeLeases();
    (await leases.acquire(gmail, never())).release();
    const hold = await leases.holdAll();
    clock.advance(IDLE_MS * 2);
    await settle();
    expect(runtime.stops).toBe(0);
    hold.release();
    clock.advance(IDLE_MS);
    await settle();
    expect(runtime.stops).toBe(1);
  });

  it('a new lease cancels the idle stop, and opens a new page after Chrome stopped', async () => {
    const { clock, runtime, browsers, leases } = fakeLeases();
    const first = await leases.acquire(gmail, never());
    first.release();
    clock.advance(IDLE_MS / 2);
    const second = await leases.acquire(gmail, never());
    clock.advance(IDLE_MS);
    await settle();
    expect(runtime.stops).toBe(0);
    second.release();
    clock.advance(IDLE_MS);
    await settle();
    expect(runtime.stops).toBe(1);

    const third = await leases.acquire(gmail, never());
    expect(runtime.starts).toEqual(['hidden', 'hidden']);
    expect(browsers.pageCount(runtime.endpoint())).toBe(1);
    expect(third.targetId).not.toBe(first.targetId);
    third.release();
  });

  it('refuses an account that is not usable', async () => {
    const { runtime, leases } = fakeLeases({ isUsable: (account) => account.provider !== 'slack' });
    await expect(leases.acquire(slack, never())).rejects.toThrow(/not usable/);
    expect(runtime.starts).toEqual([]);
    expect(leases.busy()).toBe(false);
  });

  it('gives the check of an account that needs an update its page, and no page for work', async () => {
    // D7: the check of a changed web app reads the identity; the account's reads and writes stay stopped.
    const { leases } = fakeLeases({
      isUsable: (account, purpose) => account.provider !== 'whatsapp' || purpose === 'check',
    });
    await expect(leases.acquire(whatsapp, never())).rejects.toThrow(/not usable/);
    const check = await leases.acquire(whatsapp, never(), { purpose: 'check' });
    check.release();
  });

  it('refuses a waiting account that becomes unusable before its turn', async () => {
    let usable = true;
    const { leases } = fakeLeases({ isUsable: () => usable });
    const held = await leases.acquire(gmail, never());
    const waiting = leases.acquire(gmail, never());
    usable = false;
    held.release();
    await expect(waiting).rejects.toThrow(/not usable/);
  });

  it('removes a waiter whose signal aborts', async () => {
    const { leases } = fakeLeases();
    const held = await leases.acquire(gmail, never());
    const controller = new AbortController();
    const waiting = leases.acquire(gmail, controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow(/abort/i);
    held.release();
    expect(leases.busy()).toBe(false);
  });

  it('a second release of the same lease does nothing', async () => {
    const { leases } = fakeLeases();
    const first = await leases.acquire(gmail, never());
    first.release();
    const second = await leases.acquire(gmail, never());
    first.release();
    let third: PageLease | undefined;
    void leases.acquire(gmail, never()).then((lease) => (third = lease));
    await settle();
    expect(third).toBeUndefined();
    second.release();
    await settle();
    expect(third).toBeDefined();
    third!.release();
  });
});

describe.skipIf(process.platform === 'win32')('BrowserPageLeases on the test Chromium', () => {
  it('runs 1 Chrome process with 1 page for each of 3 accounts', async () => {
    // Spec: scenarios "One Chrome for all accounts" and "Chrome stops when idle".
    const userData = mkdtempSync(join(tmpdir(), 'brief-leases-'));
    let spawned = 0;
    const runtime = new BrowserRuntime({
      executablePath: testChromiumPath(),
      userData,
      spawn: (command, args, options) => {
        spawned += 1;
        return spawn(command, args, options);
      },
      clock: systemClock,
      extraArgs: TEST_CHROMIUM_ARGS,
    });
    const leases = new BrowserPageLeases({ runtime, clock: systemClock, idleStopMs: 200, isUsable: () => true });
    try {
      const held = await Promise.all([gmail, slack, whatsapp].map((account) => leases.acquire(account, never())));
      expect(spawned).toBe(1);
      const endpoint = runtime.endpoint();
      if (!endpoint) throw new Error('Chrome is not running');
      const check = await attachBrowser(endpoint);
      const targets = (await check.pages()).map((entry) => entry.targetId).sort();
      await check.close();
      expect(targets).toEqual(held.map((lease) => lease.targetId).sort());

      for (const lease of held) lease.release();
      const deadline = Date.now() + 15_000;
      while (runtime.mode() !== 'stopped' && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      expect(runtime.mode()).toBe('stopped');
    } finally {
      await leases.shutdown();
      await runtime.stop();
      rmSync(userData, { recursive: true, force: true });
    }
  }, 60_000);
});

it('reserves six independent check leases without sibling eviction and refuses a seventh', async () => {
  const { leases } = fakeLeases();
  let yields = 0;
  const check = (i: number) =>
    leases.acquire({ ...slack, accountKey: String(i) }, never(), {
      purpose: 'check',
      background: true,
      onYield: () => yields++,
    });
  const group = await Promise.all([0, 1, 2, 3, 4, 5].map(check));
  await expect(check(6)).rejects.toThrow('background-lease-busy');
  expect(yields).toBe(0);
  group.forEach((x) => x.release());
  expect(leases.busy()).toBe(false);
});

it('opens a separate verification page only for the lifetime of a check', async () => {
  const { leases } = fakeLeases();
  const ready = leases.reconcile([{ ...gmail, feature: 'verify', generation: '1' }]);
  const check = await leases.acquire(gmail, never(), { purpose: 'check', background: true, onYield: () => undefined });
  await ready;
  const page = await leases.pageOf(check);
  check.release();
  await settle();
  expect(page.isClosed()).toBe(true);
  expect(leases.tabCounts().open).toBe(0);
  const next = await leases.acquire(gmail, never(), { purpose: 'check' });
  const manualPage = await leases.pageOf(next);
  expect(next.targetId).not.toBe(check.targetId);
  next.release();
  await settle();
  expect(manualPage.isClosed()).toBe(true);
});

it('retires obsolete targets and replaces a closed page without disturbing a sibling', async () => {
  const { leases, clock } = fakeLeases();
  const sync = { ...gmail, feature: 'gmail.sync' as const, generation: '1' };
  const files = { ...gmail, feature: 'gmail.files' as const, generation: '1' };
  await leases.reconcile([sync, files]);
  const a = await leases.acquire(gmail, never(), sync);
  const b = await leases.acquire(gmail, never(), files);
  const page = await leases.pageOf(a);
  const other = await leases.pageOf(b);
  a.release();
  b.release();
  await page.close();
  clock.advance(1000);
  await settle();
  const c = await leases.acquire(gmail, never(), sync);
  expect(c.targetId).not.toBe(a.targetId);
  const next = leases.acquire(gmail, never(), sync);
  await leases.reconcile([{ ...sync, generation: '2' }, files]);
  c.release();
  await expect(next).rejects.toThrow();
  expect(other.isClosed()).toBe(false);
  await leases.reconcile([sync]);
  expect(other.isClosed()).toBe(true);
});

it('shares request turns across features and honors throttling after release', async () => {
  const { leases, clock } = fakeLeases();
  const first = await leases.acquire(gmail, never(), { feature: 'gmail.files' });
  const second = await leases.acquire(gmail, never(), { feature: 'gmail.sync' });
  await first.turns!.begin('request');
  await expect(first.turns!.begin('request')).rejects.toThrow('request-already-active');
  let started = false;
  const next = second.turns!.begin('request').then(() => {
    started = true;
  });
  await settle();
  expect(started).toBe(false);
  first.turns!.end('request', 5000);
  first.release();
  await settle();
  clock.advance(4999);
  await settle();
  expect(started).toBe(false);
  clock.advance(1);
  await next;
  second.release();
});
it('holds only Teams actions while the history tab resets the origin', async () => {
  const { leases } = fakeLeases();
  const ms = { provider: 'microsoft', accountKey: 'tenant:ada' } as const;
  const history = await leases.acquire(ms, never(), { feature: 'teams.history' });
  const action = await leases.acquire(ms, never(), { feature: 'teams.send' });
  let reset = false;
  const ready = history.turns!.begin('maintenance').then(() => {
    reset = true;
  });
  await settle();
  expect(reset).toBe(false);
  action.release();
  await ready;
  let editing = false;
  const pending = leases.acquire(ms, never(), { feature: 'teams.edit' }).then((x) => {
    editing = true;
    return x;
  });
  const mail = await leases.acquire(ms, never(), { feature: 'outlook-mail.sync' });
  expect(editing).toBe(false);
  history.turns!.end('maintenance');
  (await pending).release();
  history.release();
  mail.release();
});

it('keeps the WhatsApp outbound handoff on the history feature without interrupting verification', async () => {
  const { leases } = fakeLeases();
  const asked: string[] = [];
  const held = await leases.acquire(whatsapp, never(), {
    feature: 'whatsapp.history',
    onYield: () => asked.push('history'),
  });
  const check = await leases.acquire(whatsapp, never(), {
    purpose: 'check',
    background: true,
    onYield: () => asked.push('verify'),
  });
  const withdraw = leases.urgeYield(whatsapp);
  expect(asked).toEqual(['history']);
  withdraw();
  held.release();
  check.release();
});
it('aborts a waiting request turn without waiting for its sibling to finish', async () => {
  const { leases } = fakeLeases();
  const first = await leases.acquire(gmail, never(), { feature: 'gmail.files' });
  await first.turns!.begin('request');
  const controller = new AbortController();
  const next = await leases.acquire(gmail, controller.signal, { feature: 'gmail.sync' });
  let state = 'waiting';
  const done = next.turns!.begin('request').then(
    () => (state = 'granted'),
    () => (state = 'cancelled'),
  );
  controller.abort();
  await settle();
  const before = state;
  first.release();
  await done;
  next.release();
  expect(before).toBe('cancelled');
});

it('keeps six Microsoft targets and gives waiting actions the same page only after release', async () => {
  const { leases } = fakeLeases();
  const ms = { provider: 'microsoft', accountKey: 'tenant:case' } as const;
  const read = await Promise.all(
    (['outlook-mail.sync', 'outlook-mail.files', 'teams.history', 'verify'] as const).map((feature) =>
      leases.acquire(ms, never(), { feature, ...(feature === 'verify' ? { purpose: 'check' as const } : {}) }),
    ),
  );
  const draft = await leases.acquire(ms, never(), { feature: 'outlook-mail.draft' });
  const send = await leases.acquire(ms, never(), { feature: 'teams.send' });
  expect(new Set([...read, draft, send].map((g) => g.targetId)).size).toBe(6);
  const started: string[] = [];
  const next = (feature: 'outlook-mail.send' | 'teams.edit') =>
    leases.acquire(ms, never(), { feature }).then((grant) => {
      started.push(feature);
      return grant;
    });
  const email = next('outlook-mail.send');
  const edit = next('teams.edit');
  await settle();
  expect(started).toEqual([]);
  draft.release();
  const sent = await email;
  expect(sent.targetId).toBe(draft.targetId);
  expect(started).toEqual(['outlook-mail.send']);
  sent.release();
  send.release();
  const edited = await edit;
  expect(edited.targetId).toBe(send.targetId);
  edited.release();
  for (const [feature, target] of [
    ['outlook-mail.star', draft],
    ['teams.delete', send],
  ] as const) {
    const grant = await leases.acquire(ms, never(), { feature });
    expect(grant.targetId).toBe(target.targetId);
    grant.release();
  }
  read.forEach((g) => g.release());
});

it.each([
  [gmail, 'gmail.star', 'gmail.draft', 'gmail.files'],
  [{ provider: 'apple', accountKey: 'one' }, 'apple-mail.send', 'apple-mail.draft', 'apple-mail.sync'],
  [slack, 'slack.reaction', 'slack.send', 'slack.history'],
  [slack, 'slack.catalog', 'slack.suggest', 'slack.history'],
  [slack, 'slack.emoji-files', 'slack.files', 'slack.emoji'],
  [whatsapp, 'whatsapp.send', 'whatsapp.reaction', 'whatsapp.history'],
] as const)('shares %s %s with %s only within one account', async (account, first, next, other) => {
  const { leases } = fakeLeases();
  const held = await leases.acquire(account, never(), { feature: first });
  const sibling = await leases.acquire(account, never(), { feature: other });
  const secondAccount = await leases.acquire({ ...account, accountKey: 'another' }, never(), { feature: next });
  expect(new Set([held, sibling, secondAccount].map((g) => g.targetId)).size).toBe(3);
  held.release();
  const reused = await leases.acquire(account, never(), { feature: next });
  expect(reused.targetId).toBe(held.targetId);
  reused.release();
  sibling.release();
  secondAccount.release();
});

it.each([
  [gmail, 'gmail.files'],
  [slack, 'slack.files'],
  [whatsapp, 'whatsapp.files'],
  [{ provider: 'microsoft', accountKey: 'm' }, 'outlook-mail.files'],
  [{ provider: 'apple', accountKey: 'a' }, 'apple-mail.files'],
] as const)('rotates only the file target after ten grants for %j', async (account, feature) => {
  const { leases } = fakeLeases();
  await leases.reconcile([{ ...account, feature, generation: '1' }]);
  const sibling = await leases.acquire(gmail, never(), { feature: 'gmail.sync' });
  const first = await leases.acquire(account, never(), { feature });
  const page = await leases.pageOf(first);
  first.release();
  first.release();
  for (let i = 2; i <= 10; i++) {
    const lease = await leases.acquire(account, never(), { feature });
    expect(lease.targetId).toBe(first.targetId);
    expect(page.isClosed()).toBe(false);
    lease.release();
  }
  const cancel = new AbortController();
  const next = await leases.acquire(account, cancel.signal, { feature });
  expect(page.isClosed()).toBe(true);
  expect(next.targetId).not.toBe(first.targetId);
  const second = await leases.pageOf(next);
  cancel.abort();
  expect(second.isClosed()).toBe(false);
  next.release();
  await settle();
  expect(second.isClosed()).toBe(true);
  sibling.release();
  const again = await leases.acquire(gmail, never(), { feature: 'gmail.sync' });
  expect(again.targetId).toBe(sibling.targetId);
  again.release();
  await leases.shutdown();
});
