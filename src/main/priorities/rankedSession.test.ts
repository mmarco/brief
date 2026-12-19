import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_MATCHING_MODELS, DEFAULT_SHORTLIST_MODEL } from '../../shared/web/types/settings';
import { RankedSession, type RankedSessionDeps } from './rankedSession';

/** OpenRouter's two stages with their defaults (simplify-ai-provider-settings D1). */
const SHORTLIST = { provider: 'openrouter' as const, model: DEFAULT_SHORTLIST_MODEL };
const OPENROUTER_DECISION = {
  provider: 'openrouter' as const,
  kind: 'decision' as const,
  model: DEFAULT_MATCHING_MODELS.openrouter.id,
};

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
    routes: () => ({ shortlist: SHORTLIST, classifier: OPENROUTER_DECISION }),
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
      shortlist: SHORTLIST,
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

// simplify-ai-provider-settings D2 (task 2.2): a vendor without a Shortlist model matches in one stage, in the reader's
// corpus order (unread first, then newest first), with the same 80-target cap in waves of 40 and 40.
describe('one-stage matching without a shortlist', () => {
  /** 120 eligible targets in the reader's order: 30 unread, then 90 read, newest first; one conversation each. */
  function oneStage(answer: number) {
    const { deps } = setup(120);
    const corpus = {
      fence: 'original',
      targets: Array.from({ length: 120 }, (_, i) => ({
        id: `t${String(i).padStart(3, '0')}`,
        conversation: `conversation ${i}`,
        unread: i < 30 ? 1 : 0,
        at: 1000 - i,
      })),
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
    const urls: string[] = [];
    const inputs: string[] = [];
    const requests = vi.fn(async (url: string, init?: RequestInit) => {
      urls.push(url);
      const body = JSON.parse(String(init?.body)) as { input: string; questions: { name: string }[] };
      inputs.push(body.input);
      return Response.json({
        answers: body.questions.map((q) => ({ type: 'predicate', name: q.name, probability: answer })),
        usage: { input_tokens: 3 },
      });
    });
    const written: { recordId: string; probability: number }[] = [];
    Object.assign(deps, {
      corpus: async () => corpus,
      fixture: null,
      capacity: () => 1,
      routes: () => ({ shortlist: null, classifier: { provider: 'openai', kind: 'decision', model: 'gpt-6-luna' } }),
      options: ((route) => ({
        provider: route.provider,
        model: route.model,
        apiKey: 'test-key',
        fetchImpl: requests as unknown as typeof fetch,
      })) satisfies RankedSessionDeps['options'],
      readRanking: vi.fn(async () => undefined),
      writeRanking: vi.fn(async () => {}),
      write: vi.fn<RankedSessionDeps['write']>(async (answers) => {
        for (const a of answers) written.push({ recordId: a.recordId, probability: a.probability });
        return true;
      }),
    } satisfies Partial<RankedSessionDeps>);
    return { deps, corpus, urls, inputs, written };
  }

  it('one stage without a shortlist', async () => {
    const { deps, urls, inputs, written } = oneStage(0.9);
    await new RankedSession(deps).run(new AbortController().signal, vi.fn(), vi.fn());
    expect(urls.some((url) => url.endsWith('/rerank'))).toBe(false);
    expect(deps.readRanking).not.toHaveBeenCalled();
    expect(deps.writeRanking).not.toHaveBeenCalled();
    const order = written.map((w) => Number(w.recordId.slice(1)));
    // Wave 1: the 30 unread and the 10 newest read messages. Wave 2: the next 40 newest read messages.
    expect([...order.slice(0, 40)].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i));
    expect([...order.slice(40)].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => 40 + i));
    // The 40 oldest are not dispatched.
    expect(inputs.some((input) => input.includes('t079'))).toBe(true);
    for (let i = 80; i < 120; i++)
      expect(inputs.some((input) => input.includes(`t${String(i).padStart(3, '0')}`))).toBe(false);
  });

  it('negative replaces positive inside the 80', async () => {
    const { deps, written } = oneStage(0.1);
    await new RankedSession(deps).run(new AbortController().signal, vi.fn(), vi.fn());
    // A stored positive on the target at position 50 gets the complete negative.
    expect(written).toContainEqual({ recordId: 't049', probability: 0.1 });
    expect(written).toHaveLength(80);
  });

  it('leaves textless targets out of the 80 and never sends them (fix round 1)', async () => {
    const { deps, inputs, written } = oneStage(0.9);
    // Ten unread targets have no text: an unreadable source, or an image-only message.
    const empty = new Set(Array.from({ length: 10 }, (_, i) => `t${String(i).padStart(3, '0')}`));
    deps.inputs = async (ids) => ids.map((id) => (empty.has(id) ? { kind: 'empty' } : { kind: 'text', text: id }));
    await new RankedSession(deps).run(new AbortController().signal, vi.fn(), vi.fn());
    expect(inputs.some((input) => input.includes('"target":""'))).toBe(false);
    expect(written.some((w) => empty.has(w.recordId))).toBe(false);
    // 80 text targets still fill both waves: positions 10-49, then 50-89.
    const order = written.map((w) => Number(w.recordId.slice(1)));
    expect([...order.slice(0, 40)].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => 10 + i));
    expect([...order.slice(40)].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => 50 + i));
  });

  it('reuses an unchanged one-stage generation on a source notification', async () => {
    const { deps, urls } = oneStage(0.9);
    const first = new RankedSession(deps);
    await first.run(new AbortController().signal, vi.fn(), vi.fn());
    const sent = urls.length;
    const unchanged = new RankedSession(deps);
    unchanged.reuseIfUnchanged(first);
    await unchanged.run(new AbortController().signal, vi.fn(), vi.fn());
    expect(urls).toHaveLength(sent);
  });
});

// Task 2.3: the ranking status and the rerank document limit belong to the Shortlist model, so OpenRouter only.
describe('ranking status and limit only with a shortlist', () => {
  const CLAUDE = { provider: 'anthropic' as const, kind: 'chat' as const, model: 'claude-sonnet-5' };

  it('no ranking status without a shortlist', async () => {
    const { deps } = setup(82);
    deps.routes = () => ({ shortlist: null, classifier: CLAUDE });
    const statuses = vi.fn();
    await new RankedSession(deps).run(new AbortController().signal, statuses, vi.fn());
    const states = statuses.mock.calls.map(([status]) => (status as { state: string }).state);
    expect(states).toContain('matching');
    expect(states).not.toContain('ranking');
    expect(statuses).toHaveBeenLastCalledWith({ state: 'matching', done: 80, total: 80 });
  });

  it('shows the ranking status with a shortlist', async () => {
    const { deps } = setup(2);
    const statuses = vi.fn();
    await new RankedSession(deps).run(new AbortController().signal, statuses, vi.fn());
    expect(statuses).toHaveBeenCalledWith({ state: 'ranking', done: 0, total: 1 });
  });

  it('rerank limit applies only to openrouter', async () => {
    const { deps, decide, run } = setup(1001);
    deps.routes = () => ({ shortlist: null, classifier: CLAUDE });
    await expect(run(new RankedSession(deps))).resolves.toBeUndefined();
    expect(decide).toHaveBeenCalledTimes(80);
    deps.routes = () => ({ shortlist: SHORTLIST, classifier: OPENROUTER_DECISION });
    await expect(run(new RankedSession(deps))).rejects.toMatchObject({
      reason: 'unsupported-corpus',
      provider: 'openrouter',
    });
  });
});
