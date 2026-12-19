/**
 * Main owns the matching lifecycle and coalesces source changes, retries and Inbox invalidations.
 * A ranked session owns one in-memory shortlist. Settings changes cancel its in-flight requests.
 * The serial decision path supports callers that inject only the original per-message dependencies.
 */
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import type { PriorityAnswer, PriorityEvidence, PriorityMatchText, PriorityWork } from '../../db/inbox/priorityAnswers';
import type { DecisionRequest, DecisionResult } from '../../llm/decisions/types';
import type { MatchingGate } from '../../llm/matchingGate';
import type { AskBackendId } from '../../shared/web/askBackends';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { PriorityMatchingEnabled } from './priorityEnabled';

import { MatchingFailure, type RankedSession } from './rankedSession';

export const PRIORITY_MATCH_DEBOUNCE_MS = 2000;
export const PRIORITY_MATCH_BATCH = 10;
export const PRIORITY_ANNOUNCE_MS = 5000;
/** The wait before the first retry after a failure; each further failure doubles it up to PRIORITY_RETRY_MAX_MS. */
export const PRIORITY_RETRY_FIRST_MS = 5000;
export const PRIORITY_RETRY_MAX_MS = 300_000;
/** The provider wait when a rate-limited answer gives no Retry-After. */
export const PRIORITY_RATE_LIMIT_DEFAULT_MS = 60_000;

export interface PriorityMatcherDeps {
  clock: SchedulerClock;
  rankedSession?(wait: (ms: number, signal: AbortSignal) => Promise<void>): RankedSession;
  /** The matching gate of the current provider, asked before each request. */
  gate: MatchingGate;
  /** The AI provider, named in the `unavailable` status. */
  provider(): AskBackendId;
  enabled(): PriorityMatchingEnabled;
  decide(request: DecisionRequest, signal: AbortSignal): Promise<DecisionResult>;
  readWork(now: number, limit: number): Promise<PriorityWork[]>;
  countWork(now: number): Promise<{ missing: number; total: number }>;
  /** The message read at send time: `ineligible` when it may no longer be sent, `empty` when it has no text. */
  stateBudget?(questions: Record<string, string>): Promise<number>;
  refreshEvidence?(now: number, signal: AbortSignal): Promise<boolean>;
  readText(recordId: string, now: number, budget?: number): Promise<PriorityMatchText>;
  writeAnswers(
    answers: PriorityAnswer[],
    now: number,
    evidence?: PriorityEvidence,
  ): Promise<{ written: number; matchesChanged: boolean }>;
  onStatus(status: PriorityMatchingStatus): void;
  announce(): void;
  /** A dependency threw. The matcher pauses and retries; this only reports the error. */
  onError?(error: unknown): void;
}

/** How a pass ended: no work left, a failure that waits for a retry, or a stop (off, key refused, aborted). */
type PassEnd = 'done' | 'paused' | 'halted';

const sameStatus = (a: PriorityMatchingStatus, b: PriorityMatchingStatus): boolean =>
  a.state === b.state &&
  ((a.state !== 'matching' && a.state !== 'ranking') ||
    ((b.state === 'matching' || b.state === 'ranking') && a.done === b.done && a.total === b.total)) &&
  (a.state !== 'key-refused' || (b.state === 'key-refused' && a.provider === b.provider)) &&
  (a.state !== 'unavailable' || (b.state === 'unavailable' && a.provider === b.provider));

