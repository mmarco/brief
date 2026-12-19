import { createHash } from 'node:crypto';
import { decisionStateBudget } from '../../llm/decisions/types';
import type { PriorityAnswer, PriorityMatchText, priorityRankingCorpus } from '../../db/inbox/priorityAnswers';
import type { MatchingGate } from '../../llm/matchingGate';
import {
  MAX_CHAT_REQUEST_BYTES,
  MAX_CHAT_TARGETS,
  MAX_RERANK_DOCUMENTS,
  classifyConversation,
  decideTarget,
  gateConversation,
  rankPriority,
  type MatchingModelOptions,
} from '../../llm/matching/rankedMatcher';
import type { PriorityClassifierRoute, PriorityRerankerRoute } from '../../shared/web/types/settings';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { PriorityMatchFixture } from '../devFixturePort';
import { neutralRanking, planWaves, writableScores, type RankedTarget, type RankScore } from './rankedWork';

type Route = PriorityClassifierRoute | PriorityRerankerRoute;
type Corpus = ReturnType<typeof priorityRankingCorpus>;
type Input = Exclude<PriorityMatchText, { kind: 'ineligible' }>;
type Target = { local: RankedTarget; input: Input; text: string; id: string };
const RANK_PROTOCOL = 1;
/** One-stage matching checks at most this many text targets: waves of 40 and 40 (simplify-ai-provider-settings D2). */
const ONE_STAGE_TARGETS = 80;
const DECISION_PROTOCOL = 2;
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const decisionInput = (input: Input) => [
  input.kind,
  input.kind === 'text' ? input.text : '',
  input.evidence?.signature ?? null,
  input.evidence?.modeRevision ?? 0,
  !!input.evidence?.turns.length,
];

export interface RankedSessionDeps {
  /** The saved vendor's stages; `shortlist` is null on every vendor but OpenRouter (simplify-ai-provider-settings D2). */
  routes(): { shortlist: PriorityRerankerRoute | null; classifier: PriorityClassifierRoute };
  options(route: Route): MatchingModelOptions;
  gate(route: Route): MatchingGate;
  capacity(): number;
  corpus(): Promise<Corpus>;
  fence(): Promise<string>;
  classifierAvailable(route: PriorityClassifierRoute): Promise<boolean | { contextTokens: number }>;
  inputs(ids: string[], budget?: number): Promise<PriorityMatchText[]>;
  write(
    answers: PriorityAnswer[],
    input: Input,
    signal: AbortSignal,
    cache?: { key: string; scores: Record<string, number> },
  ): Promise<boolean>;
  readRanking?(priorityId: string, key: string): Promise<RankScore[] | undefined>;
  writeRanking?(priorityId: string, key: string, scores: RankScore[], signal: AbortSignal): Promise<void>;
  readDecisions?(
    items: {
      recordId: string;
      key: string;
      fallbackKeys?: string[];
      modeRevision: number;
      evidenceSignature: string | null;
    }[],
  ): Promise<Record<string, { scores: Record<string, number>; stored: Record<string, number> }>>;
  wait(ms: number, signal: AbortSignal): Promise<void>;
  fixture: PriorityMatchFixture | null;
}

export class MatchingFailure extends Error {
  constructor(
    readonly reason: string,
    readonly provider: Route['provider'],
  ) {
    super('priority-matching-failed');
  }
}

function rankText(input: PriorityMatchText): string {
  if (input.kind !== 'text') return '';
  if (!input.evidence?.turns.length) return input.text;
  // Only the trusted evidence builder can set turns. Never interpret arbitrary source text as packed history.
  const packed = JSON.parse(input.text) as { target: string; earlier: { direction: string; text: string }[] };
  return JSON.stringify({
    target: packed.target,
    earlier: packed.earlier.slice(-2).map((h) => ({ ...h, text: Array.from(h.text).slice(0, 220).join('') })),
  });
}

