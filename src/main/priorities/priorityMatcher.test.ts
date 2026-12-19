/**
 * The main-owned priority matcher (add-inbox-priorities D3, D4, D9): order of work, answers, limiter gating, provider
 * failures, run lifecycle, status and announce throttling. Every dependency is a fake and the clock moves by hand.
 */
import { describe, expect, it, vi } from 'vitest';
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import type { PriorityAnswer, PriorityMatchText, PriorityWork } from '../../db/inbox/priorityAnswers';
import type { DecisionRequest, DecisionResult } from '../../llm/decisions/types';
import { createLlmapiLimiter } from '../../llm/llmapiLimiter';
import type { MatchingGate } from '../../llm/matchingGate';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { AskBackendId } from '../../shared/web/askBackends';
import { MatchingFailure, type RankedSession } from './rankedSession';
import {
  PRIORITY_ANNOUNCE_MS,
  PRIORITY_MATCH_BATCH,
  PRIORITY_MATCH_DEBOUNCE_MS,
  PRIORITY_RATE_LIMIT_DEFAULT_MS,
  PRIORITY_RETRY_FIRST_MS,
  PRIORITY_RETRY_MAX_MS,
  PriorityMatcher,
} from './priorityMatcher';

class ManualClock implements SchedulerClock {
  t = 1_800_000_000_000;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private next = 1;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  /** Moves time forward, firing each due timer at its own time and letting the work it starts settle. */
  async advance(ms: number): Promise<void> {
    const end = this.t + ms;
    for (;;) {
      await flush();
      const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.t = Math.max(this.t, due.at);
      due.fn();
    }
    this.t = end;
    await flush();
  }
  pending(): number {
    return this.timers.length;
  }
}