export class PriorityMatcher {
  private readonly clock: SchedulerClock;
  private ranked: RankedSession | undefined;
  private current: PriorityMatchingStatus = { state: 'idle' };
  /** True before start() and after stop(): no dependency is called. */
  private stopped = true;
  private pass: Promise<void> | null = null;
  private controller: AbortController | null = null;
  /** The timer of the next pass (debounce or retry). */
  private timer: unknown = null;
  /** A pass must follow the running one: at once, or after the debounce. */
  private rerun: 'now' | 'debounce' | null = null;
  /** The next pass starts a new run and clears `skipped`. */
  private newRun = false;
  /** Messages that this run does not ask again (unreadable, a partial answer, no priorities, a dropped write). */
  private readonly skipped = new Set<string>();
  private keyRefused = false;
  private sourceRevision = 0;
  private evidenceRefresh: Promise<void> | null = null;
  private evidenceController: AbortController | null = null;
  private evidenceDirty = false;
  /** The settings a request is sent under; settingsChanged() moves it on, so a later result is discarded. */
  private generation = 0;
  private paused = false;
  private retryDelayMs = PRIORITY_RETRY_FIRST_MS;
  private counts = { missing: 0, total: 0 };
  private lastAnnounceAt: number | null = null;
  private announceTimer: unknown = null;

  constructor(private readonly deps: PriorityMatcherDeps) {
    this.clock = deps.clock;
  }

  /** At launch: a first pass at once. */
  start(): void {
    this.stopped = false;
    this.ranked = undefined;
    this.newRun = true;
    this.disarm();
    if (this.pass) this.rerun = 'now';
    else this.launch();
  }

  /** A priorities write or a source change: one pass after the debounce; calls coalesce. */
  notifyChange(): void {
    if (this.stopped) return;
    this.sourceRevision++;
    if (this.deps.rankedSession) this.controller?.abort();
    // Local suppression must continue even while a provider request or key refusal holds the queue.
    if (this.pass || this.keyRefused) void this.refreshEvidence().catch((error: unknown) => this.reportError(error));
    if (this.keyRefused) return;
    this.newRun = true;
    if (this.pass) {
      this.rerun ??= 'debounce';
      return;
    }
    if (this.timer !== null) return;
    this.arm(PRIORITY_MATCH_DEBOUNCE_MS);
  }

  /**
   * A key, the provider, a decision model or the switch changed: anything but on aborts the in-flight request; on
   * starts a pass at once.
   */
  settingsChanged(): void {
    if (this.stopped) return;
    this.generation++;
    this.ranked = undefined;
    if (this.deps.rankedSession) this.controller?.abort();
    this.keyRefused = false;
    this.paused = false;
    this.retryDelayMs = PRIORITY_RETRY_FIRST_MS;
    this.newRun = true;
    this.disarm();
    let enabled: PriorityMatchingEnabled;
    try {
      enabled = this.deps.enabled();
    } catch (error) {
      // The pass reads it again and pauses on the same failure.
      this.reportError(error);
      enabled = 'on';
    }
    if (enabled !== 'on') {
      this.rerun = null;
      this.controller?.abort();
      this.setStatus(this.notOnStatus(enabled));
      return;
    }
    // A ranking status belongs to the run that reported it. The next run reports its own, and a vendor with no
    // Shortlist model never ranks (simplify-ai-provider-settings D2), so the old text must not wait for it.
    if (this.current.state === 'ranking' || this.current.state === 'ranking-limit') this.setStatus({ state: 'idle' });
    if (this.pass) this.rerun = 'now';
    else this.launch();
  }

  status(): PriorityMatchingStatus {
    return this.current;
  }

  /** Resolves when no pass is running and none is due to start at once (tests and quit). A timed pass does not hold it. */
  async idle(): Promise<void> {
    while (this.pass) await this.pass;
  }

  private refreshEvidence(): Promise<void> {
    const refresh = this.deps.refreshEvidence;
    if (!refresh) return Promise.resolve();
    this.evidenceDirty = true;
    if (!this.evidenceRefresh) {
      const controller = new AbortController();
      this.evidenceController = controller;
      this.evidenceRefresh = Promise.resolve()
        .then(async () => {
          while (this.evidenceDirty && !controller.signal.aborted) {
            this.evidenceDirty = false;
            const removed = await refresh(this.clock.now(), controller.signal);
            if (removed && !controller.signal.aborted) this.requestAnnounce();
          }
        })
        .finally(() => {
          this.evidenceRefresh = null;
          this.evidenceController = null;
        });
    }
    return this.evidenceRefresh;
  }

