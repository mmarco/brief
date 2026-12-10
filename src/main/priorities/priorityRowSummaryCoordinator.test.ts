import { expect, it, vi } from 'vitest';
import type { MatchingGate } from '../../llm/matchingGate';
import { PriorityRowSummaryCoordinator, type SummaryRoute } from './priorityRowSummaryCoordinator';
const request = { mode: 'prioritized', bucket: 'attention', limit: 25 } as const;
const item = (id: string, priorityId = 'a') => ({ id, priorityId, version: 'v1', body: id.repeat(121) });

function setup() {
  let rows = [item('x'), item('y'), item('z', 'always')];
  const generate = vi.fn<SummaryRoute['generate']>(
    async (bodies) => new Map(bodies.map((s, i) => [i, { summary: s[0]!, compact: s[0]! }] as const)),
  );
  const gate = { tryStartMatch: vi.fn<MatchingGate['tryStartMatch']>(() => ({ ok: true })), providerWait: vi.fn() };
  const route = vi.fn(() => ({ fingerprint: 'model', generate, gate }));
  const coordinator = new PriorityRowSummaryCoordinator({
    read: async (_request, _generation, group) => rows.filter((v) => v.priorityId === group),
    readCurrent: async (_request, group) => ({ generation: 'gen', rows: rows.filter((v) => v.priorityId === group) }),
    route,
  });
  return {
    coordinator,
    generate,
    gate,
    route,
    replace: (next: typeof rows) => {
      rows = next;
    },
  };
}

it('batches per priority, coalesces overlapping work, and reuses current summaries', async () => {
  const { coordinator, generate } = setup();
  const call = (group: string) => coordinator.summarize(request, 'gen', group);
  const initial = call('a');
  const duplicate = call('a');
  expect(duplicate).toBe(initial);
  const [first, repeated, always] = await Promise.all([initial, duplicate, call('always')]);
  expect(first.map((v) => v.summary)).toEqual(['x', 'y']);
  expect(first.map((row) => row.compact)).toEqual(['x', 'y']);
  expect(repeated).toEqual(first);
  expect(always.map((v) => v.id)).toEqual(['z']);
  expect(await call('missing')).toEqual([]);
  await call('a');
  expect(generate.mock.calls.map(([bodies]) => bodies.length)).toEqual([2, 1]);
});

it('a second coordinator reads saved wording before requesting a model slot and only sends changed inputs', async () => {
  let version = 'v1';
  let model = 'one';
  const inputs = () => [{ ...item('x'), version }, item('y')];
  const generate = vi.fn<SummaryRoute['generate']>(
    async (bodies) => new Map(bodies.map((body, index) => [index, { summary: body[0]!, compact: body[0]! }])),
  );
  const gate = { tryStartMatch: vi.fn(() => ({ ok: true as const })), providerWait: vi.fn() };
  const saved = new Map<string, import('../../shared/web/types/priorities').PriorityRowSummary>();
  const open = () =>
    new PriorityRowSummaryCoordinator({
      route: () => ({ fingerprint: model, generate, gate }),
      read: async () => inputs(),
      readCurrent: async () => ({ generation: 'gen', rows: inputs() }),
      readSaved: async (items, key) => items.flatMap((r) => saved.get(JSON.stringify([r.id, r.version, key])) ?? []),
      save: async (items, key) => {
        for (const r of items) saved.set(JSON.stringify([r.id, r.version, key]), r);
      },
    });
  const pull = (coordinator: PriorityRowSummaryCoordinator, exclude: string[] = []) =>
    coordinator.summarize(request, 'gen', 'a', exclude);
  const first = await pull(open());
  expect(first).toHaveLength(2);
  expect(await pull(open())).toEqual(first);
  expect(gate.tryStartMatch).toHaveBeenCalledTimes(1);
  version = 'v2';
  const changed = open();
  expect((await pull(changed)).map((r) => r.id)).toEqual(['y']);
  expect((await pull(changed, ['y'])).map((r) => r.version)).toEqual(['v2']);
  model = 'two';
  expect(await pull(open())).toHaveLength(2);
  expect(generate.mock.calls.map(([bodies]) => bodies.length)).toEqual([2, 1, 2]);
});