/** A navigation boost can open slots while every admitted request is still waiting on a provider. */
async function nextSlot(running: Set<Promise<void>>, capacity: () => number, queued: boolean) {
  if (!queued || running.size < capacity() || capacity() >= 16) {
    await Promise.race(running);
    return;
  }
  let timer: ReturnType<typeof setInterval> | undefined;
  const boost = new Promise<void>((resolve) => {
    timer = setInterval(() => {
      if (running.size < capacity()) resolve();
    }, 150);
    timer.unref?.();
  });
  try {
    await Promise.race([...running, boost]);
  } finally {
    clearInterval(timer);
  }
}

/** Run independent work up to the current capacity. Drain siblings before a failed pass can retry. */
async function pool<T>(items: T[], capacity: () => number, signal: AbortSignal, work: (item: T) => Promise<void>) {
  const pending = new Set<Promise<void>>();
  let failure: unknown;
  for (const item of items) {
    while (!failure && !signal.aborted && pending.size >= capacity()) await nextSlot(pending, capacity, true);
    if (failure || signal.aborted) break;
    const task = work(item)
      .catch((e) => {
        failure ??= e;
      })
      .finally(() => pending.delete(task));
    pending.add(task);
  }
  await Promise.all(pending);
  signal.throwIfAborted();
  if (failure) throw failure;
}

type Job = { wave: 0 | 1; produces: boolean; start: () => Promise<void> };

/** A decision gate can create more requests in its wave. Dispatch those before admitting later work. */
async function dispatch(queues: [Job[], Job[]], capacity: () => number, signal: AbortSignal) {
  const running = new Set<Promise<void>>();
  let earlyProducers = 0;
  let incomplete: unknown;
  let failure: unknown;
  while (!failure && !signal.aborted) {
    while (!signal.aborted && running.size < capacity()) {
      const job = queues[0].shift() ?? (earlyProducers === 0 ? queues[1].shift() : undefined);
      if (!job) break;
      const early = job.produces && job.wave === 0;
      if (early) earlyProducers++;
      const task = job
        .start()
        .catch((error) => {
          if (error instanceof MatchingFailure && error.reason === 'unreadable') incomplete ??= error;
          else failure ??= error;
        })
        .finally(() => {
          if (early) earlyProducers--;
          running.delete(task);
        });
      running.add(task);
    }
    if (!running.size) break;
    await nextSlot(running, capacity, queues[0].length > 0 || (earlyProducers === 0 && queues[1].length > 0));
  }
  await Promise.all(running);
  signal.throwIfAborted();
  if (failure || incomplete) throw failure ?? incomplete;
}

/** One in-memory generation. Valid rankings and completed messages survive transient provider waits. */
export class RankedSession {
  private corpus?: Corpus;
  private signature = '';
  private previous?: { signature: string; rankings: Map<string, RankScore[]>; finished: Set<string> };
  /** Local redraw/source notifications may carry the same authorized inputs. Reuse only an identical generation. */
  reuseIfUnchanged(previous: RankedSession): void {
    this.previous = { signature: previous.signature, rankings: previous.rankings, finished: previous.finished };
  }
  private rankings = new Map<string, RankScore[]>();
  private finished = new Set<string>();
  constructor(private deps: RankedSessionDeps) {}