  /** Quit: aborts the in-flight request and clears every timer. Nothing is called again until start(). */
  async stop(): Promise<void> {
    this.stopped = true;
    this.rerun = null;
    this.disarm();
    if (this.announceTimer !== null) this.clock.clearTimeout(this.announceTimer);
    this.announceTimer = null;
    this.controller?.abort();
    this.evidenceController?.abort();
    await Promise.allSettled([this.idle(), this.evidenceRefresh]);
  }

  // ─── internals ──────────────────────────────────────────────────────────────────────────────────────────────

  private launch(): void {
    if (this.stopped || this.pass) return;
    const controller = new AbortController();
    this.controller = controller;
    // The pass starts on a microtask, so `this.pass` is set before any dependency of this pass is called.
    this.pass = Promise.resolve()
      .then(() => this.runPass(controller.signal))
      .catch((error: unknown): PassEnd => {
        this.reportError(error);
        return controller.signal.aborted ? 'halted' : 'paused';
      })
      .then((end) => {
        this.pass = null;
        this.controller = null;
        try {
          this.afterPass(end);
        } catch (error) {
          this.reportError(error);
        }
      });
  }

  private afterPass(end: PassEnd): void {
    if (this.stopped) return;
    const rerun = this.rerun;
    this.rerun = null;
    if (end === 'paused') {
      // settingsChanged() during the pass asks again at once and keeps the first retry delay.
      if (rerun === 'now') {
        this.launch();
        return;
      }
      // A follow-up from notifyChange() waits for the retry; newRun stays set, so that pass starts a new run.
      this.arm(this.retryDelayMs);
      this.retryDelayMs = Math.min(this.retryDelayMs * 2, PRIORITY_RETRY_MAX_MS);
      return;
    }
    if (rerun === 'now') this.launch();
    else if (rerun === 'debounce' && (end === 'done' || this.deps.rankedSession)) this.arm(PRIORITY_MATCH_DEBOUNCE_MS);
  }

