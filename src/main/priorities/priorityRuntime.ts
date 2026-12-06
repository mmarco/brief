/**
 * Main's one priority matcher with its real dependencies (add-inbox-priorities D2, D3, D4).
 *
 *   enabled()     priorityMatchingEnabled(the AI provider, THAT provider's key status, llm.priorityMatching), read fresh
 *                 on each call (unify-ai-provider D5)
 *   decide        the decision client of the provider at call time (llmapi.ai, OpenRouter or OpenAI), with that
 *                 provider's key and decision model read at call time; no saved key then: key-refused, no request;
 *                 a decision model that the provider's cached list does not hold: unavailable (paused), no request
 *   gate          the matching gate of the provider at call time (src/llm/matchingGate.ts)
 *   reads         missingPriorityWork, countPriorityWork, priorityMatchText on the background reader lane
 *   writeAnswers  writePriorityAnswers through main's write path (writeWithoutHolding)
 *   mirror        setPriorityMatchingOn(enabled() === 'on') through the same write path, at start before the
 *                 matcher starts and again on each settingsChanged(); a mirror that changes the value announces,
 *                 because the readers' attention SQL reads it. A failed write (a busy profile) is tried again on
 *                 the clock, after 5 s and then doubling up to 5 min, with the value of that time; a later good
 *                 mirror and stop() cancel the retry
 *
 * Under BRIEF_PRIORITY_MATCH_FIXTURE in a dev build (D13, the dev fixture port), decide answers from the fixture file
 * and enabled() is the switch alone, whatever the provider; the gate, the reads, the writes and the announce stay as
 * they are.
 *
 * Status and announce fan out to the listeners that later tasks register (IPC events). No log line holds message
 * text, priority text or the key: a failure is logged as a code only.
 */
import type { Db } from '../../db/index';
import { priorityState, setPriorityMatchingOn } from '../../db/inbox/priorities';
import { writePriorityAnswers } from '../../db/inbox/priorityAnswers';
import { writeWithoutHolding } from '../../db/writeRetry';
import type { MatchingGate } from '../../llm/matchingGate';
import { llmapiDecide } from '../../llm/providers/llmapi';
import { openAiDecide } from '../../llm/decisions/openAiDecisions';
import { openRouterDecide } from '../../llm/decisions/openRouterDecisions';
import type { DecisionClient } from '../../llm/decisions/types';
import type { AskBackendId, AskModelList } from '../../shared/web/askBackends';
import { decisionProviderOf, type DecisionProviderId } from '../../shared/web/decisionProviders';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { AskKeyStatus } from '../askKeys';
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import type { ReaderPort } from '../workers/reader-protocol';
import { devFixtures } from '../devFixturePort';
import { priorityMatchingEnabled, type PriorityMatchingEnabled } from './priorityEnabled';
import { PRIORITY_RETRY_FIRST_MS, PRIORITY_RETRY_MAX_MS, PriorityMatcher } from './priorityMatcher';

export interface PriorityRuntimeDeps {
  /** Main's write connection, or undefined before boot and after quit. */
  db(): Db | undefined;
  /** The reader's background lane, or undefined while the reader is not there. */
  reader(): ReaderPort | undefined;
  /** The one AI provider (`llm.ask.backend`, unify-ai-provider D1). */
  provider(): AskBackendId;
  /** The key status of one decision provider (`keyStatus()[provider]`). */
  keyStatus(provider: DecisionProviderId): AskKeyStatus;
  /** The switch, `llm.priorityMatching`. */
  preference(): boolean;
  /** One decision provider's key for one request (`resolveRouterEnv()`): a saved key wins over the environment. */
  apiKey(provider: DecisionProviderId): string | undefined;
  /** The decision model of one provider: the saved one, or its default. */
  decisionModel(provider: DecisionProviderId): string;
  /**
   * The decision model list of one provider, from the same cached readers as Settings' list (getDecisionModels). A list
   * that does not hold the decision model stops the request; a list that cannot be read does not.
   */
  decisionModelList(provider: DecisionProviderId): Promise<AskModelList>;
  /** The matching gate of one provider; the llmapi.ai limiter for LLM API, shared with Ask. */
  gateFor(provider: DecisionProviderId): MatchingGate;
  clock?: SchedulerClock;
  /** Tests only: a fake `fetch`, so nothing leaves the process. */
  fetchImpl?: typeof fetch;
  /** The profile directory the app runs on (`userData`): a BRIEF_PRIORITY_MATCH_FIXTURE file must be inside it. */
  profileRoot: string;
  log?(line: string): void;
}