  async run(signal: AbortSignal, status: (s: PriorityMatchingStatus) => void, announce: () => void) {
    const { deps } = this;
    const corpus = (this.corpus ??= await deps.corpus());
    signal.throwIfAborted();
    if (!corpus.targets.length || !corpus.priorities.length) return;
    const { shortlist: reranker, classifier } = deps.routes();
    // Request-local question IDs and target ordinals never expose database identities.
    const questions = Object.fromEntries(corpus.priorities.map((p, i) => [String(i + 1), p.text]));
    const priorityKeys = Object.keys(questions);
    const requestIds = new Map(corpus.targets.map((t, i) => [t.id, String(i + 1)]));
    const localIds = new Map(corpus.targets.map((t, i) => [String(i + 1), t.id]));
    let rankJobs = priorityKeys.filter((p) => !this.rankings.has(p));
    // The rerank document limit is the Shortlist model's; one-stage matching caps at 80 targets anyway (D2).
    if (reranker !== null && corpus.targets.length > MAX_RERANK_DOCUMENTS)
      throw new MatchingFailure('unsupported-corpus', reranker.provider);
    const available = await deps.classifierAvailable(classifier);
    const stateBudget = decisionStateBudget(
      classifier.provider,
      questions,
      typeof available === 'object' ? available.contextTokens : undefined,
    );
    const inputBudget = classifier.kind === 'decision' ? Math.min(8500, stateBudget) : 8500;
    if (!available) throw new MatchingFailure('unavailable', classifier.provider);
    signal.throwIfAborted();
    const documents: { id: string; text: string }[] = [];
    const rankKeys = new Map<string, string>();
    if (reranker === null && rankJobs.length) {
      // One stage (D2): no ranking request and no ranking cache. The first 80 targets with text, in the reader's order
      // (unread first, then newest first), get the neutral score, so the waves keep that order and every target in the
      // 80 counts as ranked for each priority. A target without text never takes a slot and is never sent, as on the
      // shortlist path, which ranks only text documents.
      const digest = createHash('sha256').update(
        JSON.stringify([null, classifier, corpus.priorities.map((p) => [p.id, p.text, p.textUpdatedAt])]),
      );
      const picked: { id: string }[] = [];
      for (let start = 0; start < corpus.targets.length && picked.length < ONE_STAGE_TARGETS; start += 50) {
        const rows = corpus.targets.slice(start, start + 50);
        const inputs = await deps.inputs(
          rows.map((t) => t.id),
          inputBudget,
        );
        signal.throwIfAborted();
        for (const [i, input] of inputs.entries()) {
          if (picked.length >= ONE_STAGE_TARGETS) break;
          digest.update(JSON.stringify([rows[i]!.id, rows[i]!.conversation, input]));
          if (input.kind === 'text') picked.push({ id: rows[i]!.id });
        }
      }
      this.signature = digest.digest('hex');
      if (this.previous && this.previous.signature === this.signature) {
        if ((await deps.fence()) !== corpus.fence) throw new MatchingFailure('stale-corpus', classifier.provider);
        signal.throwIfAborted();
        this.rankings = new Map(this.previous.rankings);
        this.finished = new Set(this.previous.finished);
      }
      delete this.previous;
      const neutral = neutralRanking(picked);
      for (const p of priorityKeys) if (!this.rankings.has(p)) this.rankings.set(p, neutral);
      rankJobs = [];
    }
    if (reranker !== null && rankJobs.length) {
      const digest = createHash('sha256').update(
        JSON.stringify([reranker, classifier, corpus.priorities.map((p) => [p.id, p.text, p.textUpdatedAt])]),
      );
      for (let start = 0; start < corpus.targets.length; start += 50) {
        const rows = corpus.targets.slice(start, start + 50);
        const inputs = await deps.inputs(
          rows.map((t) => t.id),
          inputBudget,
        );
        signal.throwIfAborted();
        for (const [i, input] of inputs.entries()) {
          digest.update(JSON.stringify([rows[i]!.id, rows[i]!.conversation, input]));
          if (input.kind === 'text') documents.push({ id: requestIds.get(rows[i]!.id)!, text: rankText(input) });
        }
      }
      this.signature = digest.digest('hex');
      if (this.previous && this.previous.signature === this.signature) {
        if ((await deps.fence()) !== corpus.fence) throw new MatchingFailure('stale-corpus', reranker.provider);
        signal.throwIfAborted();
        this.rankings = new Map(this.previous.rankings);
        this.finished = new Set(this.previous.finished);
        rankJobs = rankJobs.filter((p) => !this.rankings.has(p));
      }
      delete this.previous;
      const rankCorpusKey = hash([
        RANK_PROTOCOL,
        reranker,
        corpus.targets.map((target) => target.id),
        documents.map((document) => [localIds.get(document.id), document.text]),
      ]);
      for (const p of priorityKeys) {
        const priority = corpus.priorities[Number(p) - 1]!;
        const key = hash([rankCorpusKey, priority.id, priority.text, priority.textUpdatedAt]);
        rankKeys.set(p, key);
        if (this.rankings.has(p)) continue;
        const cached = deps.fixture ? undefined : await deps.readRanking?.(priority.id, key);
        if (cached)
          this.rankings.set(
            p,
            cached.map((score) => ({ id: localIds.get(score.id)!, score: score.score })),
          );
      }
      rankJobs = rankJobs.filter((p) => !this.rankings.has(p));
    }
    // Only a Shortlist model ranks: without one, Priorities goes straight to the matching progress (D2).
    if (reranker !== null && rankJobs.length)
      status({ state: 'ranking', done: this.rankings.size, total: priorityKeys.length });
    if (reranker !== null)
      await pool(rankJobs, deps.capacity, signal, async (p) => {
        const scores = await this.request<{ ok: true; scores: RankScore[] }>(reranker, signal, async () => {
          if ((await deps.fence()) !== corpus.fence) throw new MatchingFailure('stale-corpus', reranker.provider);
          signal.throwIfAborted();
          if (!documents.length || deps.fixture) return { ok: true as const, scores: neutralRanking(documents) };
          return rankPriority(
            deps.options(reranker),
            { query: questions[p]!, documents, topK: documents.length },
            signal,
          );
        });
        const local = scores.scores.map((s) => ({ id: localIds.get(s.id)!, score: s.score }));
        if (!deps.fixture)
          await deps.writeRanking?.(corpus.priorities[Number(p) - 1]!.id, rankKeys.get(p)!, scores.scores, signal);
        this.rankings.set(p, local);
        status({ state: 'ranking', done: this.rankings.size, total: priorityKeys.length });
      });
    const waves = planWaves(corpus.targets, this.rankings);
    const total = waves[0].length + waves[1].length;
    let matchingStarted = false;
    const progress = () => {
      if (matchingStarted) status({ state: 'matching', done: this.finished.size, total });
    };
    const complete = (id: string) => {
      this.finished.add(id);
      progress();
    };
    const ensureCurrent = async () => {
      if ((await deps.fence()) !== corpus.fence) throw new MatchingFailure('stale-corpus', classifier.provider);
      signal.throwIfAborted();
    };
    const commit = async (t: Target, scores: Record<string, number>, cacheKey?: string) => {
      const answers = Object.entries(writableScores(t.local, scores)).map(([key, probability]) => {
        const p = corpus.priorities[Number(key) - 1]!;
        return { recordId: t.local.id, priorityId: p.id, textUpdatedAt: p.textUpdatedAt, probability };
      });
      signal.throwIfAborted();
      await ensureCurrent();
      const completeScores = priorityKeys.every(
        (p) => Number.isFinite(scores[p]) && scores[p]! >= 0 && scores[p]! <= 1,
      );
      if (
        answers.length &&
        (await deps.write(
          answers,
          t.input,
          signal,
          !deps.fixture && cacheKey && completeScores ? { key: cacheKey, scores } : undefined,
        ))
      )
        announce();
    };
    const jobs: [Job[], Job[]] = [[], []];
    for (const index of [0, 1] as const) {
      const wave = waves[index];
      const byConversation = new Map<string, RankedTarget[]>();
      for (const target of wave) {
        const group = byConversation.get(target.conversation) ?? [];
        group.push(target);
        byConversation.set(target.conversation, group);
      }
      for (const group of byConversation.values())
        if (group.some((target) => !this.finished.has(target.id)))
          jobs[index].push({ wave: index, produces: true, start: () => classify(group, index) });
    }
    const read = async (rows: RankedTarget[]) => {
      const inputs = await deps.inputs(
        rows.map((t) => t.id),
        inputBudget,
      );
      signal.throwIfAborted();
      const targets: Target[] = [];
      for (const [i, local] of rows.entries()) {
        const input = inputs[i]!;
        if (input.kind === 'ineligible') {
          complete(local.id);
          continue;
        }
        targets.push({ local, input, text: input.kind === 'text' ? input.text : '', id: requestIds.get(local.id)! });
      }
      return targets;
    };
    const classify = async (rows: RankedTarget[], wave: 0 | 1): Promise<void> => {
      if (rows.every((target) => this.finished.has(target.id))) return;
      const preview = await read(rows);
      if (!preview.length) return;
      // Split only oversized groups. Keep each target together with its own permitted context.
      const batch = preview.map(({ id, text }) => ({ id, text }));
      const chat = classifier.kind === 'chat' && !deps.fixture;
      const bytes = chat
        ? Buffer.byteLength(
            JSON.stringify({ targets: batch, priorities: priorityKeys.map((id) => ({ id, text: questions[id] })) }),
          )
        : Buffer.byteLength(JSON.stringify(batch.map((t) => ({ target: t.text }))));
      const limit = chat ? MAX_CHAT_REQUEST_BYTES : stateBudget;
      if (preview.length > 1 && (preview.length > MAX_CHAT_TARGETS || bytes > limit)) {
        const mid = Math.ceil(rows.length / 2);
        for (const group of [rows.slice(0, mid), rows.slice(mid)])
          jobs[wave].push({ wave, produces: true, start: () => classify(group, wave) });
        return;
      }
      jobs[wave].push({ wave, produces: !chat, start: () => classifyPrepared(rows, wave) });
    };
    const classifyPrepared = async (rows: RankedTarget[], wave: 0 | 1) => {
      let targets = await read(rows);
      await ensureCurrent();
      const batchKey = hash([
        DECISION_PROTOCOL,
        classifier,
        corpus.priorities.map((p) => [p.id, p.text, p.textUpdatedAt]),
        targets.map((member) => [member.local.id, decisionInput(member.input)]),
      ]);
      const keys = new Map(targets.map((target) => [target.local.id, hash([batchKey, target.local.id])]));
      // Protocol 1 used wave and preparation budget. Remove this exact compatibility when protocol 2 changes.
      const oldBatchKeys =
        DECISION_PROTOCOL === 2
          ? ([0, 1] as const).map((oldWave) =>
              hash([
                1,
                classifier,
                corpus.priorities.map((p) => [p.id, p.text, p.textUpdatedAt]),
                oldWave,
                rows[0]?.conversation,
                targets.map((member) => [member.local.id, member.input]),
              ]),
            )
          : [];
      const cached = deps.fixture
        ? {}
        : ((await deps.readDecisions?.(
            targets.map((target) => ({
              recordId: target.local.id,
              key: keys.get(target.local.id)!,
              fallbackKeys: oldBatchKeys.map((oldBatchKey) => hash([oldBatchKey, target.local.id])),
              modeRevision: target.input.evidence?.modeRevision ?? 0,
              evidenceSignature: target.input.evidence?.signature ?? null,
            })),
          )) ?? {});
      const cacheHit = (target: Target) => {
        const row = cached[target.local.id];
        return (
          !!row &&
          Object.keys(row.scores).length === priorityKeys.length &&
          priorityKeys.every(
            (key) => Number.isFinite(row.scores[key]) && row.scores[key]! >= 0 && row.scores[key]! <= 1,
          )
        );
      };
      const alreadyApplied = (target: Target, scores: Record<string, number>) => {
        const stored = cached[target.local.id]?.stored ?? {};
        return Object.entries(writableScores(target.local, scores)).every(([question, probability]) => {
          const priorityId = corpus.priorities[Number(question) - 1]!.id;
          return stored[priorityId] === probability;
        });
      };
      const initialInputs = new Map(targets.map((target) => [target.local.id, JSON.stringify(target.input)]));
      const ensureSameInputs = () => {
        if (
          targets.length !== initialInputs.size ||
          targets.some((target) => JSON.stringify(target.input) !== initialInputs.get(target.local.id))
        )
          throw new MatchingFailure('stale-corpus', classifier.provider);
      };
      if (targets.length && targets.every((target) => this.finished.has(target.local.id) || cacheHit(target))) {
        for (const target of targets) {
          if (this.finished.has(target.local.id)) continue;
          const scores = cached[target.local.id]!.scores;
          if (!alreadyApplied(target, scores)) await commit(target, scores, keys.get(target.local.id));
          complete(target.local.id);
        }
        return;
      }
      if (!targets.length) return;
      matchingStarted = true;
      progress();
      if (classifier.kind === 'chat' && !deps.fixture) {
        const result = await this.request<{
          ok: true;
          pairs: { targetId: string; priorityId: string; score: number }[];
        }>(classifier, signal, async () => {
          targets = await read(rows);
          await ensureCurrent();
          ensureSameInputs();
          if (!targets.length) return { ok: true as const, pairs: [], coveredTargetIds: [] };
          return classifyConversation(
            deps.options(classifier),
            {
              priorities: priorityKeys.map((id) => ({ id, text: questions[id]! })),
              targets: targets.map(({ id, text }) => ({ id, text })),
            },
            signal,
          );
        });
        for (const target of targets) {
          if (this.finished.has(target.local.id)) continue;
          const scores: Record<string, number> = Object.fromEntries(priorityKeys.map((p) => [p, 0]));
          for (const pair of result.pairs) if (pair.targetId === target.id) scores[pair.priorityId] = pair.score;
          await commit(target, scores, keys.get(target.local.id));
          complete(target.local.id);
        }
        return;
      }
      const gate = await this.request<{ ok: true; answers: Record<string, number> }>(classifier, signal, async () => {
        targets = await read(rows);
        await ensureCurrent();
        ensureSameInputs();
        if (deps.fixture || !targets.length)
          return { ok: true as const, answers: Object.fromEntries(priorityKeys.map((p) => [p, 1])) };
        return gateConversation(
          deps.options(classifier),
          { questions, state: JSON.stringify(targets.map((t) => ({ target: t.text }))) },
          signal,
        );
      });
      const positives = Object.fromEntries(Object.entries(questions).filter(([p]) => (gate.answers[p] ?? -1) >= 0.5));
      const negatives = Object.fromEntries(Object.entries(gate.answers).filter(([, score]) => score < 0.5));
      for (const target of targets) {
        if (this.finished.has(target.local.id)) continue;
        if (cacheHit(target)) {
          const scores = cached[target.local.id]!.scores;
          if (!alreadyApplied(target, scores)) await commit(target, scores, keys.get(target.local.id));
          complete(target.local.id);
          continue;
        }
        jobs[wave].push({
          wave,
          produces: false,
          start: async () => {
            const scores = { ...negatives };
            if (Object.keys(positives).length && target.text) {
              const decision = await this.request<{ ok: true; answers: Record<string, number> }>(
                classifier,
                signal,
                async () => {
                  const [fresh] = await read([target.local]);
                  await ensureCurrent();
                  if (
                    !fresh ||
                    fresh.text !== target.text ||
                    fresh.input.evidence?.signature !== target.input.evidence?.signature
                  )
                    return { ok: true as const, answers: {} };
                  const request = {
                    state: target.text,
                    questions: positives,
                    grounded: !!target.input.evidence?.turns.length,
                  };
                  return deps.fixture
                    ? deps.fixture.decide(request, signal)
                    : decideTarget(deps.options(classifier), request, signal);
                },
              );
              Object.assign(scores, decision.answers);
            } else if (!target.text) for (const p of priorityKeys) scores[p] = 0;
            await commit(target, scores, keys.get(target.local.id));
            if (Object.keys(scores).length === priorityKeys.length) complete(target.local.id);
            else throw new MatchingFailure('unreadable', classifier.provider);
          },
        });
      }
    };
    await dispatch(jobs, deps.capacity, signal);
  }

  private async request<T extends { ok: true }>(
    route: Route,
    signal: AbortSignal,
    send: () => Promise<T | { ok: false; reason: string; retryAfterMs?: number }>,
  ): Promise<T> {
    const gate = this.deps.gate(route);
    for (;;) {
      signal.throwIfAborted();
      const start = gate.tryStartMatch();
      if (!start.ok) {
        await this.deps.wait(start.waitMs, signal);
        continue;
      }
      const result = await send();
      signal.throwIfAborted();
      if (result.ok) return result;
      if (result.reason !== 'rate-limited') throw new MatchingFailure(result.reason, route.provider);
      gate.providerWait(result.retryAfterMs ?? 60000);
    }
  }
}