  private arm(delayMs: number): void {
    this.disarm();
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      if (this.pass) this.rerun ??= 'now';
      else this.launch();
    }, delayMs);
  }

  private disarm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private async runPass(signal: AbortSignal): Promise<PassEnd> {
    if (signal.aborted) return 'halted';
    try {
      const enabled = this.deps.enabled();
      if (enabled !== 'on') {
        this.setStatus(this.notOnStatus(enabled));
        return 'halted';
      }
      if (this.keyRefused) {
        this.setStatus({ state: 'key-refused', provider: this.deps.provider() });
        return 'halted';
      }
      if (this.newRun) {
        this.newRun = false;
        this.skipped.clear();
        const previous = this.ranked;
        this.ranked = this.deps.rankedSession?.((ms, s) => this.sleep(ms, s));
        if (previous) this.ranked?.reuseIfUnchanged(previous);
        try {
          await this.refreshEvidence();
        } catch (error) {
          this.newRun = true;
          throw error;
        }
        if (signal.aborted) return 'halted';
      }
      if (this.ranked) {
        await this.ranked.run(
          signal,
          (s) => {
            if (!signal.aborted) this.setStatus(s);
          },
          () => this.requestAnnounce(),
        );
        signal.throwIfAborted();
        this.paused = false;
        this.retryDelayMs = PRIORITY_RETRY_FIRST_MS;
        this.setStatus({ state: 'idle' });
        return 'done';
      }
      this.counts = await this.deps.countWork(this.clock.now());
      if (signal.aborted) return 'halted';
      if (!this.paused && this.counts.missing > 0) this.setStatus(this.matchingStatus());

      for (;;) {
        // Skipped messages stay missing and come first again, so the read reaches past them.
        const work = await this.deps.readWork(this.clock.now(), PRIORITY_MATCH_BATCH + this.skipped.size);
        if (signal.aborted) return 'halted';
        const todo = work.filter((item) => !this.skipped.has(item.recordId)).slice(0, PRIORITY_MATCH_BATCH);
        if (!todo.length) break;

        let failure: 'key-refused' | 'paused' | 'stale' | null = null;
        for (const item of todo) {
          if (!item.priorities.length) {
            this.skipped.add(item.recordId);
            continue;
          }
          const decision = await this.ask(item, signal);
          if (decision === null) return 'halted';
          if (decision === 'stale') {
            // The settings changed while the request was open: its result belongs to the old settings and is
            // dropped. settingsChanged() has asked for the next pass, which asks this message again.
            failure = 'stale';
            break;
          }
          if (decision === 'ineligible') {
            // The message may no longer be sent (a Never, a deletion, an account that is going away): nothing is
            // sent or written, and this run does not read it again.
            this.skipped.add(item.recordId);
            continue;
          }
          const answers: PriorityAnswer[] = [];
          if ('empty' in decision) {
            // Nothing to ask: a 0 for each priority, so the message is not asked again on every pass.
            for (const p of item.priorities)
              answers.push({
                recordId: item.recordId,
                priorityId: p.id,
                textUpdatedAt: p.textUpdatedAt,
                probability: 0,
              });
          } else if (decision.ok) {
            this.recovered();
            for (const p of item.priorities) {
              const probability = Object.hasOwn(decision.answers, p.id) ? decision.answers[p.id] : undefined;
              if (probability === undefined) this.skipped.add(item.recordId);
              else
                answers.push({
                  recordId: item.recordId,
                  priorityId: p.id,
                  textUpdatedAt: p.textUpdatedAt,
                  probability,
                });
            }
          } else if (decision.reason === 'unreadable') {
            this.skipped.add(item.recordId);
            continue;
          } else {
            failure = decision.reason === 'key-refused' ? 'key-refused' : 'paused';
            break;
          }
          if (!answers.length) continue;
          const result = await this.deps.writeAnswers(answers, this.clock.now(), decision.evidence);
          if (signal.aborted) return 'halted';
          // A dropped answer leaves its message missing; not asking the batch again in this run avoids a loop.
          if (result.written < answers.length) for (const a of answers) this.skipped.add(a.recordId);
          if (result.matchesChanged) this.requestAnnounce();
          if (result.written === item.priorities.length) {
            this.counts.missing = Math.max(0, this.counts.missing - 1);
            if (!this.paused) this.setStatus(this.matchingStatus());
          }
        }
        if (failure === 'stale') return 'halted';
        if (failure === 'key-refused') {
          this.keyRefused = true;
          this.setStatus({ state: 'key-refused', provider: this.deps.provider() });
          return 'halted';
        }
        if (failure === 'paused') {
          this.pause();
          return 'paused';
        }
        this.counts = await this.deps.countWork(this.clock.now());
        if (signal.aborted) return 'halted';
        if (!this.paused) this.setStatus(this.matchingStatus());
      }

      this.paused = false;
      this.retryDelayMs = PRIORITY_RETRY_FIRST_MS;
      this.setStatus({ state: 'idle' });
      return 'done';
    } catch (error) {
      // An abort is rethrown by decide when stop() or settingsChanged() ends the pass: not an error.
      if (signal.aborted) return 'halted';
      if (error instanceof MatchingFailure) {
        if (error.reason === 'stale-corpus') this.newRun = true;
        if (error.reason === 'key-refused') {
          this.keyRefused = true;
          this.setStatus({ state: 'key-refused', provider: error.provider });
          return 'halted';
        }
        if (error.reason === 'unsupported-corpus') {
          this.setStatus({ state: 'ranking-limit' });
          return 'halted';
        }
      }
      this.reportError(error);
      this.pause();
      return 'paused';
    }
  }

  /**
   * Asks for one message once the gate allows a start. The message is read only then, directly before the request,
   * so a change during the wait is seen: `ineligible` or `empty` sends nothing. A rate-limited answer holds the gate
   * and reads and asks the same message again. `stale` when settingsChanged() came while the request was open (the
   * result belongs to the old provider, key or model). Null when the pass was aborted.
   */
  private async ask(
    item: PriorityWork,
    signal: AbortSignal,
  ): Promise<((DecisionResult | { empty: true }) & { evidence?: PriorityEvidence }) | 'ineligible' | 'stale' | null> {
    const generation = this.generation;
    const questions = Object.fromEntries(item.priorities.map((p) => [p.id, p.text]));
    for (;;) {
      const start = this.deps.gate.tryStartMatch();
      if (!start.ok) {
        await this.sleep(start.waitMs, signal);
        if (signal.aborted) return null;
        continue;
      }
      if (generation !== this.generation) return 'stale';
      const budget = await this.deps.stateBudget?.(questions);
      if (signal.aborted || generation !== this.generation) return 'stale';
      let read: PriorityMatchText;
      let revision: number;
      do {
        revision = this.sourceRevision;
        read = await this.deps.readText(item.recordId, this.clock.now(), budget);
      } while (revision !== this.sourceRevision && generation === this.generation && !signal.aborted);
      if (signal.aborted) return null;
      if (generation !== this.generation) return 'stale';
      if (read.kind === 'ineligible') return 'ineligible';
      const stamp = read.evidence ? { evidence: read.evidence } : {};
      if (read.kind === 'empty') return { empty: true, ...stamp };
      const grounded = read.evidence?.turns.length ? { grounded: true } : {};
      const decision = await this.deps.decide({ state: read.text, questions, ...grounded }, signal);
      if (signal.aborted) return null;
      if (generation !== this.generation) return 'stale';
      if (!decision.ok && decision.reason === 'rate-limited') {
        this.deps.gate.providerWait(decision.retryAfterMs ?? PRIORITY_RATE_LIMIT_DEFAULT_MS);
        continue;
      }
      return { ...decision, ...stamp };
    }
  }

  /** Resolves after `ms` on the injected clock, or at once when the pass is aborted. */
  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        this.clock.clearTimeout(handle);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const handle = this.clock.setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    });
  }

  private notOnStatus(enabled: Exclude<PriorityMatchingEnabled, 'on'>): PriorityMatchingStatus {
    return enabled === 'unavailable' ? { state: 'unavailable', provider: this.deps.provider() } : { state: enabled };
  }

  private matchingStatus(): PriorityMatchingStatus {
    return { state: 'matching', done: this.counts.total - this.counts.missing, total: this.counts.total };
  }

  private pause(): void {
    this.paused = true;
    this.setStatus({ state: 'paused' });
  }

  /** A good answer after a failure resets the retry delay and the status. */
  private recovered(): void {
    this.retryDelayMs = PRIORITY_RETRY_FIRST_MS;
    if (!this.paused) return;
    this.paused = false;
    this.setStatus(this.matchingStatus());
  }

  /** At most one announce per PRIORITY_ANNOUNCE_MS; a change inside the window announces once when it ends. */
  private requestAnnounce(): void {
    const interval = this.deps.rankedSession ? 250 : PRIORITY_ANNOUNCE_MS;
    if (this.announceTimer !== null) return;
    const now = this.clock.now();
    const since = this.lastAnnounceAt === null ? Infinity : now - this.lastAnnounceAt;
    if (since >= interval) {
      this.lastAnnounceAt = now;
      this.callAnnounce();
      return;
    }
    this.announceTimer = this.clock.setTimeout(() => {
      this.announceTimer = null;
      if (this.stopped) return;
      this.lastAnnounceAt = this.clock.now();
      this.callAnnounce();
    }, interval - since);
  }

  /** A failing announce is reported and does not stop matching. */
  private callAnnounce(): void {
    try {
      this.deps.announce();
    } catch (error) {
      this.reportError(error);
    }
  }

  /** A failing status callback is reported and does not pause matching. */
  private setStatus(next: PriorityMatchingStatus): void {
    if (sameStatus(this.current, next)) return;
    this.current = next;
    try {
      this.deps.onStatus(next);
    } catch (error) {
      this.reportError(error);
    }
  }

  private reportError(error: unknown): void {
    try {
      this.deps.onError?.(error);
    } catch {
      // A failing reporter must not stop the matcher.
    }
  }
}