/** Lets every promise chain that does not wait on the clock run to its end. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
/** A decide that never answers and rejects once its signal aborts, as llmapiDecide does. */
const hang = (signal: AbortSignal) =>
  new Promise<DecisionResult>((_, reject) => {
    if (signal.aborted) reject(abortError());
    signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
const okAll = (req: DecisionRequest, p = 0.8): DecisionResult => ({
  ok: true,
  answers: Object.fromEntries(Object.keys(req.questions).map((id) => [id, p])),
  inputTokens: 10,
});

interface Message {
  recordId: string;
  text: string | null;
  /** False when the message may not be sent now (a Never, a deleted record or account, a source deletion). */
  eligible?: boolean;
}
interface StoredPriority {
  id: string;
  text: string;
  textUpdatedAt: number;
}

/** The database side, as the owners in src/db/inbox/priorityAnswers.ts behave. */
class FakeStore {
  /** Newest first. */
  messages: Message[] = [];
  priorities: StoredPriority[] = [];
  answers = new Map<string, { textUpdatedAt: number; probability: number }>();

  private missing(m: Message): StoredPriority[] {
    return this.priorities.filter((p) => this.answers.get(`${m.recordId}|${p.id}`)?.textUpdatedAt !== p.textUpdatedAt);
  }
  private candidates(): Message[] {
    return this.messages.filter((m) => m.eligible !== false);
  }
  readWork(limit: number): PriorityWork[] {
    return this.candidates()
      .map((m) => ({ recordId: m.recordId, priorities: this.missing(m).map((p) => ({ ...p })) }))
      .filter((w) => w.priorities.length > 0)
      .slice(0, limit);
  }
  countWork(): { missing: number; total: number } {
    if (!this.priorities.length) return { missing: 0, total: 0 };
    const candidates = this.candidates();
    return {
      missing: candidates.filter((m) => this.missing(m).length > 0).length,
      total: candidates.length,
    };
  }
  readText(recordId: string): PriorityMatchText {
    const message = this.candidates().find((m) => m.recordId === recordId);
    if (!message) return { kind: 'ineligible' };
    return message.text === null ? { kind: 'empty' } : { kind: 'text', text: message.text };
  }
  /** Makes a message ineligible, as a Never, a deletion or an account in `deleting` does. */
  bar(recordId: string): void {
    const message = this.messages.find((m) => m.recordId === recordId);
    if (message) message.eligible = false;
  }
  write(answers: PriorityAnswer[]): { written: number; matchesChanged: boolean } {
    let written = 0;
    let matchesChanged = false;
    for (const a of answers) {
      const p = this.priorities.find((x) => x.id === a.priorityId);
      if (!p || p.textUpdatedAt !== a.textUpdatedAt) continue;
      if (!this.messages.some((m) => m.recordId === a.recordId)) continue;
      const key = `${a.recordId}|${a.priorityId}`;
      const before = this.answers.get(key);
      const wasMatch = !!before && before.textUpdatedAt === p.textUpdatedAt && before.probability >= 0.5;
      this.answers.set(key, { textUpdatedAt: a.textUpdatedAt, probability: a.probability });
      written++;
      if (wasMatch !== a.probability >= 0.5) matchesChanged = true;
    }
    return { written, matchesChanged };
  }
}

function harness(opts: { limiter?: (clock: ManualClock) => MatchingGate } = {}) {
  const clock = new ManualClock();
  const store = new FakeStore();
  store.priorities = [
    { id: 'p1', text: 'Decide my birthday party plans', textUpdatedAt: 100 },
    { id: 'p2', text: 'Define pricing', textUpdatedAt: 200 },
  ];
  const state = {
    enabled: 'on' as 'on' | 'off' | 'no-key' | 'unavailable',
    provider: 'llmapi' as AskBackendId,
    respond: (req: DecisionRequest, _signal: AbortSignal): Promise<DecisionResult> | DecisionResult => okAll(req),
  };
  const limiter = opts.limiter ? opts.limiter(clock) : createLlmapiLimiter(clock);
  const statuses: PriorityMatchingStatus[] = [];
  const asked: Array<{ recordId: string; questions: Record<string, string>; at: number; signal: AbortSignal }> = [];
  const deps = {
    clock,
    gate: {
      tryStartMatch: vi.fn(() => limiter.tryStartMatch()),
      providerWait: vi.fn((ms: number) => limiter.providerWait(ms)),
    },
    refreshEvidence: vi.fn(async () => false),
    provider: vi.fn(() => state.provider),
    enabled: vi.fn(() => state.enabled),
    decide: vi.fn(async (request: DecisionRequest, signal: AbortSignal) => {
      const recordId = store.messages.find((m) => m.text === request.state)?.recordId ?? '?';
      asked.push({ recordId, questions: request.questions, at: clock.now(), signal });
      return state.respond(request, signal);
    }),
    readWork: vi.fn(async (_now: number, limit: number) => store.readWork(limit)),
    countWork: vi.fn(async (_now: number) => store.countWork()),
    readText: vi.fn(async (recordId: string, _now: number) => store.readText(recordId)),
    writeAnswers: vi.fn(async (answers: PriorityAnswer[], _now: number) => store.write(answers)),
    onStatus: vi.fn((status: PriorityMatchingStatus) => {
      statuses.push(status);
    }),
    announce: vi.fn(),
    onError: vi.fn((_error: unknown) => undefined),
  };
  const matcher = new PriorityMatcher(deps);
  const addMessages = (...ids: string[]) => {
    for (const id of ids) store.messages.push({ recordId: id, text: `text of ${id}` });
  };
  /** Every dependency call so far, for "nothing was called" checks. */
  const callCount = () =>
    [
      deps.enabled,
      deps.decide,
      deps.readWork,
      deps.countWork,
      deps.readText,
      deps.writeAnswers,
      deps.onStatus,
      deps.announce,
      deps.onError,
      deps.gate.tryStartMatch,
      deps.gate.providerWait,
    ].reduce((n, fn) => n + fn.mock.calls.length, 0);
  return { clock, store, state, deps, matcher, statuses, asked, addMessages, callCount };
}

describe('PriorityMatcher', () => {
  // Value: protects=inbox-priorities "No ranking status without a shortlist" (simplify-ai-provider-settings 6.3): after a
  // switch from OpenRouter to a vendor with no Shortlist model, the page never keeps the old ranking text while the new
  // run reads its corpus; fails_when=the ranking-limit or ranking status outlives the vendor that reported it;
  // seam=PriorityMatcher with a fake ranked session
  it('a vendor switch clears a ranking status that the new run does not report', async () => {
    const h = harness();
    h.addMessages('m1');
    let run: RankedSession['run'] = async () => {
      throw new MatchingFailure('unsupported-corpus', 'openrouter');
    };
    const session = {
      run: (signal: AbortSignal, status: (s: PriorityMatchingStatus) => void, announce: () => void) =>
        run(signal, status, announce),
      reuseIfUnchanged: () => undefined,
    } as unknown as RankedSession;
    const matcher = new PriorityMatcher({ ...h.deps, rankedSession: () => session });
    matcher.start();
    await matcher.idle();
    expect(matcher.status()).toEqual({ state: 'ranking-limit' });
    // Claude's one-stage run reads its corpus and inputs before it reports any matching progress.
    let reading = false;
    run = (signal) => {
      reading = true;
      return hang(signal).then(() => undefined);
    };
    h.state.provider = 'anthropic';
    matcher.settingsChanged();
    await vi.waitFor(() => expect(reading).toBe(true));
    expect(matcher.status()).toEqual({ state: 'idle' });
    expect(h.statuses.at(-1)).toEqual({ state: 'idle' });
    await matcher.stop();
  });

  it('asks work in the order readWork returns it and keeps the textUpdatedAt of each work item', async () => {
    const h = harness();
    h.addMessages('m3', 'm2', 'm1');
    h.matcher.start();
    await h.matcher.idle();

    expect(h.deps.readWork).toHaveBeenCalledWith(h.clock.t, PRIORITY_MATCH_BATCH);
    expect(h.asked.map((a) => a.recordId)).toEqual(['m3', 'm2', 'm1']);
    expect(h.asked[0]!.questions).toEqual({ p1: 'Decide my birthday party plans', p2: 'Define pricing' });
    expect(h.deps.writeAnswers).toHaveBeenCalledTimes(3);
    const written = h.deps.writeAnswers.mock.calls.flatMap(([answers]) => answers);
    expect(written).toEqual(
      ['m3', 'm2', 'm1'].flatMap((recordId) => [
        { recordId, priorityId: 'p1', textUpdatedAt: 100, probability: 0.8 },
        { recordId, priorityId: 'p2', textUpdatedAt: 200, probability: 0.8 },
      ]),
    );
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('retries the local evidence refresh after a transient reader failure', async () => {
    const h = harness();
    h.addMessages('target');
    h.deps.refreshEvidence.mockRejectedValueOnce(new Error('reader-unavailable'));
    h.matcher.start();
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    await h.matcher.idle();
    expect(h.deps.refreshEvidence).toHaveBeenCalledTimes(2);
    expect(h.asked).toHaveLength(1);
  });

  it('checks previously stored evidence when a source changes while the provider is busy', async () => {
    const h = harness();
    h.addMessages('target');
    h.state.respond = (_req, signal) => hang(signal);
    h.matcher.start();
    await vi.waitFor(() => expect(h.asked).toHaveLength(1));
    h.deps.refreshEvidence.mockResolvedValue(true);
    h.matcher.notifyChange();
    await flush();
    expect(h.deps.refreshEvidence).toHaveBeenCalledTimes(2);
    expect(h.deps.announce).toHaveBeenCalled();
    await h.matcher.stop();
  });

  it('drops a pending send-time read when the user changes the context setting', async () => {
    const h = harness();
    h.addMessages('target');
    let finish = () => {};
    h.deps.readText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind: 'text', text: 'revoked history' });
        }),
    );
    h.matcher.start();
    await vi.waitFor(() => expect(h.deps.readText).toHaveBeenCalled());
    h.matcher.settingsChanged();
    finish();
    await h.matcher.idle();
    expect(h.deps.decide.mock.calls.map(([req]) => req.state)).toEqual(['text of target']);
  });

  it('commits each message before asking for the next', async () => {
    const h = harness();
    h.addMessages(...Array.from({ length: 12 }, (_, i) => `m${String(i).padStart(2, '0')}`));
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.writeAnswers.mock.calls.map((c) => c[0].length)).toEqual(Array(12).fill(2));
    expect(h.asked).toHaveLength(12);
  });

  it('publishes the first match while the second decision is pending', async () => {
    const h = harness();
    h.addMessages('m1', 'm2');
    let resume = () => {};
    h.state.respond = (req) =>
      h.asked.length === 1
        ? okAll(req)
        : new Promise((resolve) => {
            resume = () => resolve(okAll(req));
          });
    h.matcher.start();
    await vi.waitFor(() => expect(h.asked).toHaveLength(2));
    expect(h.store.answers.has('m1|p1')).toBe(true);
    expect(h.deps.announce).toHaveBeenCalledTimes(1);
    expect(h.matcher.status()).toEqual({ state: 'matching', done: 1, total: 2 });
    resume();
    await h.matcher.idle();
  });

  it('drops the late answer for an old priority text and asks again for the new text', async () => {
    const h = harness();
    h.addMessages('m1');
    let release: (d: DecisionResult) => void = () => undefined;
    h.state.respond = (req) =>
      new Promise<DecisionResult>((resolve) => {
        release = () => resolve(okAll(req));
      });
    h.matcher.start();
    await flush();
    expect(h.asked).toHaveLength(1);
    // The priorities write changes the text and notifies the matcher.
    h.store.priorities[0] = { id: 'p1', text: 'Define pricing increments for the Pro tier', textUpdatedAt: 300 };
    h.matcher.notifyChange();
    h.state.respond = (req) => okAll(req);
    release(okAll({ state: '', questions: {} }));
    await h.matcher.idle();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();

    expect(h.deps.writeAnswers.mock.calls[0]![0]).toContainEqual({
      recordId: 'm1',
      priorityId: 'p1',
      textUpdatedAt: 100,
      probability: 0.8,
    });
    expect(h.asked[1]!.questions).toEqual({ p1: 'Define pricing increments for the Pro tier' });
    expect(h.store.answers.get('m1|p1')).toEqual({ textUpdatedAt: 300, probability: 0.8 });
  });

  it('writes probability 0 for each listed priority of a message with no text and sends no request', async () => {
    const h = harness();
    h.store.messages.push({ recordId: 'm1', text: null });
    h.matcher.start();
    await h.matcher.idle();

    expect(h.deps.decide).not.toHaveBeenCalled();
    expect(h.deps.writeAnswers.mock.calls[0]![0]).toEqual([
      { recordId: 'm1', priorityId: 'p1', textUpdatedAt: 100, probability: 0 },
      { recordId: 'm1', priorityId: 'p2', textUpdatedAt: 200, probability: 0 },
    ]);
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.readText).toHaveBeenCalledTimes(1);
    expect(h.deps.decide).not.toHaveBeenCalled();
  });

  it('sends nothing for a message that a Never vetoes after readWork listed it', async () => {
    const h = harness();
    h.addMessages('m3', 'm2', 'm1');
    h.deps.readWork.mockImplementationOnce(async (_now: number, limit: number) => {
      const work = h.store.readWork(limit);
      // The user sets m2's sender to Never once the batch is read.
      h.store.bar('m2');
      return work;
    });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m3', 'm1']);
    expect(h.deps.writeAnswers.mock.calls.flatMap((c) => c[0]).map((a) => a.recordId)).not.toContain('m2');
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('reads the text only after the limiter allows a start, so a deletion during the wait sends nothing', async () => {
    const gate: Array<{ ok: true } | { ok: false; waitMs: number }> = [{ ok: false, waitMs: 3000 }, { ok: true }];
    const h = harness({
      limiter: () => ({
        recordAsk: () => undefined,
        askStarted: () => () => undefined,
        tryStartMatch: () => gate.shift() ?? { ok: true },
        providerWait: () => undefined,
      }),
    });
    h.addMessages('m2', 'm1');
    h.matcher.start();
    await flush();
    expect(h.deps.gate.tryStartMatch).toHaveBeenCalledTimes(1);
    expect(h.deps.readText).not.toHaveBeenCalled();
    // Delete from Brief on m2 while the matcher waits.
    h.store.bar('m2');
    await h.clock.advance(3000);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1']);
    expect(h.deps.writeAnswers.mock.calls.flatMap((c) => c[0]).map((a) => a.recordId)).not.toContain('m2');
  });

  it('sends none of the remaining messages of an account that enters deleting during a batch', async () => {
    const h = harness();
    h.addMessages('a3', 'b2', 'a2', 'a1', 'b1');
    h.state.respond = (req) => {
      // Account a goes to `deleting` while the first request is in flight.
      if (req.state === 'text of a3') for (const id of ['a2', 'a1']) h.store.bar(id);
      return okAll(req);
    };
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['a3', 'b2', 'b1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('sends nothing for a record that its source deleted after readWork listed it', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    h.state.respond = (req) => {
      if (req.state === 'text of m2') h.store.bar('m1');
      return okAll(req);
    };
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2']);
  });

  it('skips an ineligible message for the run, writes nothing for it and ends the run', async () => {
    const h = harness();
    h.addMessages('m1');
    h.store.bar('m1');
    // A reader that still lists the message (an older snapshot) does not make the matcher ask it.
    h.deps.readWork.mockImplementation(async () => [
      { recordId: 'm1', priorities: h.store.priorities.map((p) => ({ ...p })) },
    ]);
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.decide).not.toHaveBeenCalled();
    expect(h.deps.writeAnswers).not.toHaveBeenCalled();
    expect(h.deps.readText).toHaveBeenCalledTimes(1);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it.each(['off', 'no-key'] as const)(
    'reports %s and asks nothing; a change to on and settingsChanged() start a run',
    async (off) => {
      const h = harness();
      h.addMessages('m1');
      h.state.enabled = off;
      h.matcher.start();
      await h.matcher.idle();
      expect(h.matcher.status()).toEqual({ state: off });
      expect(h.deps.readWork).not.toHaveBeenCalled();
      expect(h.deps.decide).not.toHaveBeenCalled();

      h.state.enabled = 'on';
      h.matcher.settingsChanged();
      await h.matcher.idle();
      expect(h.asked.map((a) => a.recordId)).toEqual(['m1']);
      expect(h.matcher.status()).toEqual({ state: 'idle' });
    },
  );

  // unify-ai-provider D5: a provider without decision models sends nothing and names itself in the status.
  it('reports unavailable with the provider and asks nothing; a change to a decision provider starts a run', async () => {
    const h = harness();
    h.addMessages('m1');
    h.state.enabled = 'unavailable';
    h.state.provider = 'anthropic';
    h.matcher.start();
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'unavailable', provider: 'anthropic' });
    expect(h.deps.readWork).not.toHaveBeenCalled();
    expect(h.deps.decide).not.toHaveBeenCalled();

    // Another provider without decisions is a new status.
    h.state.provider = 'ollama';
    h.matcher.settingsChanged();
    expect(h.statuses).toContainEqual({ state: 'unavailable', provider: 'ollama' });

    h.state.enabled = 'on';
    h.state.provider = 'openai';
    h.matcher.settingsChanged();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('aborts the request in flight when the provider changes to one without decision models', async () => {
    const h = harness();
    h.addMessages('m1');
    h.state.respond = (_req, signal) => hang(signal);
    h.matcher.start();
    await flush();
    expect(h.asked).toHaveLength(1);
    h.state.enabled = 'unavailable';
    h.state.provider = 'anthropic';
    h.matcher.settingsChanged();
    await h.matcher.idle();
    expect(h.asked[0]!.signal.aborted).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'unavailable', provider: 'anthropic' });
    expect(h.deps.writeAnswers).not.toHaveBeenCalled();
  });

  it('stops on key-refused and does nothing more until settingsChanged()', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    h.state.respond = () => ({ ok: false, reason: 'key-refused' });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked).toHaveLength(1);
    expect(h.matcher.status()).toEqual({ state: 'key-refused', provider: 'llmapi' });

    const before = h.callCount();
    h.matcher.notifyChange();
    await h.clock.advance(10 * 60_000);
    await h.matcher.idle();
    expect(h.callCount()).toBe(before);

    h.state.respond = (req) => okAll(req);
    h.matcher.settingsChanged();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm2', 'm1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('pauses on unavailable, keeps written answers and retries the same message with a doubling delay capped at 5 minutes', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    h.state.respond = (req) => (h.asked.length === 1 ? okAll(req) : { ok: false, reason: 'unavailable' });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    expect(h.deps.writeAnswers).toHaveBeenCalledTimes(1);
    expect(h.store.answers.get('m2|p1')?.probability).toBe(0.8);

    for (const delay of [5000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
      const asks = h.asked.length;
      const last = h.asked.at(-1)!.at;
      await h.clock.advance(delay - 1);
      expect(h.asked).toHaveLength(asks);
      await h.clock.advance(1);
      expect(h.asked).toHaveLength(asks + 1);
      expect(h.asked.at(-1)!.at - last).toBe(delay);
    }
    expect(h.asked.slice(1).every((a) => a.recordId === 'm1')).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    expect(h.store.answers.get('m2|p1')?.probability).toBe(0.8);

    // A success resets the status and the delay.
    h.state.respond = (req) => okAll(req);
    await h.clock.advance(PRIORITY_RETRY_MAX_MS);
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'idle' });
    expect(h.store.answers.get('m1|p2')?.probability).toBe(0.8);

    h.addMessages('m0');
    h.state.respond = () => ({ ok: false, reason: 'unavailable' });
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    const failedAt = h.asked.at(-1)!.at;
    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    expect(h.asked.at(-1)!.at - failedAt).toBe(PRIORITY_RETRY_FIRST_MS);
  });

  it('waits the time the provider gives on rate-limited and asks the same message again', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    let calls = 0;
    h.state.respond = (req) => {
      calls++;
      if (calls === 1) return { ok: false, reason: 'rate-limited', retryAfterMs: 7000 };
      if (calls === 3) return { ok: false, reason: 'rate-limited' };
      return okAll(req);
    };
    h.matcher.start();
    await flush();
    expect(h.deps.gate.providerWait).toHaveBeenCalledWith(7000);
    expect(h.asked).toHaveLength(1);
    await h.clock.advance(6999);
    expect(h.asked).toHaveLength(1);
    await h.clock.advance(1);
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm2', 'm1']);
    expect(h.deps.gate.providerWait).toHaveBeenLastCalledWith(PRIORITY_RATE_LIMIT_DEFAULT_MS);
    await h.clock.advance(PRIORITY_RATE_LIMIT_DEFAULT_MS);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm2', 'm1', 'm1']);
    const written = h.deps.writeAnswers.mock.calls.flatMap((c) => c[0]);
    expect(written).toHaveLength(4);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('skips an unreadable message for this run, continues, and asks it again in the next run', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    h.state.respond = (req) => (req.state === 'text of m2' ? { ok: false, reason: 'unreadable' } : okAll(req));
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm1']);
    expect(h.store.answers.has('m1|p1')).toBe(true);
    expect(h.store.answers.has('m2|p1')).toBe(false);
    expect(h.matcher.status()).toEqual({ state: 'idle' });

    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm1', 'm2']);
  });

  it('reads past skipped messages so older work still gets asked', async () => {
    const h = harness();
    const ids = Array.from({ length: PRIORITY_MATCH_BATCH + 2 }, (_, i) => `m${String(i).padStart(2, '0')}`);
    h.addMessages(...ids);
    h.state.respond = (req) => (req.state === 'text of m11' ? okAll(req) : { ok: false, reason: 'unreadable' });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(ids);
    expect(h.store.answers.has('m11|p1')).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('writes the ids a partial answer holds and does not ask that message again in this run', async () => {
    const h = harness();
    h.addMessages('m1');
    h.state.respond = () => ({ ok: true, answers: { p1: 0.7 }, inputTokens: 5 });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked).toHaveLength(1);
    expect(h.deps.writeAnswers.mock.calls[0]![0]).toEqual([
      { recordId: 'm1', priorityId: 'p1', textUpdatedAt: 100, probability: 0.7 },
    ]);
    expect(h.matcher.status()).toEqual({ state: 'idle' });

    h.state.respond = (req) => okAll(req);
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.asked[1]!.questions).toEqual({ p2: 'Define pricing' });
  });

  it('skips a work item with no priorities and never sends an empty questions map', async () => {
    const h = harness();
    h.deps.readWork.mockImplementation(async () => [{ recordId: 'm1', priorities: [] }]);
    h.addMessages('m1');
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.decide).not.toHaveBeenCalled();
    expect(h.deps.readText).not.toHaveBeenCalled();
    expect(h.deps.readWork).toHaveBeenCalledTimes(2);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('asks the limiter before each request and waits waitMs when it says no', async () => {
    const gate: Array<{ ok: true } | { ok: false; waitMs: number }> = [{ ok: false, waitMs: 3000 }, { ok: true }];
    const h = harness({
      limiter: () => ({
        recordAsk: () => undefined,
        askStarted: () => () => undefined,
        tryStartMatch: () => gate.shift() ?? { ok: true },
        providerWait: () => undefined,
      }),
    });
    h.addMessages('m2', 'm1');
    h.matcher.start();
    await flush();
    expect(h.deps.gate.tryStartMatch).toHaveBeenCalledTimes(1);
    expect(h.deps.decide).not.toHaveBeenCalled();
    await h.clock.advance(2999);
    expect(h.deps.decide).not.toHaveBeenCalled();
    await h.clock.advance(1);
    await h.matcher.idle();
    expect(h.deps.decide).toHaveBeenCalledTimes(2);
    expect(h.deps.gate.tryStartMatch).toHaveBeenCalledTimes(3);
  });

  it('runs one request at a time', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    const releases: Array<() => void> = [];
    h.state.respond = (req) => new Promise<DecisionResult>((resolve) => releases.push(() => resolve(okAll(req))));
    h.matcher.start();
    await flush();
    h.matcher.settingsChanged();
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    expect(h.deps.decide).toHaveBeenCalledTimes(1);
    releases.shift()!();
    await flush();
    expect(h.deps.decide).toHaveBeenCalledTimes(2);
  });

  it('stop() aborts the in-flight request, calls nothing more, and a new start() continues with readWork', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    h.state.respond = (_req, signal) => hang(signal);
    h.matcher.start();
    await flush();
    expect(h.asked).toHaveLength(1);
    await h.matcher.stop();
    expect(h.asked[0]!.signal.aborted).toBe(true);
    expect(h.deps.onError).not.toHaveBeenCalled();
    expect(h.deps.writeAnswers).not.toHaveBeenCalled();

    const before = h.callCount();
    h.matcher.notifyChange();
    h.matcher.settingsChanged();
    await h.clock.advance(60 * 60_000);
    expect(h.callCount()).toBe(before);
    expect(h.clock.pending()).toBe(0);

    h.state.respond = (req) => okAll(req);
    h.matcher.start();
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm2', 'm1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('settingsChanged() to off aborts the in-flight request, reports off and writes nothing', async () => {
    const h = harness();
    h.addMessages('m1');
    h.state.respond = (_req, signal) => hang(signal);
    h.matcher.start();
    await flush();
    h.state.enabled = 'off';
    h.matcher.settingsChanged();
    expect(h.asked[0]!.signal.aborted).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'off' });
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'off' });
    expect(h.deps.writeAnswers).not.toHaveBeenCalled();
    expect(h.deps.onError).not.toHaveBeenCalled();
    await h.clock.advance(10 * 60_000);
    expect(h.asked).toHaveLength(1);
  });

  it('coalesces notifyChange() calls into one pass after the debounce', async () => {
    const h = harness();
    h.matcher.start();
    await h.matcher.idle();
    const passes = h.deps.enabled.mock.calls.length;
    h.addMessages('m1');
    h.matcher.notifyChange();
    await h.clock.advance(500);
    h.matcher.notifyChange();
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS - 501);
    expect(h.deps.enabled.mock.calls.length).toBe(passes);
    await h.clock.advance(1);
    await h.matcher.idle();
    expect(h.deps.enabled.mock.calls.length).toBe(passes + 1);
    expect(h.asked).toHaveLength(1);
  });

  it('follows a running pass with one more pass when notifyChange() comes during it', async () => {
    const h = harness();
    h.addMessages('m1');
    let release: () => void = () => undefined;
    h.state.respond = (req) => new Promise<DecisionResult>((resolve) => (release = () => resolve(okAll(req))));
    h.matcher.start();
    await flush();
    h.matcher.notifyChange();
    h.matcher.notifyChange();
    // A message that readWork no longer reaches in this pass, standing for work the pass could miss.
    h.deps.readWork.mockImplementationOnce(async () => []);
    h.state.respond = (req) => okAll(req);
    release();
    await h.matcher.idle();
    h.store.messages.unshift({ recordId: 'm9', text: 'text of m9' });
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1', 'm9']);
  });

  it('treats a dependency that throws like unavailable and reports the error', async () => {
    const h = harness();
    h.addMessages('m1');
    const failure = new Error('database is locked');
    h.deps.readWork.mockRejectedValueOnce(failure);
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.onError).toHaveBeenCalledWith(failure);
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    expect(h.deps.decide).not.toHaveBeenCalled();

    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });

    h.addMessages('m0');
    h.deps.writeAnswers.mockRejectedValueOnce(failure);
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.onError).toHaveBeenCalledTimes(2);
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    await h.matcher.idle();
    expect(h.store.answers.has('m0|p1')).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('announces only when matches changed, at most once per PRIORITY_ANNOUNCE_MS, and once more when the window ends', async () => {
    const h = harness();
    h.addMessages('m1');
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.announce).toHaveBeenCalledTimes(1);

    h.addMessages('m2');
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    h.addMessages('m3');
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.announce).toHaveBeenCalledTimes(1);
    await h.clock.advance(PRIORITY_ANNOUNCE_MS - 2 * PRIORITY_MATCH_DEBOUNCE_MS - 1);
    expect(h.deps.announce).toHaveBeenCalledTimes(1);
    await h.clock.advance(1);
    expect(h.deps.announce).toHaveBeenCalledTimes(2);

    h.addMessages('m4');
    h.state.respond = (req) => okAll(req, 0.2);
    await h.clock.advance(PRIORITY_ANNOUNCE_MS);
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.writeAnswers).toHaveBeenCalledTimes(4);
    await h.clock.advance(PRIORITY_ANNOUNCE_MS);
    expect(h.deps.announce).toHaveBeenCalledTimes(2);
  });

  it('reports matching with done and total from countWork after each batch, then idle, and only on change', async () => {
    const h = harness();
    h.addMessages(...Array.from({ length: 12 }, (_, i) => `m${String(i).padStart(2, '0')}`));
    h.matcher.start();
    await h.matcher.idle();
    expect(h.statuses).toEqual([
      ...Array.from({ length: 13 }, (_, done) => ({ state: 'matching', done, total: 12 })),
      { state: 'idle' },
    ]);
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.statuses).toHaveLength(14);
  });

  it('keeps matching when onStatus throws and reports the error', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    const failure = new Error('webContents destroyed');
    h.deps.onStatus.mockImplementation(() => {
      throw failure;
    });
    h.matcher.start();
    await expect(h.matcher.idle()).resolves.toBeUndefined();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm1']);
    expect(h.store.answers.has('m1|p2')).toBe(true);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
    expect(h.deps.onError).toHaveBeenCalledWith(failure);

    h.state.enabled = 'off';
    expect(() => h.matcher.settingsChanged()).not.toThrow();
    expect(h.matcher.status()).toEqual({ state: 'off' });
    h.state.enabled = 'on';
    h.addMessages('m0');
    h.matcher.settingsChanged();
    await h.matcher.idle();
    expect(h.asked.at(-1)!.recordId).toBe('m0');
    await expect(h.matcher.stop()).resolves.toBeUndefined();
  });

  it('keeps matching when announce throws, at once and from the trailing timer', async () => {
    const h = harness();
    h.addMessages('m1');
    const failure = new Error('announce failed');
    h.deps.announce.mockImplementation(() => {
      throw failure;
    });
    h.matcher.start();
    await h.matcher.idle();
    expect(h.deps.announce).toHaveBeenCalledTimes(1);
    expect(h.matcher.status()).toEqual({ state: 'idle' });

    h.addMessages('m2');
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.announce).toHaveBeenCalledTimes(1);
    await h.clock.advance(PRIORITY_ANNOUNCE_MS);
    expect(h.deps.announce).toHaveBeenCalledTimes(2);
    expect(h.deps.onError).toHaveBeenCalledTimes(2);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it('keeps matching when onError itself throws', async () => {
    const h = harness();
    h.addMessages('m1');
    h.deps.onError.mockImplementation(() => {
      throw new Error('reporter failed');
    });
    h.deps.onStatus.mockImplementation(() => {
      throw new Error('status failed');
    });
    h.deps.readWork.mockRejectedValueOnce(new Error('database is locked'));
    h.matcher.start();
    await expect(h.matcher.idle()).resolves.toBeUndefined();
    expect(h.matcher.status()).toEqual({ state: 'paused' });
    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    await h.matcher.idle();
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1']);
    expect(h.matcher.status()).toEqual({ state: 'idle' });
  });

  it.each([
    ['a message with text', 'text of m1'],
    ['a message with no text', null],
  ] as const)('ends the run when the write of %s is dropped every time', async (_name, text) => {
    const h = harness();
    h.store.messages.push({ recordId: 'm1', text });
    h.deps.writeAnswers.mockImplementation(async () => ({ written: 0, matchesChanged: false }));
    h.matcher.start();
    await h.matcher.idle();
    expect(h.matcher.status()).toEqual({ state: 'idle' });
    expect(h.deps.writeAnswers).toHaveBeenCalledTimes(1);
    expect(h.deps.readText).toHaveBeenCalledTimes(1);
    expect(h.deps.decide).toHaveBeenCalledTimes(text === null ? 0 : 1);
    expect(h.deps.readWork).toHaveBeenCalledTimes(2);

    // The next run asks it again.
    h.matcher.notifyChange();
    await h.clock.advance(PRIORITY_MATCH_DEBOUNCE_MS);
    await h.matcher.idle();
    expect(h.deps.readText).toHaveBeenCalledTimes(2);
  });

  it('keeps the first retry delay when settingsChanged() comes during a pass that then pauses', async () => {
    const h = harness();
    h.addMessages('m1');
    let release: () => void = () => undefined;
    h.state.respond = () =>
      new Promise<DecisionResult>((resolve) => (release = () => resolve({ ok: false, reason: 'unavailable' })));
    h.matcher.start();
    await flush();
    h.matcher.settingsChanged();
    h.state.respond = () => ({ ok: false, reason: 'unavailable' });
    release();
    await h.matcher.idle();
    expect(h.asked).toHaveLength(2);
    const failedAt = h.asked.at(-1)!.at;
    await h.clock.advance(PRIORITY_RETRY_FIRST_MS);
    expect(h.asked).toHaveLength(3);
    expect(h.asked.at(-1)!.at - failedAt).toBe(PRIORITY_RETRY_FIRST_MS);
  });

  it('sets the pass before any callback runs, so a callback that starts a pass never gives two passes', async () => {
    const h = harness();
    h.addMessages('m2', 'm1');
    const releases: Array<() => void> = [];
    h.state.respond = (req) => new Promise<DecisionResult>((resolve) => releases.push(() => resolve(okAll(req))));
    h.state.enabled = 'off';
    // The first pass reports off; the callback turns matching on while that pass has not returned yet.
    h.deps.onStatus.mockImplementationOnce(() => {
      h.state.enabled = 'on';
      h.matcher.settingsChanged();
    });
    h.matcher.start();
    await flush();
    expect(h.deps.decide).toHaveBeenCalledTimes(1);
    h.matcher.settingsChanged();
    await flush();
    expect(h.deps.decide).toHaveBeenCalledTimes(1);
    while (releases.length) {
      releases.shift()!();
      await flush();
    }
    await h.matcher.idle();
    // The first m2 answer returns after settingsChanged(): it is dropped, and the next pass asks m2 again. The requests
    // stay one at a time.
    expect(h.asked.map((a) => a.recordId)).toEqual(['m2', 'm2', 'm1']);
  });

  // Value: protects=a late refusal from the provider that was replaced does not halt matching on the new provider;
  // fails_when=a result sent under old settings latches key-refused after settingsChanged(); why_new=unify-ai-provider
  // review finding B
  it('discards a result that the old provider returns after a provider change, and asks again', async () => {
    const h = harness();
    h.addMessages('m1');
    let release: () => void = () => undefined;
    h.state.respond = () =>
      new Promise<DecisionResult>((resolve) => (release = () => resolve({ ok: false, reason: 'key-refused' })));
    h.matcher.start();
    await flush();
    expect(h.asked).toHaveLength(1);

    // The provider changes while matching stays on; the request to the old provider is still open.
    h.state.provider = 'openai';
    h.matcher.settingsChanged();
    h.state.respond = (req) => okAll(req);
    release();
    await h.matcher.idle();

    expect(h.matcher.status()).toEqual({ state: 'idle' });
    expect(h.statuses).not.toContainEqual({ state: 'key-refused', provider: 'openai' });
    expect(h.asked.map((a) => a.recordId)).toEqual(['m1', 'm1']);
    expect(h.store.answers.size).toBe(2);
  });

  it.each(['stop', 'off'] as const)('ignores a late result that arrives after %s', async (how) => {
    const h = harness();
    h.addMessages('m1');
    let release: () => void = () => undefined;
    // Ignores its signal, as a fake that never aborts.
    h.state.respond = (req) => new Promise<DecisionResult>((resolve) => (release = () => resolve(okAll(req))));
    h.matcher.start();
    await flush();
    let stopped: Promise<void> | null = null;
    if (how === 'stop') stopped = h.matcher.stop();
    else {
      h.state.enabled = 'off';
      h.matcher.settingsChanged();
    }
    const statuses = h.statuses.length;
    release();
    await (stopped ?? h.matcher.idle());
    await h.clock.advance(PRIORITY_ANNOUNCE_MS);
    expect(h.deps.writeAnswers).not.toHaveBeenCalled();
    expect(h.deps.announce).not.toHaveBeenCalled();
    expect(h.statuses).toHaveLength(statuses);
  });
});