export interface PriorityRuntime {
  matcher: PriorityMatcher;
  /** Boot: mirrors the on state, then starts the matcher. */
  start(): Promise<void>;
  status(): PriorityMatchingStatus;
  onStatus(listener: (status: PriorityMatchingStatus) => void): () => void;
  onAnnounce(listener: () => void): () => void;
  /**
   * A key was saved, replaced or removed, or the provider, a decision model or the switch changed: the matcher hears at
   * once, and the returned promise settles when the mirror is written. It never rejects.
   */
  settingsChanged(): Promise<void>;
  /** Quit: stops the matcher and waits for a mirror in flight. */
  stop(): Promise<void>;
}

/** The decision client of each provider that has decision models (unify-ai-provider D4). */
const DECISION_CLIENTS: Record<DecisionProviderId, DecisionClient> = {
  llmapi: llmapiDecide,
  openrouter: openRouterDecide,
  openai: openAiDecide,
};

const systemClock: SchedulerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** A short code for a log line: a db or reader code, or the error's name. Never a message that could hold text. */
function errorCode(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  const message = error instanceof Error ? error.message : '';
  if (/^[a-z][a-z0-9-]{2,63}$/.test(message)) return message;
  return error instanceof Error ? error.name : 'error';
}

export function createPriorityRuntime(deps: PriorityRuntimeDeps): PriorityRuntime {
  const log = deps.log ?? ((line: string) => console.log(line));
  const statusListeners = new Set<(status: PriorityMatchingStatus) => void>();
  const announceListeners = new Set<() => void>();
  let stopped = false;
  /** The last mirror asked for, settled either way. */
  let mirroring: Promise<void> = Promise.resolve();
  const clock = deps.clock ?? systemClock;
  /** The timer of the next mirror after a failed write, and the wait before it. */
  let mirrorRetry: unknown = null;
  let mirrorRetryMs = PRIORITY_RETRY_FIRST_MS;
  const cancelMirrorRetry = (): void => {
    if (mirrorRetry !== null) clock.clearTimeout(mirrorRetry);
    mirrorRetry = null;
  };

  // BRIEF_PRIORITY_MATCH_FIXTURE (D13), read once here through the dev fixture port, which main installs in a dev build
  // only: scripted answers in place of the provider, and the switch alone turns matching on, with no key and whatever
  // the provider. A bad file, or a file outside this profile, throws.
  const fixture = devFixtures()?.priorityMatchFixture?.(deps.profileRoot) ?? null;

  const enabled = (): PriorityMatchingEnabled => {
    if (fixture) return deps.preference() ? 'on' : 'off';
    const provider = deps.provider();
    const decisionProvider = decisionProviderOf(provider);
    return priorityMatchingEnabled({
      provider,
      keyStatus: decisionProvider === null ? null : deps.keyStatus(decisionProvider),
      preference: deps.preference(),
    });
  };

  // The gate of the provider at each call: a provider change takes effect on the next request.
  const gate: MatchingGate = {
    tryStartMatch: () => {
      const provider = decisionProviderOf(deps.provider());
      return fixture || provider === null ? { ok: true } : deps.gateFor(provider).tryStartMatch();
    },
    providerWait: (ms) => {
      const provider = decisionProviderOf(deps.provider());
      if (!fixture && provider !== null) deps.gateFor(provider).providerWait(ms);
    },
  };

  const background = (): ReaderPort => {
    const port = deps.reader();
    if (!port) throw new Error('reader-unavailable');
    return port;
  };
  const writer = (): Db => {
    const db = deps.db();
    if (!db) throw new Error('db-unavailable');
    return db;
  };

  const announce = (): void => {
    for (const listener of announceListeners) {
      try {
        listener();
      } catch (error) {
        log(`[priorities] announce listener failed: ${errorCode(error)}`);
      }
    }
  };

  const matcher = new PriorityMatcher({
    clock,
    gate,
    provider: deps.provider,
    enabled,
    decide: async (request, signal) => {
      if (fixture) return fixture.decide(request);
      // The provider changed to one without decisions during a pass: nothing is sent, and the next pass reports it.
      const provider = decisionProviderOf(deps.provider());
      if (provider === null) return { ok: false, reason: 'unavailable' };
      // Only a key saved in Settings may carry a matching request, also in the middle of a pass: a key that is only in
      // the environment is never read here, nor the key of another provider.
      if (deps.keyStatus(provider) !== 'saved') return { ok: false, reason: 'key-refused' };
      const apiKey = deps.apiKey(provider);
      if (!apiKey) return { ok: false, reason: 'key-refused' };
      // A decision model that the provider's list does not hold (an OpenAI account without gpt-6-luna, a model the
      // provider dropped) gets no text: matching pauses instead of sending each message to a request that fails. A list
      // that cannot be read does not stop the request (inbox-priorities, "Model list unavailable").
      const model = deps.decisionModel(provider);
      const offered = await deps.decisionModelList(provider);
      // The matcher drops the answer of an aborted pass.
      if (signal.aborted) return { ok: false, reason: 'unavailable' };
      if (offered.status === 'ok' && !offered.models.some((m) => m.id === model)) {
        return { ok: false, reason: 'unavailable' };
      }
      const client = DECISION_CLIENTS[provider];
      return client({ apiKey, model, fetchImpl: deps.fetchImpl }, request, signal);
    },
    readWork: async (now, limit) => background().read('missingPriorityWork', now, limit),
    countWork: async (now) => background().read('countPriorityWork', now),
    readText: async (recordId, now) => background().read('priorityMatchText', recordId, now),
    writeAnswers: async (answers, now) => {
      const db = writer();
      return writeWithoutHolding(db, () => writePriorityAnswers(db, answers, now));
    },
    onStatus: (status) => {
      for (const listener of statusListeners) {
        try {
          listener(status);
        } catch (error) {
          log(`[priorities] status listener failed: ${errorCode(error)}`);
        }
      }
    },
    announce,
    onError: (error) => log(`[priorities] matching paused: ${errorCode(error)}`),
  });

  /**
   * Writes "matching is on" for the readers. Mirrors run in the order asked, and each reads the on state at its own
   * turn, before its write, so the last mirror always writes the current value.
   */
  function mirror(): Promise<void> {
    const next = mirroring.then(async () => {
      if (stopped) return;
      const db = deps.db();
      if (!db) return;
      try {
        const on = enabled() === 'on';
        const changed = await writeWithoutHolding(db, () => {
          const before = priorityState(db).matchingOn;
          setPriorityMatchingOn(db, on);
          return before !== on;
        });
        cancelMirrorRetry();
        mirrorRetryMs = PRIORITY_RETRY_FIRST_MS;
        if (changed) announce();
      } catch (error) {
        log(`[priorities] mirror failed: ${errorCode(error)}`);
        armMirrorRetry();
      }
    });
    mirroring = next;
    return next;
  }

  /** After a failed write: the profile may still say "on" while matching is off, so the mirror is tried again. */
  function armMirrorRetry(): void {
    if (stopped) return;
    cancelMirrorRetry();
    const delay = mirrorRetryMs;
    mirrorRetryMs = Math.min(mirrorRetryMs * 2, PRIORITY_RETRY_MAX_MS);
    mirrorRetry = clock.setTimeout(() => {
      mirrorRetry = null;
      void mirror();
    }, delay);
  }

  return {
    matcher,
    async start() {
      if (stopped) return;
      await mirror();
      if (stopped) return;
      matcher.start();
    },
    status: () => matcher.status(),
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onAnnounce(listener) {
      announceListeners.add(listener);
      return () => announceListeners.delete(listener);
    },
    settingsChanged() {
      if (stopped) return Promise.resolve();
      matcher.settingsChanged();
      return mirror();
    },
    async stop() {
      stopped = true;
      cancelMirrorRetry();
      await matcher.stop();
      await mirroring;
    },
  };
}
