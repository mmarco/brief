/**
 * Main's one priority matcher with its real dependencies (add-inbox-priorities D2, D3, D4).
 *
 *   enabled()     read fresh on each call. With rankedRoutes (main's composition): the switch, then for a cloud vendor
 *                 its consent and its own Settings-saved key, for Ollama a Matching model only (simplify-ai-provider-
 *                 settings D1, D3). Without it: priorityMatchingEnabled(the AI provider, THAT provider's key status,
 *                 llm.priorityMatching) (unify-ai-provider D5)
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
import { invalidatePriorityEvidence, writePriorityAnswers } from '../../db/inbox/priorityAnswers';
import { writeCachedPriorityRowSummaries } from '../../db/inbox/priorityRowSummaryCache';
import { writeWithoutHolding } from '../../db/writeRetry';
import type { MatchingGate } from '../../llm/matchingGate';
import { PriorityRowSummaryCoordinator, type SummaryRoute } from './priorityRowSummaryCoordinator';
import { llmapiDecide } from '../../llm/providers/llmapi';
import { openAiDecide } from '../../llm/decisions/openAiDecisions';
import { openRouterDecide } from '../../llm/decisions/openRouterDecisions';
import { decisionStateBudget, type DecisionClient } from '../../llm/decisions/types';
import {
  isLocalVendor,
  type AskBackendId,
  type AskModelList,
  type KeyedAskBackendId,
} from '../../shared/web/askBackends';
import { decisionProviderOf, type DecisionProviderId } from '../../shared/web/decisionProviders';
import type { OllamaCatalog } from '../../shared/web/ollama';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { AskKeyStatus } from '../askKeys';
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import type { ReaderPort } from '../workers/reader-protocol';
import { devFixtures } from '../devFixturePort';
import { priorityMatchingEnabled, type PriorityMatchingEnabled } from './priorityEnabled';
import { PRIORITY_RETRY_FIRST_MS, PRIORITY_RETRY_MAX_MS, PriorityMatcher } from './priorityMatcher';

import { ANTHROPIC_PRIORITY_MODELS } from '../../shared/web/types/settings';
import { MatchingFailure, RankedSession } from './rankedSession';
import type { LlmSettings, PriorityClassifierRoute } from '../../shared/web/types/settings';
import { matchingRoutes, type MatchingRoutes } from '../../shared/web/matchingRoutes';
import {
  priorityRankingFence,
  writeRankedPriorityAnswers,
  writeRankedRankingCache,
} from '../../db/inbox/priorityAnswers';

/** The stages the saved vendor runs (matchingRoutes) and the matching consent (simplify-ai-provider-settings D1, D8). */
export interface RankedRoutes extends MatchingRoutes {
  consent: boolean;
}

/**
 * The ranked routes of the saved vendor. `ollamaDefault` gives the newest installed Ollama model that can return
 * structured answers, or null; it is read only while Ollama is the vendor (D4).
 */
export function rankedRoutesOf(settings: LlmSettings, ollamaDefault: () => string | null): RankedRoutes {
  const routes = matchingRoutes(settings, isLocalVendor(settings.ask.backend) ? ollamaDefault() : null);
  return { ...routes, consent: settings.priorityMatchingConsent };
}

/**
 * How many matching requests a run keeps open. On Ollama one: the provider gate stops only new starts when Ask begins,
 * and requests already queued inside the user's Ollama would run before Ask (simplify-ai-provider-settings D3). A cloud
 * vendor keeps `windowCapacity` (16 while Priorities or Inbox is visible, else 4).
 */
export function matchingCapacity(provider: AskBackendId, windowCapacity: number): number {
  return isLocalVendor(provider) ? 1 : windowCapacity;
}

export interface PriorityRuntimeDeps {
  structuredModels?(): Promise<AskModelList>;
  /** The user's Ollama, read again: an Ollama route runs only on an installed model that can return structured answers. */
  ollamaCatalog?(): Promise<OllamaCatalog>;
  rankedRoutes?(): RankedRoutes;
  /** One cloud vendor's Settings-saved key for one request; an environment-only key gives undefined. */
  rankedKey?(provider: KeyedAskBackendId): string | undefined;
  rankedGate?(provider: PriorityClassifierRoute['provider']): MatchingGate;
  /** A cloud vendor's matching capacity (default 4); Ollama always gets 1 (matchingCapacity). */
  capacity?(): number;
  summaryRoute?(): SummaryRoute | null;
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
  summaries: PriorityRowSummaryCoordinator;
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
  const fixtureSummaries = fixture ? devFixtures()?.priorityRowSummaryFixture?.(deps.profileRoot) : null;

