/**
 * Main's composition of the priority matcher (add-inbox-priorities D2, D3, task 4.4): the switch and the saved key
 * decide whether matching is on, main mirrors that into the profile, reads run on the reader, answers go through
 * main's write path and the request goes to llmapi.ai only with a key read at call time. The database is an owned
 * in-memory profile, the reader answers in-process and `fetch` is a fake: nothing leaves the test. The fixture gate
 * (task 4.6, D13) is read through the dev fixture port that main installs in a dev build only.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setDefaultLevels } from '../../db/contacts/contactGroups';
import { writePriorityAnswers } from '../../db/inbox/priorityAnswers';
import type { SummaryRoute } from './priorityRowSummaryCoordinator';
import { addPriority, priorityState, setPriorityMatchingOn } from '../../db/inbox/priorities';
import { createLlmapiLimiter } from '../../llm/llmapiLimiter';
import { createProviderGate } from '../../llm/matchingGate';
import type { AskBackendId, AskModelList, KeyedAskBackendId } from '../../shared/web/askBackends';
import { decisionModelOf, type DecisionProviderId } from '../../shared/web/decisionProviders';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import { DEFAULT_LLM_SETTINGS, DEFAULT_SHORTLIST_MODEL, type LlmSettings } from '../../shared/web/types/settings';
import type { AskKeyStatus } from '../askKeys';
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import { installDevFixtures } from '../devFixturePort';
import { createDevFixtures } from '../devFixtures';
import { inProcessReader } from '../ipc/testing/reader';
import type { ReaderPort } from '../workers/reader-protocol';
import {
  createPriorityRuntime,
  matchingCapacity,
  rankedRoutesOf,
  type PriorityRuntime,
  type RankedRoutes,
} from './priorityRuntime';

/** main's write path, as it is, except that a test can make the next writes fail as a busy database does. */
const writeFailures = vi.hoisted(() => ({ left: 0, calls: 0 }));
vi.mock('../../db/writeRetry', async (orig) => {
  const actual = await orig<typeof import('../../db/writeRetry')>();
  return {
    ...actual,
    writeWithoutHolding: <T>(db: Db, fn: () => T): Promise<T> => {
      writeFailures.calls++;
      if (writeFailures.left > 0) {
        writeFailures.left--;
        return Promise.reject(Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }));
      }
      return actual.writeWithoutHolding(db, fn);
    },
  };
});

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12);
const ME = 'me@example.test';
const PRIORITY = 'Ship the "release" today';

/** A clock that moves only when a test advances it; the matcher's first pass starts at once without it. */
class ManualClock implements SchedulerClock {
  t = NOW;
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
}
/** Lets every promise chain that does not wait on the clock run to its end. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Harness {
  db: Db;
  /** The AI provider (`llm.ask.backend`). */
  provider: AskBackendId;
  /** The LLM API key's status and key. */
  keyStatus: AskKeyStatus;
  preference: boolean;
  ranked: boolean;
  /** The vendor's derived stages and consent, when `ranked`. */
  routes: RankedRoutes;
  /** The Settings-saved key of each cloud vendor, as `rankedKey` reads it; missing when absent. */
  rankedKeys: Partial<Record<KeyedAskBackendId, string>>;
  /** Every vendor whose key `rankedKey` was asked for. */
  rankedKeyAsks: string[];
  apiKey: string | undefined;
  /** The OpenRouter and OpenAI keys; missing when absent. */
  otherKeys: Partial<Record<'openrouter' | 'openai', { status: AskKeyStatus; key: string | undefined }>>;
  decisionModels: Partial<Record<DecisionProviderId, string | null>>;
  /** The decision model list of each provider, as Settings reads it; missing: the list cannot be read. */
  modelLists: Partial<Record<DecisionProviderId, AskModelList>>;
  reader: ReaderPort | undefined;
  fetch: ReturnType<typeof vi.fn>;
  statuses: PriorityMatchingStatus[];
  announced: number;
  logs: string[];
  clock: ManualClock;
  /** The app's profile directory (`userData`); the fixture file must be inside it. */
  profileRoot: string;
  runtime: PriorityRuntime;
}

let h: Harness;

/** A decision answer: the same probability for every question it was asked, in the provider's own shape. */
function answer(init: RequestInit | undefined, p: number): Response {
  const body = JSON.parse(String(init?.body)) as { questions: Record<string, unknown> | Array<{ name: string }> };
  if (Array.isArray(body.questions)) {
    const answers = body.questions.map((q) => ({ type: 'predicate', name: q.name, probability: p }));
    return new Response(JSON.stringify({ answers, usage: { input_tokens: 12 } }), { status: 200 });
  }
  const answers = Object.fromEntries(Object.keys(body.questions).map((id) => [id, { noul: p }]));
  return new Response(JSON.stringify({ answers, usage: { input_tokens: 12 } }), { status: 200 });
}