it('retains a completed batch when only the database generation changes', async () => {
  let generation = 'first';
  const rows = [item('x'), item('y')];
  let finish!: () => void;
  let started!: () => void;
  const sending = new Promise<void>((done) => {
    started = done;
  });
  const generate = vi.fn<SummaryRoute['generate']>(async () => {
    started();
    await new Promise<void>((done) => {
      finish = done;
    });
    return new Map([
      [0, { summary: 'x', compact: 'x' }],
      [1, { summary: 'y', compact: 'y' }],
    ]);
  });
  const coordinator = new PriorityRowSummaryCoordinator({
    read: async (_request, expected) => (expected === generation ? rows : []),
    readCurrent: async () => ({ generation, rows }),
    route: () => ({
      fingerprint: 'model',
      generate,
      gate: { tryStartMatch: () => ({ ok: true }), providerWait: () => {} },
    }),
  });
  const pending = coordinator.summarize(request, 'first', 'a', []);
  await sending;
  generation = 'second';
  finish();
  expect((await pending).map((row) => row.id)).toEqual(['x', 'y']);
  expect((await coordinator.summarize(request, 'second', 'a', [])).map((row) => row.id)).toEqual(['x', 'y']);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('drops a result if the source version changes while the model is pending', async () => {
  const harness = setup();
  harness.generate.mockImplementationOnce(async () => {
    harness.replace([{ ...item('x'), version: 'v2' }]);
    return new Map([[0, { summary: 'old' }]]);
  });
  expect(await harness.coordinator.summarize(request, 'gen', 'a')).toEqual([]);
});

it('keeps failed work quiet across repeated page reads', async () => {
  const { coordinator, generate } = setup();
  generate.mockRejectedValueOnce(new Error('unavailable'));
  expect(await coordinator.summarize(request, 'gen', 'a')).toEqual([]);
  expect(await coordinator.summarize(request, 'gen', 'a')).toEqual([]);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('splits a large group without repeating a message', async () => {
  const h = setup();
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...item(String(i)), body: String(i).repeat(2400) }));
  h.replace(rows);
  const result = await h.coordinator.summarize(request, 'gen', 'a');
  expect(result.map((row) => row.id)).toEqual(rows.map((row) => row.id));
  expect(h.generate.mock.calls.map(([bodies]) => bodies.length)).toEqual([6, 4]);
});

it('returns one paid batch per pull and then cached rows for the same page', async () => {
  const h = setup();
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...item(String(i)), body: String(i).repeat(2400) }));
  h.replace(rows);
  const first = await h.coordinator.summarize(request, 'gen', 'a', []);
  expect(first.map((row) => row.id)).toEqual(rows.slice(0, 6).map((row) => row.id));
  expect(h.generate).toHaveBeenCalledTimes(1);
  expect(await h.coordinator.summarize(request, 'gen', 'a', [])).toEqual(first);
  const second = await h.coordinator.summarize(
    request,
    'gen',
    'a',
    first.map((row) => row.id),
  );
  expect(second.map((row) => row.id)).toEqual(rows.slice(6).map((row) => row.id));
  expect(h.generate).toHaveBeenCalledTimes(2);
  expect(
    await h.coordinator.summarize(
      request,
      'gen',
      'a',
      rows.map((row) => row.id),
    ),
  ).toEqual([]);
});

it('revalidates an in-flight batch against a new generation and reuses valid paid results', async () => {
  const h = setup();
  let resolve!: (value: Map<number, { summary: string; compact: string }>) => void;
  let started!: () => void;
  const sending = new Promise<void>((done) => {
    started = done;
  });
  h.generate.mockImplementationOnce(() => {
    started();
    return new Promise((done) => {
      resolve = done;
    });
  });
  const old = h.coordinator.summarize(request, 'old', 'a', []);
  await sending;
  const fresh = h.coordinator.summarize(request, 'new', 'a', []);
  resolve(
    new Map([
      [0, { summary: 'paid', compact: 'paid' }],
      [1, { summary: 'paid', compact: 'paid' }],
    ]),
  );
  expect(await old).toEqual([]);
  expect((await fresh).map((row) => row.summary)).toEqual(['paid', 'paid']);
  expect(h.generate).toHaveBeenCalledTimes(1);
});

it('does not let a queued stale generation generate replacement rows', async () => {
  const h = setup();
  let finish!: () => void;
  let started!: () => void;
  const sending = new Promise<void>((done) => {
    started = done;
  });
  h.generate.mockImplementationOnce(async () => {
    started();
    await new Promise<void>((done) => {
      finish = done;
    });
    return new Map([
      [0, { summary: 'x', compact: 'x' }],
      [1, { summary: 'y', compact: 'y' }],
    ]);
  });
  const inFlight = h.coordinator.summarize(request, 'first', 'a', []);
  await sending;
  const stale = h.coordinator.summarize(request, 'second', 'a', []);
  h.replace([item('replacement')]);
  const fresh = h.coordinator.summarize(request, 'third', 'a', []);
  finish();
  expect(await inFlight).toEqual([]);
  expect(await stale).toEqual([]);
  expect((await fresh).map((row) => row.id)).toEqual(['replacement']);
  expect(h.generate).toHaveBeenCalledTimes(2);
});

