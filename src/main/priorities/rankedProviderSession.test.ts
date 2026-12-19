import { describe, expect, it } from 'vitest';
import type { PriorityAnswer, PriorityMatchText } from '../../db/inbox/priorityAnswers';
import {
  DEFAULT_MATCHING_MODELS,
  DEFAULT_SHORTLIST_MODEL,
  type PriorityClassifierRoute,
} from '../../shared/web/types/settings';
import { RankedSession, type RankedSessionDeps } from './rankedSession';

/** OpenRouter's default stages (simplify-ai-provider-settings D1). */
const SHORTLIST = { provider: 'openrouter' as const, model: DEFAULT_SHORTLIST_MODEL };
const OPENROUTER_DECISION: PriorityClassifierRoute = {
  provider: 'openrouter',
  kind: 'decision',
  model: DEFAULT_MATCHING_MODELS.openrouter.id,
};

type Sent = { url: string; body: Record<string, unknown>; headers: Headers; redirect: RequestInit['redirect'] };
type Target = { id: string; text: string; conversation: string };

function harness(input: {
  priorities: string[];
  targets: Target[];
  classifier: PriorityClassifierRoute;
  respond: (sent: Sent) => Response;
  readInput?: (target: Target) => PriorityMatchText;
}) {
  const sent: Sent[] = [];
  const writes: PriorityAnswer[][] = [];
  const fetchImpl = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const request = {
      url: String(url),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
    };
    sent.push(request);
    return input.respond(request);
  }) as typeof fetch;
  const corpus = {
    fence: 'same-fence',
    priorities: input.priorities.map((text, i) => ({
      id: `local-priority-${i}`,
      quadrant: 1 as const,
      rank: i,
      text,
      textUpdatedAt: 1,
      todayMarkedAt: null,
      groupPosition: i,
    })),
    targets: input.targets.map((target, i) => ({
      id: target.id,
      conversation: target.conversation,
      unread: 1,
      at: 100 - i,
    })),
  };
  const byId = new Map(input.targets.map((target) => [target.id, target]));
  const deps: RankedSessionDeps = {
    corpus: async () => corpus,
    fence: async () => corpus.fence,
    classifierAvailable: async () => true,
    inputs: async (ids) =>
      ids.map((id) => {
        const target = byId.get(id)!;
        return input.readInput?.(target) ?? { kind: 'text', text: target.text };
      }),
    routes: () => ({ shortlist: SHORTLIST, classifier: input.classifier }),
    gate: () => ({ tryStartMatch: () => ({ ok: true }), providerWait: () => {} }),
    options: (route) => ({ provider: route.provider, model: route.model, apiKey: 'synthetic-key', fetchImpl }),
    write: async (answers) => {
      writes.push(answers);
      return true;
    },
    capacity: () => 1,
    wait: async () => {
      throw new Error('unexpected gate wait');
    },
    fixture: null,
  };
  const run = () =>
    new RankedSession(deps).run(
      new AbortController().signal,
      () => {},
      () => {},
    );
  return { sent, writes, run, deps };
}

const rerank = (sent: Sent, scores: number[]): Response => {
  expect(sent.url).toBe('https://openrouter.ai/api/v1/rerank');
  expect(sent.body.top_n).toBe(scores.length);
  return Response.json({ results: scores.map((score, index) => ({ index, relevance_score: score })) });
};