beforeEach(() => {
  writeFailures.left = 0;
  writeFailures.calls = 0;
  const db = open(':memory:');
  // A sender with no Contact is By priority, so the fixture message is featured and not muted.
  setDefaultLevels(db, { unknown: 'usual' }, 0);
  const partial = {
    db,
    provider: 'llmapi' as AskBackendId,
    keyStatus: 'saved' as AskKeyStatus,
    preference: true,
    ranked: false,
    routes: {
      shortlist: { provider: 'openrouter', model: DEFAULT_SHORTLIST_MODEL },
      classifier: { provider: 'openrouter', kind: 'chat', model: 'test-chat' },
      consent: true,
    } as RankedRoutes,
    rankedKeys: { openrouter: 'test-key' } as Harness['rankedKeys'],
    rankedKeyAsks: [] as string[],
    apiKey: 'saved-key' as string | undefined,
    otherKeys: {} as Harness['otherKeys'],
    decisionModels: {} as Harness['decisionModels'],
    modelLists: {} as Harness['modelLists'],
    reader: undefined as ReaderPort | undefined,
    fetch: vi.fn(async (_url: string, init?: RequestInit) => answer(init, 0.9)),
    statuses: [] as PriorityMatchingStatus[],
    announced: 0,
    logs: [] as string[],
    clock: new ManualClock(),
    profileRoot: '/nonexistent-brief-profile',
  };
  partial.reader = inProcessReader(() => db);
  h = { ...partial, runtime: undefined as unknown as PriorityRuntime };
  h.runtime = compose();
});

/** Main's composition over the harness, with the dev fixture port as it is installed at the call. */
function compose(summaryRoute?: () => SummaryRoute): PriorityRuntime {
  const gates = {
    llmapi: createLlmapiLimiter({ now: () => NOW }),
    openrouter: createProviderGate({ now: () => h.clock.now() }),
    openai: createProviderGate({ now: () => h.clock.now() }),
  };
  const runtime = createPriorityRuntime({
    ...(summaryRoute && { summaryRoute }),
    ...(h.ranked
      ? {
          rankedRoutes: () => h.routes,
          rankedKey: (provider: KeyedAskBackendId) => {
            h.rankedKeyAsks.push(provider);
            return h.rankedKeys[provider];
          },
          rankedGate: () => createProviderGate({ now: () => h.clock.now() }),
        }
      : {}),
    db: () => h.db,
    reader: () => h.reader,
    provider: () => h.provider,
    keyStatus: (provider) => (provider === 'llmapi' ? h.keyStatus : (h.otherKeys[provider]?.status ?? 'missing')),
    preference: () => h.preference,
    apiKey: (provider) => (provider === 'llmapi' ? h.apiKey : h.otherKeys[provider]?.key),
    decisionModel: (provider) => decisionModelOf(provider, h.decisionModels),
    decisionModelList: async (provider) => h.modelLists[provider] ?? { status: 'unavailable' },
    gateFor: (provider) => gates[provider],
    clock: h.clock,
    fetchImpl: ((url: string, init?: RequestInit) => h.fetch(url, init)) as typeof fetch,
    log: (line) => h.logs.push(line),
    profileRoot: h.profileRoot,
  });
  runtime.onStatus((status) => h.statuses.push(status));
  runtime.onAnnounce(() => h.announced++);
  return runtime;
}

afterEach(async () => {
  await h.runtime.stop();
  h.db.close();
});

/** One featured Gmail message to the user from another person, a day old, with `body` as its text when given. */
function message(key = 'one', body?: string): string {
  return seedRecord(h.db, 'gmail', key, {
    accountKey: ME,
    edit: (p) => {
      if (p.source !== 'gmail') return;
      if (body !== undefined) p.body = body;
      p.timestamp = NOW - DAY;
      p.sentAt = NOW - DAY;
      p.receivedAt = NOW - DAY;
      p.participants = [
        { role: 'sender', kind: 'email', value: 'person@example.test' },
        { role: 'to', kind: 'email', value: ME },
      ];
    },
  }).id;
}

const answerRows = (): Array<{ record_id: string; probability: number }> =>
  h.db.prepare('SELECT record_id,probability FROM inbox_priority_answers').all() as Array<{
    record_id: string;
    probability: number;
  }>;

