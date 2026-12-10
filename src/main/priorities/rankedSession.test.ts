import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_LLM_SETTINGS } from '../../shared/web/types/settings';
import { RankedSession, type RankedSessionDeps } from './rankedSession';

function setup(count = 82) {
  const targets = Array.from({ length: count }, (_, i) => ({
    id: 'local-' + i,
    conversation: 'same thread',
    unread: 1,
    at: count - i,
  }));
  const corpus = {
    fence: 'original',
    targets,
    priorities: [
      {
        id: 'priority',
        quadrant: 1 as const,
        rank: 0,
        text: 'Ship Brief',
        textUpdatedAt: 1,
        todayMarkedAt: null,
        groupPosition: 0,
      },
    ],
  };
  const write = vi.fn<RankedSessionDeps['write']>(async () => true);
  const decide = vi.fn<NonNullable<RankedSessionDeps['fixture']>['decide']>(async () => ({
    ok: true,
    answers: { '1': 0.9 },
    inputTokens: 2,
  }));
  const deps: RankedSessionDeps = {
    corpus: async () => corpus,
    inputs: async (ids) => ids.map((id) => ({ kind: 'text', text: id })),
    fence: async () => corpus.fence,
    classifierAvailable: async () => true,
    routes: () => ({
      reranker: DEFAULT_LLM_SETTINGS.priorityReranker,
      classifier: DEFAULT_LLM_SETTINGS.priorityClassifier,
    }),
    gate: () => ({ tryStartMatch: () => ({ ok: true }), providerWait: () => {} }),
    options: () => {
      throw new Error('unexpected-network');
    },
    write,
    capacity: () => 4,
    wait: async () => {},
    fixture: { decide },
  };
  const run = (session: RankedSession, controller = new AbortController()) =>
    session.run(controller.signal, vi.fn(), vi.fn());
  return { deps, decide, write, run };
}