describe('ranked provider session', () => {
  it('reuses completed siblings in a restarted decision batch while gating the missing sibling', async () => {
    const flow = harness({
      priorities: ['Plan launch'],
      targets: [
        { id: 'local-a', text: 'Plan the launch', conversation: 'same-thread' },
        { id: 'local-b', text: 'Set the date', conversation: 'same-thread' },
      ],
      classifier: OPENROUTER_DECISION,
      respond: (request) => {
        if (request.url.endsWith('/rerank')) return rerank(request, [0.9, 0.8]);
        return Response.json({ answers: { '1': { noul: 0.8 } } });
      },
    });
    const ranks = new Map<string, { key: string; scores: { id: string; score: number }[] }>();
    const decisions = new Map<
      string,
      { key: string; scores: Record<string, number>; stored: Record<string, number> }
    >();
    flow.deps.readRanking = async (priorityId, key) => {
      const row = ranks.get(priorityId);
      return row?.key === key ? row.scores : undefined;
    };
    flow.deps.writeRanking = async (priorityId, key, scores) => {
      ranks.set(priorityId, { key, scores });
    };
    flow.deps.readDecisions = async (items) =>
      Object.fromEntries(
        items.flatMap(({ recordId, key }) => {
          const row = decisions.get(recordId);
          return row?.key === key ? [[recordId, { scores: row.scores, stored: row.stored }]] : [];
        }),
      );
    flow.deps.write = async (answers, _input, _signal, cache) => {
      flow.writes.push(answers);
      if (cache)
        decisions.set(answers[0]!.recordId, {
          ...cache,
          stored: Object.fromEntries(answers.map((answer) => [answer.priorityId, answer.probability])),
        });
      return true;
    };
    await flow.run();
    expect(flow.sent).toHaveLength(4);
    decisions.delete('local-b');
    await flow.run();
    expect(flow.sent).toHaveLength(6);
    expect(flow.sent.slice(4).every((request) => request.url.endsWith('/decisions'))).toBe(true);
    expect(flow.writes).toHaveLength(3);
    expect(flow.writes[2]![0]!.recordId).toBe('local-b');
  });
  it('ranks full documents, gates a conversation, and sends only gate-positive predicates to each target', async () => {
    const flow = harness({
      priorities: ['Plan launch', 'Hire designer'],
      targets: [
        { id: 'local-a', text: 'Which date launches?', conversation: 'same-thread' },
        { id: 'local-b', text: 'Confirm the launch invite', conversation: 'same-thread' },
      ],
      classifier: OPENROUTER_DECISION,
      respond: (request) => {
        if (request.url.endsWith('/rerank')) return rerank(request, [0.9, 0.6]);
        const state = request.body.state;
        if (typeof state === 'string' && state.startsWith('['))
          return Response.json({ answers: { '1': { noul: 0.8 }, '2': { noul: 0.2 } } });
        return Response.json({ answers: { '1': { noul: state === 'Which date launches?' ? 0.9 : 0.1 } } });
      },
    });
    await flow.run();
    expect(flow.sent.map((request) => request.url)).toEqual([
      'https://openrouter.ai/api/v1/rerank',
      'https://openrouter.ai/api/v1/rerank',
      'https://openrouter.ai/api/alpha/decisions',
      'https://openrouter.ai/api/alpha/decisions',
      'https://openrouter.ai/api/alpha/decisions',
    ]);
    expect(flow.sent[0]!.body).toMatchObject({
      query: 'Plan launch',
      documents: ['Which date launches?', 'Confirm the launch invite'],
      top_n: 2,
    });
    const gate = flow.sent[2]!.body.questions as Record<string, { instructions: string }>;
    expect(Object.keys(gate)).toEqual(['1', '2']);
    expect(gate['1']!.instructions).toContain('any eligible incoming target in this conversation');
    for (const request of flow.sent.slice(3)) {
      expect(Object.keys(request.body.questions as object)).toEqual(['1']);
      expect(JSON.stringify(request.body)).not.toContain('local-a');
      expect(JSON.stringify(request.body)).not.toContain('local-priority');
    }
    expect(flow.writes.flat()).toEqual([
      { recordId: 'local-a', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0.9 },
      { recordId: 'local-a', priorityId: 'local-priority-1', textUpdatedAt: 1, probability: 0.2 },
      { recordId: 'local-b', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0.1 },
      { recordId: 'local-b', priorityId: 'local-priority-1', textUpdatedAt: 1, probability: 0.2 },
    ]);
  });

  it('uses one structured chat request for a conversation and writes absent pairs as negatives', async () => {
    const flow = harness({
      priorities: ['Plan launch'],
      targets: [
        { id: 'local-a', text: 'Schedule launch', conversation: 'same-thread' },
        { id: 'local-b', text: 'Unrelated note', conversation: 'same-thread' },
      ],
      classifier: { provider: 'openrouter', kind: 'chat', model: 'z-ai/glm-5.3' },
      respond: (request) =>
        request.url.endsWith('/rerank')
          ? rerank(request, [0.9, 0.8])
          : Response.json({
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      coveredTargetIds: ['1', '2'],
                      pairs: [{ targetId: '1', priorityId: '1', score: 0.8 }],
                    }),
                  },
                },
              ],
              usage: { prompt_tokens: 12 },
            }),
    });
    await flow.run();
    expect(flow.sent).toHaveLength(2);
    expect(flow.sent[1]!.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(flow.sent[1]!.body).toMatchObject({
      provider: { require_parameters: true },
      response_format: { type: 'json_schema' },
    });
    expect(flow.writes.flat()).toEqual([
      { recordId: 'local-a', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0.8 },
      { recordId: 'local-b', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0 },
    ]);
  });

  it('preserves a prior pair when the conversation gate refuses that priority', async () => {
    const flow = harness({
      priorities: ['Plan launch', 'Hire designer'],
      targets: [{ id: 'local-a', text: 'Schedule launch', conversation: 'thread' }],
      classifier: OPENROUTER_DECISION,
      respond: (request) => {
        if (request.url.endsWith('/rerank')) return rerank(request, [0.8]);
        if (String(request.body.state).startsWith('['))
          return Response.json({ answers: { '1': { noul: 0.8 }, '2': { type: 'refusal' } } });
        return Response.json({ answers: { '1': { noul: 0.9 } } });
      },
    });
    await expect(flow.run()).rejects.toMatchObject({ reason: 'unreadable' });
    expect(flow.writes.flat()).toEqual([
      { recordId: 'local-a', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0.9 },
    ]);
  });

  it('accepts a cross-priority positive but protects a negative outside that priority top eighty', async () => {
    const many = Array.from({ length: 81 }, (_, i) => ({
      id: `local-${i}`,
      text: `Message ${i}`,
      conversation: `thread-${i}`,
    }));
    let ranks = 0;
    const flow = harness({
      priorities: ['Plan launch', 'Hire designer'],
      targets: many,
      classifier: OPENROUTER_DECISION,
      readInput: (target) =>
        ranks === 2 || target.id === 'local-0'
          ? target.id === 'local-0'
            ? { kind: 'text', text: target.text }
            : { kind: 'ineligible' }
          : { kind: 'text', text: target.text },
      respond: (request) => {
        if (request.url.endsWith('/rerank')) {
          ranks++;
          const scores = many.map((_, i) => (ranks === 1 ? 1 - i / 100 : i / 100));
          return rerank(request, scores);
        }
        if (String(request.body.state).startsWith('['))
          return Response.json({ answers: { '1': { noul: 0.8 }, '2': { noul: 0.2 } } });
        return Response.json({ answers: { '1': { noul: 0.9 } } });
      },
    });
    await flow.run();
    expect(flow.sent.filter((request) => request.url.endsWith('/decisions'))).toHaveLength(2);
    expect(flow.writes.flat()).toEqual([
      { recordId: 'local-0', priorityId: 'local-priority-0', textUpdatedAt: 1, probability: 0.9 },
    ]);
  });
});