it('continues past a failed batch before reporting that a page is finished', async () => {
  const h = setup();
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...item(String(i)), body: String(i).repeat(2400) }));
  h.replace(rows);
  h.generate.mockRejectedValueOnce(new Error('unavailable'));
  const result = await h.coordinator.summarize(request, 'gen', 'a', []);
  expect(result.map((row) => row.id)).toEqual(rows.slice(6).map((row) => row.id));
  expect(h.generate).toHaveBeenCalledTimes(2);
});

it('serves cached rows while another group waits for the model', async () => {
  const h = setup();
  expect(await h.coordinator.summarize(request, 'gen', 'a', [])).toHaveLength(2);
  let finish!: () => void;
  let started!: () => void;
  const sending = new Promise<void>((done) => {
    started = done;
  });
  h.generate.mockImplementationOnce(async () => {
    started();
    await new Promise<void>((done) => {
      finish = done;
    });
    return new Map([[0, { summary: 'z', compact: 'z' }]]);
  });
  const slow = h.coordinator.summarize(request, 'gen', 'always', []);
  await sending;
  const cached = h.coordinator.summarize(request, 'gen', 'a', []);
  expect(
    await Promise.race([cached.then(() => true), new Promise<boolean>((done) => setTimeout(() => done(false), 100))]),
  ).toBe(true);
  finish();
  expect(await slow).toHaveLength(1);
});

it('does not use cached content when a route becomes unavailable or a record leaves the page', async () => {
  const h = setup();
  const call = () => h.coordinator.summarize(request, 'gen', 'a');
  expect(await call()).toHaveLength(2);
  h.replace([]);
  expect(await call()).toEqual([]);
  h.coordinator.clear();
  h.replace([item('x')]);
  expect(await call()).toHaveLength(1);
  const disabled = new PriorityRowSummaryCoordinator({ read: vi.fn(), readCurrent: vi.fn(), route: () => null });
  expect(await disabled.summarize(request, 'gen', 'a')).toEqual([]);
  expect(h.generate).toHaveBeenCalledTimes(2);
});

it('evicts the oldest summary when later pages fill the session cache', async () => {
  const h = setup();
  const call = () => h.coordinator.summarize(request, 'gen', 'a');
  const records = Array.from({ length: 513 }, (_, i) => ({ ...item('x'), id: String(i) }));
  for (let offset = 0; offset < records.length; offset += 25) {
    h.replace(records.slice(offset, offset + 25));
    await call();
  }
  h.generate.mockClear();
  h.replace([records[512]!]);
  await call();
  expect(h.generate).not.toHaveBeenCalled();
  h.replace([records[0]!]);
  await call();
  expect(h.generate).toHaveBeenCalledOnce();
});

it('honors the provider wait and rechecks the route before sending', async () => {
  const { coordinator, route, gate, generate } = setup();
  const pending = new Promise<void>((resolve) =>
    gate.tryStartMatch.mockImplementationOnce(() => {
      resolve();
      return { ok: false, waitMs: 10 };
    }),
  );
  const result = coordinator.summarize(request, 'gen', 'a');
  await pending;
  route.mockImplementation(() => ({ fingerprint: 'another model', gate, generate }));
  expect(await result).toEqual([]);
  expect(generate).not.toHaveBeenCalled();
});

it('applies provider Retry-After to the shared gate', async () => {
  const { coordinator, gate, generate } = setup();
  generate.mockRejectedValueOnce(Object.assign(new Error(), { status: 429, retryAfterMs: 4000 }));
  expect(await coordinator.summarize(request, 'gen', 'a')).toEqual([]);
  expect(gate.providerWait).toHaveBeenCalledWith(4000);
});

it('aborts a pending model request on invalidation and allows the next route to run', async () => {
  let notifyStart!: () => void;
  const started = new Promise<void>((resolve) => {
    notifyStart = resolve;
  });
  const h = setup();
  const previous = h.route();
  h.generate.mockImplementationOnce(async (_bodies, signal) => {
    notifyStart();
    await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    return new Map([[0, { summary: 'obsolete' }]]);
  });
  const old = h.coordinator.summarize(request, 'gen', 'a');
  await started;
  h.coordinator.clear();
  h.route.mockReturnValue({ ...previous, fingerprint: 'new' });
  expect(await old).toEqual([]);
  expect((await h.coordinator.summarize(request, 'gen', 'a')).map((row) => row.summary)).toEqual(['x', 'y']);
});