describe('ranked matching generation', () => {
  it('dispatches the first forty before the background forty, and rechecks stored answers after restart', async () => {
    const { deps, decide, write, run } = setup();
    const session = new RankedSession(deps);
    await run(session);
    const ids = decide.mock.calls.map(([request]) => Number(request.state.replace('local-', '')));
    expect(ids.slice(0, 40).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect(ids.slice(40).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => 40 + i));
    expect(write).toHaveBeenCalledTimes(80);
    await run(session);
    expect(write).toHaveBeenCalledTimes(80);
    await run(new RankedSession(deps));
    expect(write).toHaveBeenCalledTimes(160);
  });
  it('reuses identical inputs on a source notification and rebuilds when the message content changes', async () => {
    const { deps, run, write } = setup(2);
    const first = new RankedSession(deps);
    await run(first);
    const unchanged = new RankedSession(deps);
    unchanged.reuseIfUnchanged(first);
    await run(unchanged);
    expect(write).toHaveBeenCalledTimes(2);
    const changed = new RankedSession(deps);
    changed.reuseIfUnchanged(unchanged);
    deps.inputs = async (ids) => ids.map((id) => ({ kind: 'text', text: id + ' edited' }));
    await run(changed);
    expect(write).toHaveBeenCalledTimes(4);
  });
  it('reuses complete decisions and rankings after a restart, then rechecks changed conversation inputs', async () => {
    const { deps, run } = setup(2);
    const groundedInputs =
      (budget: number): RankedSessionDeps['inputs'] =>
      async (ids) =>
        ids.map((id) => ({
          kind: 'text' as const,
          text: id,
          evidence: { recordId: id, modeRevision: 2, signature: `state-${id}`, budget, turns: [] },
        }));
    deps.inputs = groundedInputs(7000);
    const requests = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/rerank'))
        return Response.json({
          results: [0, 1].map((index) => ({ index, relevance_score: 0.9 - index * 0.1 })),
        });
      const envelope = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const body = JSON.parse(envelope.messages[1]!.content) as { targets: { id: string }[] };
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                coveredTargetIds: body.targets.map((target) => target.id),
                pairs: body.targets.map((target) => ({ targetId: target.id, priorityId: '1', score: 0.8 })),
              }),
            },
          },
        ],
        usage: { prompt_tokens: 12 },
      });
    });
    deps.fixture = null;
    deps.routes = () => ({
      reranker: DEFAULT_LLM_SETTINGS.priorityReranker,
      classifier: { provider: 'openrouter', kind: 'chat', model: 'test-chat' },
    });
    deps.options = (route) => ({
      provider: route.provider,
      model: route.model,
      apiKey: 'test-key',
      fetchImpl: requests as unknown as typeof fetch,
    });
    const rankings = new Map<string, { key: string; scores: { id: string; score: number }[] }>();
    const decisions = new Map<
      string,
      { key: string; scores: Record<string, number>; stored: Record<string, number> }
    >();
    deps.readRanking = async (priorityId, key) => {
      const row = rankings.get(priorityId);
      return row?.key === key ? row.scores : undefined;
    };
    const rankWrites = vi.fn(async (priorityId: string, key: string, scores: { id: string; score: number }[]) => {
      rankings.set(priorityId, { key, scores });
    });
    deps.writeRanking = rankWrites;
    deps.readDecisions = async (items) =>
      Object.fromEntries(
        items.flatMap(({ recordId, key, fallbackKeys }) => {
          const row = decisions.get(recordId);
          return row && (row.key === key || fallbackKeys?.includes(row.key))
            ? [[recordId, { scores: row.scores, stored: row.stored }]]
            : [];
        }),
      );
    deps.write = vi.fn(async (answers, _input, _signal, cache) => {
      if (cache)
        decisions.set(answers[0]!.recordId, {
          ...cache,
          stored: Object.fromEntries(
            answers.map((answer: { priorityId: string; probability: number }) => [
              answer.priorityId,
              answer.probability,
            ]),
          ),
        });
      return true;
    });
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(2);
    const firstWrites = vi.mocked(deps.write).mock.calls.length;
    const statuses = vi.fn();
    await new RankedSession(deps).run(new AbortController().signal, statuses, vi.fn());
    expect(requests).toHaveBeenCalledTimes(2);
    expect(deps.write).toHaveBeenCalledTimes(firstWrites);
    expect(statuses).not.toHaveBeenCalled();
    deps.inputs = groundedInputs(8000);
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(deps.write).toHaveBeenCalledTimes(firstWrites);
    const legacyCorpus = await deps.corpus();
    const legacyInputs = await deps.inputs(legacyCorpus.targets.map((target) => target.id));
    const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    for (const [index, target] of legacyCorpus.targets.entries()) {
      const legacyBatch = digest([
        1,
        deps.routes().classifier,
        legacyCorpus.priorities.map((priority) => [priority.id, priority.text, priority.textUpdatedAt]),
        index as 0 | 1,
        target.conversation,
        legacyCorpus.targets.map((member, i) => [member.id, legacyInputs[i]]),
      ]);
      decisions.get(target.id)!.key = digest([legacyBatch, target.id]);
    }
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(deps.write).toHaveBeenCalledTimes(firstWrites);
    decisions.get('local-0')!.stored = {};
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(2);
    expect(deps.write).toHaveBeenCalledTimes(firstWrites + 1);
    deps.inputs = async (ids) => ids.map((id) => ({ kind: 'text', text: id === 'local-0' ? id + ' edited' : id }));
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(4);
    expect(deps.write).toHaveBeenCalledTimes(firstWrites + 3);
    const oldCorpus = await deps.corpus();
    deps.corpus = async () => ({
      ...oldCorpus,
      targets: oldCorpus.targets.map((target, index) => ({ ...target, id: `replacement-${index}` })),
    });
    deps.inputs = async (ids) =>
      ids.map((_, index) => ({ kind: 'text', text: `local-${index}${index === 0 ? ' edited' : ''}` }));
    await run(new RankedSession(deps));
    expect(requests).toHaveBeenCalledTimes(6);
    expect(rankWrites).toHaveBeenCalledTimes(3);
  });
  it('does not persist or reuse scripted fixture decisions', async () => {
    const { deps, run, decide } = setup(2);
    deps.readRanking = vi.fn(async () => undefined);
    deps.writeRanking = vi.fn(async () => {});
    deps.readDecisions = vi.fn(async () => ({}));
    await run(new RankedSession(deps));
    await run(new RankedSession(deps));
    expect(decide).toHaveBeenCalledTimes(4);
    expect(deps.readRanking).not.toHaveBeenCalled();
    expect(deps.writeRanking).not.toHaveBeenCalled();
    expect(deps.readDecisions).not.toHaveBeenCalled();
  });
  it('keeps the original conversation batch after a partial generation resumes', async () => {
    const { deps, run, decide } = setup(2);
    deps.capacity = () => 1;
    decide.mockImplementationOnce(async () => ({ ok: true, answers: { '1': 0.8 }, inputTokens: 1 }));
    decide.mockImplementationOnce(async () => ({ ok: false, reason: 'unreadable' }));
    const first = new RankedSession(deps);
    await expect(run(first)).rejects.toMatchObject({ reason: 'unreadable' });
    const originalInputs = deps.inputs;
    const reads: string[][] = [];
    deps.inputs = async (ids, budget) => {
      reads.push(ids);
      return originalInputs(ids, budget);
    };
    const resumed = new RankedSession(deps);
    resumed.reuseIfUnchanged(first);
    await run(resumed);
    expect(reads.filter((ids) => ids.length === 2).length).toBeGreaterThan(1);
  });
  it('boosts four pending requests to sixteen on navigation and streams results while a first-wave request remains open', async () => {
    const { deps, decide, write, run } = setup(81);
    let capacity = 4,
      peak = 0;
    deps.capacity = () => capacity;
    const held = new Map<string, () => void>();
    const admitted: string[] = [];
    decide.mockImplementation(async (request) => {
      admitted.push(request.state);
      await new Promise<void>((resolve) => {
        held.set(request.state, resolve);
        peak = Math.max(peak, held.size);
      });
      held.delete(request.state);
      return { ok: true, answers: { '1': 0.8 }, inputTokens: 1 };
    });
    const work = run(new RankedSession(deps));
    await vi.waitFor(() => expect(held.size).toBe(4));
    capacity = 16;
    await vi.waitFor(() => expect(held.size).toBe(16));
    const release = () => {
      for (const [id, finish] of held) if (id !== 'local-0') finish();
    };
    await vi.waitFor(() => {
      release();
      expect(admitted).toContain('local-40');
    });
    expect(held.has('local-0')).toBe(true);
    expect(write).toHaveBeenCalled();
    expect(admitted.slice(0, 40)).toHaveLength(40);
    await vi.waitFor(() => {
      release();
      expect(admitted).toHaveLength(80);
    });
    for (const finish of held.values()) finish();
    await work;
    expect(peak).toBe(16);
  });
  it('does not publish a decision that returns after the settings generation was cancelled', async () => {
    const { deps, decide, write, run } = setup(1);
    const controller = new AbortController();
    decide.mockImplementationOnce(async () => {
      controller.abort();
      return { ok: true, answers: { '1': 1 }, inputTokens: 1 };
    });
    await expect(run(new RankedSession(deps), controller)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });
  it('preserves an existing match when the eligible corpus changes during a classifier request', async () => {
    const { deps, decide, write, run } = setup(1);
    decide.mockImplementationOnce(async () => {
      deps.fence = async () => 'an acquisition changed rank 80';
      return { ok: true, answers: { '1': 0 }, inputTokens: 1 };
    });
    await expect(run(new RankedSession(deps))).rejects.toMatchObject({ reason: 'stale-corpus' });
    expect(write).not.toHaveBeenCalled();
  });
  it('blocks a stale outbound corpus or an unavailable decision model before any classification', async () => {
    const { deps, decide, write, run } = setup(1);
    deps.fence = async () => 'changed';
    await expect(run(new RankedSession(deps))).rejects.toMatchObject({ reason: 'stale-corpus' });
    deps.classifierAvailable = async () => false;
    await expect(run(new RankedSession(deps))).rejects.toMatchObject({ reason: 'unavailable' });
    expect(decide).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});