  const enabled = (): PriorityMatchingEnabled => {
    if (fixture) return deps.preference() ? 'on' : 'off';
    const routes = deps.rankedRoutes?.();
    if (routes) {
      if (!deps.preference()) return 'off';
      const { classifier } = routes;
      // Only Ollama has no classifier: no saved Matching model and no installed model to default to (D4).
      if (classifier === null) return 'unavailable';
      // Nothing leaves the Mac on Ollama: no key and no consent (inbox-priorities, "Ollama needs no consent").
      if (isLocalVendor(classifier.provider)) return 'on';
      if (!routes.consent) return 'off';
      // The shortlist runs on the same vendor, so the vendor's own saved key is the one key; no other key counts.
      return deps.rankedKey?.(classifier.provider) ? 'on' : 'no-key';
    }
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
  const summaries = new PriorityRowSummaryCoordinator({
    ...(!fixture && {
      readSaved: (items, modelKey) => background().read('cachedPriorityRowSummaries', items, modelKey),
      save: async (items, modelKey, current, preparedBodies) => {
        const db = writer();
        try {
          await writeWithoutHolding(db, () => {
            if (current() && db === writer()) writeCachedPriorityRowSummaries(db, items, modelKey, preparedBodies);
          });
        } catch (error) {
          // An unavailable cache must not suppress an already authorized provider result.
          log(`[priorities] saving row summaries failed: ${errorCode(error)}`);
        }
      },
    }),
    read: (request, generation, priorityId) =>
      background().read('priorityRowSummaryInputs', request, generation, priorityId),
    readCurrent: (request, priorityId) => background().read('currentPriorityRowSummaryInputs', request, priorityId),
    route: () => {
      if (stopped || enabled() !== 'on') return null;
      if (fixture)
        return fixtureSummaries
          ? {
              fingerprint: 'fixture',
              gate: deps.gateFor('openai'),
              generate: fixtureSummaries,
            }
          : null;
      return deps.summaryRoute?.() ?? null;
    },
  });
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

  let modelOffered = true;
  let checkedEvidenceScope: string | undefined;
  const createRankedSession = (wait: (ms: number, signal: AbortSignal) => Promise<void>) => {
    // The answer writer advances the same Inbox revision used to detect source and policy changes.
    // Advance this run's expected revision only inside its own successful write transaction.
    let originalFence = '',
      expectedFence = '';
    const currentRoutes = () => {
      const { shortlist, classifier } = deps.rankedRoutes!();
      if (classifier === null) throw new MatchingFailure('unavailable', deps.provider());
      return { shortlist, classifier };
    };
    return new RankedSession({
      routes: currentRoutes,
      options: (route) => {
        // A route of a vendor that is no longer selected gets no request: its run is over (D1, Review Focus 4).
        if (route.provider !== deps.provider()) throw new MatchingFailure('stale-corpus', route.provider);
        if (isLocalVendor(route.provider)) {
          if (enabled() !== 'on') throw new MatchingFailure('unavailable', route.provider);
          // Ollama takes no credentials (D3).
          return { provider: route.provider, model: route.model, apiKey: '', fetchImpl: deps.fetchImpl };
        }
        const apiKey = deps.rankedKey?.(route.provider);
        if (!apiKey || enabled() !== 'on') throw new MatchingFailure('key-refused', route.provider);
        return { provider: route.provider, model: route.model, apiKey, fetchImpl: deps.fetchImpl };
      },
      gate: (route) =>
        fixture ? { tryStartMatch: () => ({ ok: true }), providerWait: () => {} } : deps.rankedGate!(route.provider),
      capacity: () => matchingCapacity(deps.provider(), deps.capacity?.() ?? 4),
      fence: async () => {
        for (;;) {
          const atStart = expectedFence;
          const actual = await background().read('priorityRankingFence', clock.now());
          if (actual === expectedFence) return originalFence;
          if (atStart === expectedFence) return 'stale';
        }
      },
      classifierAvailable: async (route) => {
        if (fixture) return true;
        if (route.kind === 'chat') {
          if (route.provider === 'anthropic') return ANTHROPIC_PRIORITY_MODELS.some((m) => m.id === route.model);
          // Not running, too old, or the saved model no longer installed: matching waits (D4, D12).
          if (route.provider === 'ollama') {
            const catalog = await deps.ollamaCatalog?.();
            return catalog === undefined || catalog.matching.some((m) => m.name === route.model);
          }
          const list = await deps.structuredModels?.();
          return list?.status !== 'ok' || list.models.some((m) => m.id === route.model);
        }
        const provider = decisionProviderOf(route.provider);
        if (!provider) return false;
        const list = await deps.decisionModelList(provider);
        if (list.status !== 'ok') return true;
        const selected = list.models.find((m) => m.id === route.model);
        return selected?.contextTokens ? { contextTokens: selected.contextTokens } : !!selected;
      },
      corpus: async () => {
        const corpus = await background().read('priorityRankingCorpus', clock.now());
        originalFence = expectedFence = corpus.fence;
        return corpus;
      },
      inputs: (ids, budget) => background().read('priorityInputs', ids, clock.now(), budget ?? 8500),
      readRanking: (priorityId, key) => background().read('priorityRankingCache', priorityId, key),
      readDecisions: (items) => background().read('priorityDecisionCache', items),
      writeRanking: async (priorityId, key, scores, signal) => {
        const db = writer();
        await writeWithoutHolding(db, () => {
          if (signal.aborted || enabled() !== 'on') return;
          db.transaction(() => {
            if (priorityRankingFence(db, clock.now()) !== expectedFence)
              throw new MatchingFailure('stale-corpus', deps.provider());
            writeRankedRankingCache(db, priorityId, key, scores);
          }).immediate();
        });
      },
      write: async (answers, input, signal, cache) => {
        const db = writer();
        return writeWithoutHolding(db, () => {
          if (signal.aborted || enabled() !== 'on') return false;
          const now = clock.now();
          const changed = db
            .transaction(() => {
              if (priorityRankingFence(db, now) !== expectedFence)
                throw new MatchingFailure('stale-corpus', deps.provider());
              return writeRankedPriorityAnswers(db, answers, now, input, cache);
            })
            .immediate();
          if (changed) expectedFence = priorityRankingFence(db, now);
          return changed;
        });
      },
      wait,
      fixture,
    });
  };
  const matcher = new PriorityMatcher({
    ...(deps.rankedRoutes ? { rankedSession: createRankedSession } : {}),
    stateBudget: async (questions) => {
      const provider = decisionProviderOf(deps.provider());
      modelOffered = true;
      if (!provider || fixture) return decisionStateBudget('llmapi', questions);
      const model = deps.decisionModel(provider);
      const list = await deps.decisionModelList(provider);
      const selected = list.status === 'ok' ? list.models.find((m) => m.id === model) : undefined;
      modelOffered = list.status !== 'ok' || !!selected;
      return decisionStateBudget(provider, questions, selected?.contextTokens);
    },
    refreshEvidence: async (now, signal) => {
      let after = '';
      let removed = false;
      let firstScope: string | undefined;
      do {
        const page = await background().read('priorityEvidencePage', now, after, checkedEvidenceScope);
        firstScope ??= page.scope;
        if (signal.aborted) break;
        if (page.changes.length) {
          const db = writer();
          const result = await writeWithoutHolding(db, () => invalidatePriorityEvidence(db, page, clock.now()));
          if (result.stale) {
            now = clock.now();
            continue;
          }
          removed ||= result.removed;
        }
        if (page.next === null) {
          checkedEvidenceScope = firstScope;
          break;
        }
        after = page.next;
      } while (!signal.aborted);
      return removed;
    },
    clock,
    gate,
    provider: deps.provider,
    enabled,
    decide: async (request, signal) => {
      if (fixture) return fixture.decide(request, signal);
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
      if (signal.aborted || !modelOffered || enabled() !== 'on') return { ok: false, reason: 'unavailable' };
      const client = DECISION_CLIENTS[provider];
      return client({ apiKey, model, fetchImpl: deps.fetchImpl }, request, signal);
    },
    readWork: async (now, limit) => background().read('missingPriorityWork', now, limit),
    countWork: async (now) => background().read('countPriorityWork', now),
    readText: async (recordId, now, budget) => background().read('preparePriorityInput', recordId, now, budget ?? 0),
    writeAnswers: async (answers, _now, evidence) => {
      const db = writer();
      return writeWithoutHolding(db, () => writePriorityAnswers(db, answers, clock.now(), evidence));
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
    summaries,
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
      summaries.clear();
      if (stopped) return Promise.resolve();
      matcher.settingsChanged();
      return mirror();
    },
    async stop() {
      summaries.clear();
      stopped = true;
      cancelMirrorRetry();
      await matcher.stop();
      await mirroring;
    },
  };
}