describe('createPriorityRuntime', () => {
  it('returns wording saved by the previous runtime with the first Inbox page', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      await h.runtime.stop();
      const generate = vi.fn<SummaryRoute['generate']>(
        async () => new Map([[0, { summary: 'Review the budget.', compact: 'Review budget.' }]]),
      );
      const gate = createProviderGate({ now: () => NOW });
      const route = () => ({ fingerprint: 'test-summary-model', generate, gate });
      h.runtime = compose(route);
      setPriorityMatchingOn(h.db, true);
      const priority = addPriority(h.db, 1, PRIORITY, NOW - DAY);
      const id = message('durable-summary', 'Please review the budget. '.repeat(8));
      writePriorityAnswers(
        h.db,
        [{ recordId: id, priorityId: priority.id, textUpdatedAt: priority.textUpdatedAt, probability: 1 }],
        NOW,
      );
      const request = { mode: 'prioritized', bucket: 'attention', limit: 25 } as const;
      const first = await h.reader!.read('listInboxConversations', request, h.runtime.summaries.modelKey()!);
      expect(first.rows.map((row) => row.targetId)).toContain(id);
      const wording = await h.runtime.summaries.summarize(request, first.generation, priority.id, []);
      expect(wording).toMatchObject([{ id, summary: 'Review the budget.', compact: 'Review budget.' }]);
      await h.runtime.stop();
      h.runtime = compose(route);
      const fresh = await h.reader!.read('listInboxConversations', request, h.runtime.summaries.modelKey()!);
      expect(fresh.cachedSummaries).toEqual(wording);
      expect(await h.runtime.summaries.summarize(request, fresh.generation, priority.id, [])).toEqual(wording);
      expect(generate).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });
  it('reuses ranked decisions and rankings from the profile after a runtime restart', async () => {
    h.ranked = true;
    h.provider = 'openrouter';
    await h.runtime.stop();
    h.runtime = compose();
    addPriority(h.db, 1, PRIORITY, NOW - DAY);
    const id = message('ranked-restart');
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/rerank')) return Response.json({ results: [{ index: 0, relevance_score: 0.9 }] });
      const request = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
      const payload = JSON.parse(request.messages[1]!.content) as { targets: { id: string }[] };
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                coveredTargetIds: payload.targets.map((target) => target.id),
                pairs: [{ targetId: payload.targets[0]!.id, priorityId: '1', score: 0.9 }],
              }),
            },
          },
        ],
      });
    });
    await h.runtime.start();
    await h.runtime.matcher.idle();
    expect(h.fetch).toHaveBeenCalledTimes(2);
    expect(answerRows()).toEqual([{ record_id: id, probability: 0.9 }]);
    const firstAnsweredAt = h.db
      .prepare('SELECT answered_at FROM inbox_priority_answers WHERE record_id=?')
      .pluck()
      .get(id);
    await h.runtime.stop();
    h.fetch.mockClear();
    h.runtime = compose();
    await h.runtime.start();
    await h.runtime.matcher.idle();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.db.prepare('SELECT answered_at FROM inbox_priority_answers WHERE record_id=?').pluck().get(id)).toBe(
      firstAnsweredAt,
    );
  });
  it('mirrors on at start, then matches through the reader, llmapi.ai and the write path', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(priorityState(h.db).matchingOn).toBe(true);
    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.llmapi.ai/v1/systemone');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer saved-key');
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);
    expect(h.runtime.status()).toEqual({ state: 'idle' });
    expect(h.statuses).toContainEqual({ state: 'matching', done: 0, total: 1 });
    expect(h.announced).toBeGreaterThan(0);
    // No log line holds the message, the priority or the key.
    const text = h.fetch.mock.calls.length ? JSON.parse(String((h.fetch.mock.calls[0]![1] as RequestInit).body)) : {};
    for (const line of h.logs) {
      expect(line).not.toContain('release');
      expect(line).not.toContain('saved-key');
      expect(line).not.toContain(String(text.state));
    }
  });

  it('sends nothing when the key is only in the environment, and mirrors off', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();
    h.keyStatus = 'environment';
    h.apiKey = 'environment-key';

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(h.runtime.status()).toEqual({ state: 'no-key' });
  });

  it('makes no request when the key is gone at call time, and reports the key refused', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();
    h.apiKey = undefined;

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'key-refused', provider: 'llmapi' });
    expect(answerRows()).toEqual([]);
  });

  it('mirrors each key save, key removal and switch change, and tells the matcher each time', async () => {
    h.keyStatus = 'missing';
    h.apiKey = undefined;
    await h.runtime.start();
    expect(priorityState(h.db).matchingOn).toBe(false);
    const settingsChanged = vi.spyOn(h.runtime.matcher, 'settingsChanged');

    // The key is saved.
    h.keyStatus = 'saved';
    h.apiKey = 'saved-key';
    await h.runtime.settingsChanged();
    expect(priorityState(h.db).matchingOn).toBe(true);
    expect(settingsChanged).toHaveBeenCalledTimes(1);

    // The switch is turned off.
    h.preference = false;
    await h.runtime.settingsChanged();
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(h.runtime.status()).toEqual({ state: 'off' });
    expect(settingsChanged).toHaveBeenCalledTimes(2);

    // The switch is on again, then the key is removed.
    h.preference = true;
    await h.runtime.settingsChanged();
    expect(priorityState(h.db).matchingOn).toBe(true);
    h.keyStatus = 'missing';
    h.apiKey = undefined;
    await h.runtime.settingsChanged();
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(h.runtime.status()).toEqual({ state: 'no-key' });
    expect(settingsChanged).toHaveBeenCalledTimes(4);
  });

  it('announces a mirror that changes the value, and not one that keeps it', async () => {
    await h.runtime.start();
    const afterStart = h.announced;
    expect(afterStart).toBe(1);
    await h.runtime.settingsChanged();
    expect(h.announced).toBe(afterStart);
    h.preference = false;
    await h.runtime.settingsChanged();
    expect(h.announced).toBe(afterStart + 1);
  });

  it('pauses with a code and no text when the reader is not there', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();
    h.reader = undefined;

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'paused' });
    expect(h.logs).toContain('[priorities] matching paused: reader-unavailable');
  });

  it('calls nothing after stop', async () => {
    await h.runtime.start();
    await h.runtime.stop();
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();
    h.runtime.matcher.notifyChange();
    await h.runtime.settingsChanged();
    await h.runtime.matcher.idle();
    expect(h.fetch).not.toHaveBeenCalled();
  });
});

