import { afterEach, expect, it, vi } from 'vitest';
import { ReaderClient } from './reader-client';
import { ReaderLanes } from './readerLanes';
import type { ReaderReply, ReaderRequest } from './reader-protocol';
import { READS, type ReadName } from './reader-protocol';
import type { WorkerHandle } from './utility-client';

class HeldReader implements WorkerHandle {
  sent: ReaderRequest[] = [];
  killed = false;
  message: ((value: unknown) => void) | undefined;
  exit: ((code: number) => void) | undefined;
  postMessage(value: unknown): void {
    this.sent.push(value as ReaderRequest);
  }
  on(event: 'message' | 'exit', callback: (arg: never) => void): void {
    if (event === 'message') this.message = callback as (value: unknown) => void;
    else this.exit = callback as (code: number) => void;
  }
  kill(): boolean {
    this.killed = true;
    this.exit?.(0);
    return true;
  }
  reply(value: unknown): void {
    this.message?.({ type: 'result', id: this.sent.at(-1)!.id, value } satisfies ReaderReply);
  }
}

const active: ReaderLanes[] = [];
function setup() {
  vi.useFakeTimers();
  const workers = { foreground: [] as HeldReader[], background: [] as HeldReader[] };
  const clients = {} as Record<'foreground' | 'background', ReaderClient>;
  const lanes = new ReaderLanes((lane) => {
    const client = new ReaderClient('/reader.js', '/owned/brief.db', 30_000, () => {
      const worker = new HeldReader();
      workers[lane].push(worker);
      return worker;
    });
    clients[lane] = client;
    return client;
  });
  active.push(lanes);
  return { lanes, workers, clients };
}
afterEach(async () => {
  await Promise.allSettled(active.splice(0).map((lanes) => lanes.stop()));
  vi.useRealTimers();
});

it('isolates every declared noun read from an active background operation', async () => {
  const { lanes, workers } = setup();
  let backgroundSettled = false;
  const background = lanes
    .get('background')
    .read('inspectionSummaries')
    .then(() => {
      backgroundSettled = true;
    });
  await vi.advanceTimersByTimeAsync(0);
  // This exercises transport/catalog coverage; the protocol suites exercise each domain tuple and SQL.
  const foregroundPort = lanes.get('foreground');
  const foregroundRead = foregroundPort.read.bind(foregroundPort) as (name: ReadName) => Promise<unknown>;
  for (const name of Object.keys(READS) as ReadName[]) {
    const foreground = foregroundRead(name);
    await vi.advanceTimersByTimeAsync(0);
    expect(workers.foreground[0]!.sent.at(-1)!.name).toBe(name);
    workers.foreground[0]!.reply(null);
    await expect(foreground).resolves.toBeNull();
    expect(backgroundSettled).toBe(false);
  }
  expect(workers.background[0]!.sent).toHaveLength(1);
  workers.background[0]!.reply([]);
  await background;
});

it('answers foreground while an already-running background read is held', async () => {
  const { lanes, workers } = setup();
  let backgroundSettled = false;
  const background = lanes
    .get('background')
    .read('inspectionSummaries')
    .then(() => {
      backgroundSettled = true;
    });
  await vi.advanceTimersByTimeAsync(0);
  const foreground = lanes.get('foreground').read('listContactsPage', { limit: 25 });
  await vi.advanceTimersByTimeAsync(0);
  workers.foreground[0]!.reply([]);
  await expect(foreground).resolves.toEqual([]);
  expect(backgroundSettled).toBe(false);
  expect(workers.background[0]!.sent).toHaveLength(1);
  workers.background[0]!.reply([]);
  await background;
});

it('shares queued twins within a lane but never across lanes or with dispatched reads', async () => {
  const { lanes, workers } = setup();
  const one = lanes.get('foreground').read('inspectionSummaries');
  const twin = lanes.get('foreground').read('inspectionSummaries');
  const other = lanes.get('background').read('inspectionSummaries');
  expect(one).toBe(twin);
  expect(other).not.toBe(one);
  await vi.advanceTimersByTimeAsync(0);
  const later = lanes.get('foreground').read('inspectionSummaries');
  expect(later).not.toBe(one);
  workers.foreground[0]!.reply([]);
  await one;
  expect(workers.foreground[0]!.sent).toHaveLength(2);
  workers.foreground[0]!.reply([]);
  workers.background[0]!.reply([]);
  await Promise.all([later, other]);
});

it.each(['foreground', 'background'] as const)(
  'contains a %s worker exit and reforks only that lane',
  async (failed) => {
    const { lanes, workers } = setup();
    const healthy = failed === 'foreground' ? 'background' : 'foreground';
    const bad = lanes
      .get(failed)
      .read('inspectionSummaries')
      .catch((error: unknown) => error);
    const good = lanes.get(healthy).read('inspectionSummaries');
    await vi.advanceTimersByTimeAsync(0);
    workers[failed][0]!.exit?.(1);
    expect(await bad).toBeInstanceOf(Error);
    expect(workers[healthy][0]!.killed).toBe(false);
    workers[healthy][0]!.reply([]);
    await expect(good).resolves.toEqual([]);
    const retry = lanes.get(failed).read('inspectionSummaries');
    await vi.advanceTimersByTimeAsync(0);
    expect(workers[failed]).toHaveLength(2);
    expect(workers[healthy]).toHaveLength(1);
    workers[failed][1]!.reply([]);
    await retry;
  },
);

it('ends a silent lane at thirty seconds without ending a later healthy request', async () => {
  const { lanes, workers } = setup();
  const bad = lanes
    .get('background')
    .read('inspectionSummaries')
    .catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(20_000);
  const good = lanes.get('foreground').read('inspectionSummaries');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await bad).toEqual(Error('reader-timeout'));
  expect(workers.background[0]!.killed).toBe(true);
  expect(workers.foreground[0]!.killed).toBe(false);
  workers.foreground[0]!.reply([]);
  await good;
});

it('does not fork unused readers and stops both even when one stop fails', async () => {
  const { lanes, workers, clients } = setup();
  expect(workers.foreground).toHaveLength(0);
  expect(workers.background).toHaveLength(0);
  vi.spyOn(clients.foreground, 'stop').mockRejectedValueOnce(Error('stop-failed'));
  const backgroundStop = vi.spyOn(clients.background, 'stop');
  await expect(lanes.stop()).rejects.toThrow('stop-failed');
  expect(backgroundStop).toHaveBeenCalledOnce();
  expect(workers.foreground).toHaveLength(0);
  expect(workers.background).toHaveLength(0);
});