// unify-ai-provider D4, D5: matching follows the one AI provider, with that provider's key and decision model.
describe('createPriorityRuntime on the AI provider', () => {
  it('routes OpenRouter to its decisions client with the OpenRouter key and the saved decision model', async () => {
    h.provider = 'openrouter';
    h.otherKeys.openrouter = { status: 'saved', key: 'openrouter-saved-key' };
    h.decisionModels.openrouter = 'google/gemini-decision-1';
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/alpha/decisions');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer openrouter-saved-key');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'google/gemini-decision-1' });
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);
  });

  it('routes OpenAI to its decisions client with gpt-6-luna by default', async () => {
    h.provider = 'openai';
    h.otherKeys.openai = { status: 'saved', key: 'openai-saved-key' };
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    const [url, init] = h.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/decisions');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer openai-saved-key');
    expect(JSON.parse(String(init.body))).toMatchObject({ model: 'gpt-6-luna', questions: [{ type: 'predicate' }] });
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);
  });

  it('stops requests and reports unavailable when the provider changes to Anthropic, and keeps the answers', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message('one');
    await h.runtime.start();
    await h.runtime.matcher.idle();
    expect(h.fetch).toHaveBeenCalledTimes(1);

    h.provider = 'anthropic';
    await h.runtime.settingsChanged();
    message('two');
    h.runtime.matcher.notifyChange();
    await h.clock.advance(10_000);
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.runtime.status()).toEqual({ state: 'unavailable', provider: 'anthropic' });
    expect(h.statuses).toContainEqual({ state: 'unavailable', provider: 'anthropic' });
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(answerRows()).toHaveLength(1);
  });

  it('does not start on a saved LLM API key while OpenAI is the provider', async () => {
    h.provider = 'openai';
    h.otherKeys.openai = { status: 'environment', key: 'openai-environment-key' };
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.keyStatus).toBe('saved');
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'no-key' });
    expect(priorityState(h.db).matchingOn).toBe(false);
  });
});

// unify-ai-provider, inbox-priorities "The decision model comes from the AI provider": a decision model that the
// provider's list does not hold gets no text; a list that cannot be read does not stop matching.
describe('createPriorityRuntime and the decision model list', () => {
  const list = (...ids: string[]): AskModelList => ({
    status: 'ok',
    models: ids.map((id) => ({ id, name: id, family: 'GPT', deprecated: false })),
  });

  // Value: protects=an OpenAI account without gpt-6-luna gets no message text, and the backlog is not sent again on
  // each run; fails_when=the runtime sends without checking the list; why_new=unify-ai-provider review finding A
  it('sends nothing and pauses when the OpenAI account does not hold gpt-6-luna', async () => {
    h.provider = 'openai';
    h.otherKeys.openai = { status: 'saved', key: 'openai-saved-key' };
    h.modelLists.openai = list();
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message('one');
    message('two');

    await h.runtime.start();
    await h.runtime.matcher.idle();
    expect(h.runtime.status()).toEqual({ state: 'paused' });

    // The retries and a new run send nothing either.
    h.runtime.matcher.notifyChange();
    await h.clock.advance(60_000);
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'paused' });
    expect(answerRows()).toEqual([]);
  });

  // Value: protects=a saved decision model that the provider later drops gets no text; fails_when=only OpenAI is
  // checked; why_new=unify-ai-provider review finding A
  it('sends nothing when the saved OpenRouter decision model is no longer in its list', async () => {
    h.provider = 'openrouter';
    h.otherKeys.openrouter = { status: 'saved', key: 'openrouter-saved-key' };
    h.decisionModels.openrouter = 'google/gemini-decision-1';
    h.modelLists.openrouter = list('~typesafe/jev-latest');
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'paused' });
  });

  it('sends the request when the list holds the decision model', async () => {
    h.provider = 'openai';
    h.otherKeys.openai = { status: 'saved', key: 'openai-saved-key' };
    h.modelLists.openai = list('gpt-6-luna');
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);
  });

  // Value: protects=spec scenario "Model list unavailable": matching continues with the saved or default model;
  // fails_when=an unreadable list pauses matching; why_new=unify-ai-provider review finding A
  it('sends the request when the list cannot be read', async () => {
    h.provider = 'openai';
    h.otherKeys.openai = { status: 'saved', key: 'openai-saved-key' };
    h.modelLists.openai = { status: 'unavailable' };
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message();

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);
  });
});

describe('createPriorityRuntime, review fix round 1', () => {
  it('writes the mirror again after a failed write, first after 5 s, then doubling', async () => {
    // A profile left "on" by an earlier session; the key is gone now.
    h.db.prepare('UPDATE inbox_priority_state SET matching_on=1 WHERE id=1').run();
    h.keyStatus = 'missing';
    h.apiKey = undefined;
    writeFailures.left = 3;

    await h.runtime.start();
    expect(priorityState(h.db).matchingOn).toBe(true);
    expect(h.logs).toContain('[priorities] mirror failed: SQLITE_BUSY');

    await h.clock.advance(4999);
    expect(writeFailures.calls).toBe(1);
    await h.clock.advance(1);
    expect(writeFailures.calls).toBe(2);
    await h.clock.advance(9999);
    expect(writeFailures.calls).toBe(2);
    await h.clock.advance(1);
    expect(writeFailures.calls).toBe(3);
    expect(priorityState(h.db).matchingOn).toBe(true);
    await h.clock.advance(20_000);
    expect(writeFailures.calls).toBe(4);
    // The retry writes the current value, which is off.
    expect(priorityState(h.db).matchingOn).toBe(false);
    await h.clock.advance(600_000);
    expect(writeFailures.calls).toBe(4);
  });

  it('caps the retry delay at 300 s', async () => {
    writeFailures.left = 7;
    await h.runtime.start();
    // Failures at 0, 5, 15, 35, 75, 155 and 315 s (the last wait capped at 160 s would be 320 s).
    await h.clock.advance(315_000);
    expect(writeFailures.calls).toBe(7);
    await h.clock.advance(299_999);
    expect(writeFailures.calls).toBe(7);
    await h.clock.advance(1);
    expect(writeFailures.calls).toBe(8);
    expect(priorityState(h.db).matchingOn).toBe(true);
  });

  it('re-reads the on state on a retry, and a later good mirror cancels the retry', async () => {
    writeFailures.left = 1;
    await h.runtime.start();
    expect(priorityState(h.db).matchingOn).toBe(false);
    // The switch goes off while the retry waits; the next good mirror writes it and nothing more is written.
    h.preference = false;
    await h.runtime.settingsChanged();
    expect(writeFailures.calls).toBe(2);
    expect(priorityState(h.db).matchingOn).toBe(false);
    await h.clock.advance(600_000);
    expect(writeFailures.calls).toBe(2);
  });

  it('a retry writes the value of its own time, not the value that failed', async () => {
    writeFailures.left = 1;
    await h.runtime.start();
    expect(priorityState(h.db).matchingOn).toBe(false);
    h.preference = false;
    await h.clock.advance(5000);
    expect(writeFailures.calls).toBe(2);
    expect(priorityState(h.db).matchingOn).toBe(false);
    h.db.prepare('UPDATE inbox_priority_state SET matching_on=1 WHERE id=1').run();
    await h.clock.advance(600_000);
    // No retry is left: the value set by hand stays.
    expect(priorityState(h.db).matchingOn).toBe(true);
  });

  it('stop cancels a pending retry', async () => {
    writeFailures.left = 1;
    await h.runtime.start();
    await h.runtime.stop();
    await h.clock.advance(600_000);
    expect(writeFailures.calls).toBe(1);
    expect(priorityState(h.db).matchingOn).toBe(false);
  });

  it('sends no further request when the key status leaves saved during a pass, even with a key in the environment', async () => {
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message('one');
    message('two');
    h.fetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      // The saved key is removed while the pass runs; the environment still holds one.
      h.keyStatus = 'environment';
      h.apiKey = 'environment-key';
      return answer(init, 0.9);
    });

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.runtime.status()).toEqual({ state: 'key-refused', provider: 'llmapi' });
  });

  it('logs only the class or code of an error whose message holds text', async () => {
    const secret = 'Ship the "release" today';
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    message();
    h.reader = {
      read: () => Promise.reject(new Error(secret)),
    } as ReaderPort;

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.logs).toContain('[priorities] matching paused: Error');
    for (const line of h.logs) expect(line).not.toContain(secret);

    // A failed request: the error never reaches a log line either.
    h.reader = inProcessReader(() => h.db);
    h.fetch.mockImplementation(async () => {
      throw new TypeError(secret);
    });
    await h.runtime.settingsChanged();
    await h.runtime.matcher.idle();
    expect(h.fetch).toHaveBeenCalled();
    expect(h.runtime.status()).toEqual({ state: 'paused' });
    expect(h.logs.length).toBeGreaterThan(0);
    for (const line of h.logs) expect(line).not.toContain(secret);
  });
});

describe('BRIEF_PRIORITY_MATCH_FIXTURE (task 4.6, D13)', () => {
  const VARIABLE = 'BRIEF_PRIORITY_MATCH_FIXTURE';
  let dir: string;

  /** A directory outside the profile, for the files the gate must refuse. */
  let outside: string;

  beforeEach(() => {
    // The fixture files live in the profile: the harness runs on `dir` as its profile directory.
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-priority-fixture-')));
    outside = realpathSync(mkdtempSync(join(tmpdir(), 'brief-priority-outside-')));
    h.profileRoot = dir;
  });

  afterEach(() => {
    installDevFixtures(null);
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  /** Writes `content` as the fixture file and returns its absolute path. */
  function fixtureFile(content: unknown, raw = false): string {
    const path = join(dir, 'answers.json');
    writeFileSync(path, raw ? String(content) : JSON.stringify(content));
    return path;
  }

  /** Replaces the harness runtime with one composed now, under the dev fixture port as installed. */
  async function recompose(): Promise<void> {
    await h.runtime.stop();
    h.runtime = compose();
  }

  const answersBy = (recordId: string): Record<string, number> =>
    Object.fromEntries(
      (
        h.db
          .prepare('SELECT priority_id,probability FROM inbox_priority_answers WHERE record_id=?')
          .all(recordId) as Array<{ priority_id: string; probability: number }>
      ).map((r) => [r.priority_id, r.probability]),
    );

  // Value: protects=a packaged build never swaps the llmapi.ai call for scripted answers; fails_when=the variable is
  // read without the dev fixture port that main installs in a dev build only; why_new=D13 "refused outside tests"
  it('without the dev fixture port, ignores the variable and decide is the llmapi call', async () => {
    vi.stubEnv(VARIABLE, fixtureFile([{ contains: 'budget', answers: { [PRIORITY]: 0.1 } }]));
    // A packaged main installs no fixtures (runtime.ts composeMain), whatever the environment holds.
    installDevFixtures(null);
    await recompose();
    addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const recordId = message('one', 'The budget review is on Friday');

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.fetch.mock.calls[0]![0]).toBe('https://api.llmapi.ai/v1/systemone');
    expect(answerRows()).toEqual([{ record_id: recordId, probability: 0.9 }]);

    // With no saved key, matching stays off: the variable does not stand in for the key.
    h.keyStatus = 'missing';
    await h.runtime.settingsChanged();
    await h.runtime.matcher.idle();
    expect(h.runtime.status()).toEqual({ state: 'no-key' });
    expect(priorityState(h.db).matchingOn).toBe(false);

    // A broken file is not even read without the port.
    vi.stubEnv(VARIABLE, join(dir, 'missing.json'));
    expect(() => compose()).not.toThrow();
  });

  // Value: protects=Electron specs exercise matching with no key and no network; fails_when=the gate asks llmapi.ai,
  // needs a key, picks a later entry, matches case-insensitively or invents an answer for an absent priority;
  // why_new=D13 fixture gate
  it('in a dev build, answers from the first matching entry, else 0, with no key and no request', async () => {
    h.keyStatus = 'missing';
    h.apiKey = undefined;
    // The switch alone turns it on, whatever the provider (unify-ai-provider D5).
    h.provider = 'anthropic';
    const first = addPriority(h.db, 1, PRIORITY, NOW - 2 * DAY);
    const second = addPriority(h.db, 2, 'Hire a designer', NOW - 2 * DAY);
    const path = fixtureFile([
      { contains: 'budget', answers: { [PRIORITY]: 0.8 } },
      { contains: 'budget review', answers: { [PRIORITY]: 0.1, 'Hire a designer': 0.7 } },
      { contains: 'designer', answers: { 'Hire a designer': 0.95 } },
    ]);
    installDevFixtures(createDevFixtures({ [VARIABLE]: path }));
    await recompose();
    const budget = message('budget', 'The budget review is on Friday');
    const designer = message('designer', 'A designer replied to the post');
    const shouting = message('shouting', 'THE BUDGET REVIEW');
    const lunch = message('lunch', 'Lunch on Thursday?');

    await h.runtime.start();
    await h.runtime.matcher.idle();

    expect(h.fetch).not.toHaveBeenCalled();
    expect(priorityState(h.db).matchingOn).toBe(true);
    expect(h.runtime.status()).toEqual({ state: 'idle' });
    expect(answersBy(budget)).toEqual({ [first.id]: 0.8, [second.id]: 0 });
    expect(answersBy(designer)).toEqual({ [first.id]: 0, [second.id]: 0.95 });
    expect(answersBy(shouting)).toEqual({ [first.id]: 0, [second.id]: 0 });
    expect(answersBy(lunch)).toEqual({ [first.id]: 0, [second.id]: 0 });

    // The switch still turns matching off under the gate.
    h.preference = false;
    await h.runtime.settingsChanged();
    await h.runtime.matcher.idle();
    expect(h.runtime.status()).toEqual({ state: 'off' });
    expect(priorityState(h.db).matchingOn).toBe(false);
  });

  // Value: protects=a spec with a bad fixture fails at start instead of matching nothing; fails_when=a missing,
  // non-JSON or misshapen file is accepted or its content reaches the error; why_new=D13 fixture gate
  it.each([
    ['a missing file', () => join(dir, 'missing.json')],
    ['a relative path', () => 'answers.json'],
    ['a file that is not JSON', () => fixtureFile('secret-text {', true)],
    ['an object instead of a list', () => fixtureFile({ contains: 'secret-text', answers: {} })],
    ['an entry with no contains', () => fixtureFile([{ answers: { 'secret-text': 1 } }])],
    ['an entry whose answers are not numbers', () => fixtureFile([{ contains: 'x', answers: { 'secret-text': '1' } }])],
    ['an entry whose answers are a list', () => fixtureFile([{ contains: 'secret-text', answers: [1] }])],
  ])('in a dev build, refuses %s at composition, naming only the variable', async (_name, file) => {
    installDevFixtures(createDevFixtures({ [VARIABLE]: file() }));
    let error: unknown;
    try {
      compose();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/^BRIEF_PRIORITY_MATCH_FIXTURE /);
    expect((error as Error).message).not.toContain('secret-text');
  });

  /** The error that composing the runtime throws, or undefined. */
  function composeError(): Error | undefined {
    try {
      compose();
      return undefined;
    } catch (e) {
      return e as Error;
    }
  }
  const OUTSIDE_PROFILE = 'BRIEF_PRIORITY_MATCH_FIXTURE must name a file inside the profile directory';

  // Value: protects=a fixture file in the test profile, also in a folder of it, turns the gate on; fails_when=the
  // profile check refuses a file inside the profile; why_new=task 5.7 review Important 3
  it('in a dev build, accepts a file inside the profile directory, also in a folder of it', async () => {
    mkdirSync(join(dir, 'fixtures'));
    const path = join(dir, 'fixtures', 'answers.json');
    writeFileSync(path, '[]');
    installDevFixtures(createDevFixtures({ [VARIABLE]: path }));
    expect(composeError()).toBeUndefined();
    h.keyStatus = 'missing';
    await recompose();
    await h.runtime.start();
    await h.runtime.matcher.idle();
    expect(h.runtime.status()).toEqual({ state: 'idle' });
    expect(priorityState(h.db).matchingOn).toBe(true);
  });

  // Value: protects=a fixture variable exported in a shell never writes scripted answers into a profile it was not made
  // for (npm run dev on the real profile); fails_when=a file outside the profile is accepted, or the refusal falls back
  // to llmapi.ai or shows the file's content; why_new=task 5.7 review Important 3
  it('in a dev build, refuses a file outside the profile directory at composition', () => {
    const path = join(outside, 'answers.json');
    writeFileSync(path, JSON.stringify([{ contains: 'secret-text', answers: {} }]));
    installDevFixtures(createDevFixtures({ [VARIABLE]: path }));
    const error = composeError();
    expect(error?.message).toBe(OUTSIDE_PROFILE);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  // Value: protects=a link in the profile cannot carry the gate to a file outside it; fails_when=the check compares the
  // path as written instead of its resolved location; why_new=task 5.7 review Important 3
  it('in a dev build, refuses a link in the profile directory that points outside it', () => {
    const target = join(outside, 'answers.json');
    writeFileSync(target, JSON.stringify([{ contains: 'secret-text', answers: {} }]));
    // A directory junction exercises the same resolved-path check on unprivileged Windows.
    const linkedDir = join(dir, 'elsewhere');
    symlinkSync(outside, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
    const link = join(linkedDir, 'answers.json');
    installDevFixtures(createDevFixtures({ [VARIABLE]: link }));
    expect(composeError()?.message).toBe(OUTSIDE_PROFILE);
  });

  // Value: protects=a path that climbs out of the profile with `..` is refused; fails_when=the check tests the prefix
  // of the path as written; why_new=task 5.7 review Important 3
  it('in a dev build, refuses a path that leaves the profile directory with ..', () => {
    writeFileSync(join(outside, 'answers.json'), '[]');
    const path = join(dir, '..', basename(outside), 'answers.json');
    installDevFixtures(createDevFixtures({ [VARIABLE]: path }));
    expect(composeError()?.message).toBe(OUTSIDE_PROFILE);
  });
});

// simplify-ai-provider-settings D1, D3 (task 2.1): matching follows the one saved vendor. A cloud vendor needs its own
// Settings-saved key and consent; Ollama needs neither, only a Matching model.
describe('matching routes follow the selected vendor', () => {
  const vendor = (backend: AskBackendId, patch: Partial<LlmSettings> = {}): LlmSettings => ({
    ...DEFAULT_LLM_SETTINGS,
    ...patch,
    ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
  });
  async function startOn(settings: LlmSettings, ollamaDefault: string | null = null): Promise<void> {
    await h.runtime.stop();
    h.ranked = true;
    h.provider = settings.ask.backend;
    h.routes = rankedRoutesOf(settings, () => ollamaDefault);
    h.runtime = compose();
    await h.runtime.start();
    await h.runtime.matcher.idle();
  }

  it('cloud vendor needs its one saved key', async () => {
    // A version 23 user: Claude was the Ask vendor without a key, while matching ran on OpenRouter (Review Focus 1).
    h.rankedKeys = { openrouter: 'openrouter-key' };
    addPriority(h.db, 1, PRIORITY, NOW - DAY);
    message();
    await startOn(vendor('anthropic'));
    expect(h.runtime.status()).toEqual({ state: 'no-key' });
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(h.rankedKeyAsks).toContain('anthropic');
    expect(h.rankedKeyAsks).not.toContain('openrouter');
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('a cloud vendor without consent is off, and its key is not read', async () => {
    h.rankedKeys = { openai: 'openai-key' };
    await startOn(vendor('openai', { priorityMatchingConsent: false }));
    expect(h.runtime.status()).toEqual({ state: 'off' });
    expect(priorityState(h.db).matchingOn).toBe(false);
  });

  it('ollama needs no key and no consent', async () => {
    h.rankedKeys = {};
    await startOn(
      vendor('ollama', {
        priorityMatchingConsent: false,
        matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, ollama: 'qwen3:14b' },
      }),
    );
    expect(h.routes.classifier).toEqual({ provider: 'ollama', kind: 'chat', model: 'qwen3:14b' });
    expect(h.routes.shortlist).toBeNull();
    expect(priorityState(h.db).matchingOn).toBe(true);
    expect(h.runtime.status()).toEqual({ state: 'idle' });
    expect(h.rankedKeyAsks).toEqual([]);
  });

  it('ollama with no saved model uses the newest installed one', async () => {
    h.rankedKeys = {};
    await startOn(vendor('ollama'), 'gemma3:4b');
    expect(h.routes.classifier).toEqual({ provider: 'ollama', kind: 'chat', model: 'gemma3:4b' });
    expect(priorityState(h.db).matchingOn).toBe(true);
  });

  it('ollama without a model', async () => {
    h.rankedKeys = {};
    await startOn(vendor('ollama'), null);
    expect(h.runtime.status()).toEqual({ state: 'unavailable', provider: 'ollama' });
    expect(priorityState(h.db).matchingOn).toBe(false);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('the switch off stops matching on every vendor', async () => {
    h.preference = false;
    await startOn(vendor('ollama'), 'gemma3:4b');
    expect(h.runtime.status()).toEqual({ state: 'off' });
  });
});

// Task 2.4, Review Focus 4: a vendor switch while a matching request is open on the old vendor.
describe('a vendor switch during a matching run', () => {
  it('late answer from old vendor is ignored', async () => {
    await h.runtime.stop();
    // OpenRouter with a structured chat Matching model: one request decides the conversation, so a late answer
    // would be committed as it is unless the switch ends the run.
    const openRouter: LlmSettings = {
      ...DEFAULT_LLM_SETTINGS,
      matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, openrouter: { id: 'test-chat', kind: 'chat' } },
    };
    h.ranked = true;
    h.provider = 'openrouter';
    h.routes = rankedRoutesOf(openRouter, () => null);
    h.rankedKeys = { openrouter: 'openrouter-key', llmapi: 'llmapi-key' };
    h.runtime = compose();
    addPriority(h.db, 1, PRIORITY, NOW - DAY);
    const id = message('switch');
    const urls: string[] = [];
    let release: () => void = () => {};
    let held: Promise<void> | undefined;
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      urls.push(url);
      if (url.endsWith('/rerank')) return Response.json({ results: [{ index: 0, relevance_score: 0.9 }] });
      if (url.startsWith('https://openrouter.ai/')) {
        held = new Promise<void>((resolve) => (release = resolve));
        await held;
        const request = JSON.parse(String(init?.body)) as { messages: { content: string }[] };
        const payload = JSON.parse(request.messages[1]!.content) as { targets: { id: string }[] };
        return Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: {
                content: JSON.stringify({
                  coveredTargetIds: payload.targets.map((target) => target.id),
                  pairs: [{ targetId: payload.targets[0]!.id, priorityId: '1', score: 0.9 }],
                }),
              },
            },
          ],
        });
      }
      return answer(init, 0.2);
    });
    await h.runtime.start();
    await vi.waitFor(() => expect(held).toBeDefined());
    const before = urls.length;

    // The user selects LLM API; the old classifier answers 0.9 after the switch.
    h.provider = 'llmapi';
    h.routes = rankedRoutesOf({ ...openRouter, ask: { ...openRouter.ask, backend: 'llmapi' } }, () => null);
    const changed = h.runtime.settingsChanged();
    release();
    await changed;
    await h.clock.advance(60_000);
    await h.runtime.matcher.idle();

    const after = urls.slice(before);
    expect(after.length).toBeGreaterThan(0);
    expect(after.some((url) => url.startsWith('https://openrouter.ai/'))).toBe(false);
    expect(answerRows()).toEqual([{ record_id: id, probability: 0.2 }]);
  });
});

// Value: protects=simplify-ai-provider-settings D3 "Ask comes first on Ollama"; fails_when=matching on the user's Ollama
// keeps more than one request open, so an Ask that starts during matching waits behind queued matching requests inside
// Ollama (the provider gate stops only new starts); seam=matchingCapacity, the capacity the ranked session dispatches with
describe('matching capacity per vendor', () => {
  it('ollama keeps at most one matching request open, so an ask has at most one ahead of it', () => {
    expect(matchingCapacity('ollama', 16)).toBe(1);
    expect(matchingCapacity('ollama', 4)).toBe(1);
  });

  it('a cloud vendor keeps the capacity of the open windows', () => {
    for (const vendor of ['openrouter', 'anthropic', 'openai', 'llmapi'] as const) {
      expect(matchingCapacity(vendor, 16)).toBe(16);
      expect(matchingCapacity(vendor, 4)).toBe(4);
    }
  });
});
