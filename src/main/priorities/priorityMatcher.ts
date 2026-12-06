/**
 * The priority matcher (add-inbox-priorities D3, D4, D9). Main owns it. For each candidate message that lacks an answer
 * for a current priority, it asks the decision model one yes/no question per priority and writes the probabilities.
 * It owns no SQL and no HTTP: every effect is an injected dependency.
 *
 *   start / notifyChange (2 s debounce) / settingsChanged (at once)
 *        │
 *        ▼
 *   pass: enabled()? ── off / no-key / unavailable (with the provider) ──▶ status, stop
 *        │ on
 *        ▼
 *   countWork ──▶ readWork(batch) ──▶ per message, in order: gate.tryStartMatch ──▶ readText ──▶ decide
 *        ▲                                              (wait waitMs when it says no)
 *        └──── writeAnswers once per batch, countWork for the status ◀──────┘
 *
 *   readText       ineligible    the message may no longer be sent: send and write nothing, skip it for this run
 *                  empty         write 0 for each priority, send nothing
 *
 *   decide result   ok            write the ids that came back; a partial answer skips the message for this run
 *                   unreadable    skip the message for this run
 *                   rate-limited  gate.providerWait, then ask the same message again
 *                   unavailable   status paused; the next pass starts after 5 s, doubling up to 5 min
 *                   key-refused   status key-refused; nothing more until settingsChanged()
 *                   any result that returns after settingsChanged(): dropped (no answer, no pause, no key-refused);
 *                                 the pass that settingsChanged() asked for asks the message again
 *
 * The gate is the provider's matching gate (src/llm/matchingGate.ts): the llmapi.ai limiter on LLM API, the Ask-in-
 * progress hold and the provider wait on OpenRouter and OpenAI (unify-ai-provider D6).
 *
 * One request at a time. A run ends when a pass finds no work that it can still do. The skipped set is cleared when a
 * new run starts through start(), notifyChange() or settingsChanged(), not by a retry after a failure. No message text
 * and no priority text is logged.
 */
import type { SchedulerClock } from '../contacts/groupSuggestionScheduler';
import type { PriorityAnswer, PriorityMatchText, PriorityWork } from '../../db/inbox/priorityAnswers';
import type { DecisionRequest, DecisionResult } from '../../llm/decisions/types';
import type { MatchingGate } from '../../llm/matchingGate';
import type { AskBackendId } from '../../shared/web/askBackends';
import type { PriorityMatchingStatus } from '../../shared/web/types/priorities';
import type { PriorityMatchingEnabled } from './priorityEnabled';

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
  /** The matching gate of the current provider, asked before each request. */
  gate: MatchingGate;
  /** The AI provider, named in the `unavailable` status. */
  provider(): AskBackendId;
  enabled(): PriorityMatchingEnabled;
  decide(request: DecisionRequest, signal: AbortSignal): Promise<DecisionResult>;
  readWork(now: number, limit: number): Promise<PriorityWork[]>;
  countWork(now: number): Promise<{ missing: number; total: number }>;
  /** The message read at send time: `ineligible` when it may no longer be sent, `empty` when it has no text. */
  readText(recordId: string, now: number): Promise<PriorityMatchText>;
  writeAnswers(answers: PriorityAnswer[], now: number): Promise<{ written: number; matchesChanged: boolean }>;
  onStatus(status: PriorityMatchingStatus): void;
  announce(): void;
  /** A dependency threw. The matcher pauses and retries; this only reports the error. */
  onError?(error: unknown): void;
}

/** How a pass ended: no work left, a failure that waits for a retry, or a stop (off, key refused, aborted). */
type PassEnd = 'done' | 'paused' | 'halted';

const sameStatus = (a: PriorityMatchingStatus, b: PriorityMatchingStatus): boolean =>
  a.state === b.state &&
  (a.state !== 'matching' || (b.state === 'matching' && a.done === b.done && a.total === b.total)) &&
  (a.state !== 'unavailable' || (b.state === 'unavailable' && a.provider === b.provider));

export class PriorityMatcher {
  private readonly clock: SchedulerClock;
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
    this.newRun = true;
    this.disarm();
    if (this.pass) this.rerun = 'now';
    else this.launch();
  }

  /** A priorities write or a source change: one pass after the debounce; calls coalesce. */
  notifyChange(): void {
    if (this.stopped || this.keyRefused) return;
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

  /** Quit: aborts the in-flight request and clears every timer. Nothing is called again until start(). */
  async stop(): Promise<void> {
    this.stopped = true;
    this.rerun = null;
    this.disarm();
    if (this.announceTimer !== null) this.clock.clearTimeout(this.announceTimer);
    this.announceTimer = null;
    this.controller?.abort();
    await this.idle();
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
    else if (rerun === 'debounce' && end === 'done') this.arm(PRIORITY_MATCH_DEBOUNCE_MS);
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

        const answers: PriorityAnswer[] = [];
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
          if (decision === 'empty') {
            // Nothing to ask: a 0 for each priority, so the message is not asked again on every pass.
            for (const p of item.priorities)
              answers.push({
                recordId: item.recordId,
                priorityId: p.id,
                textUpdatedAt: p.textUpdatedAt,
                probability: 0,
              });
            continue;
          }
          if (decision.ok) {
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
            continue;
          }
          if (decision.reason === 'unreadable') {
            this.skipped.add(item.recordId);
            continue;
          }
          failure = decision.reason === 'key-refused' ? 'key-refused' : 'paused';
          break;
        }

        // Answers gathered before a failure are kept.
        if (answers.length) {
          const result = await this.deps.writeAnswers(answers, this.clock.now());
          if (signal.aborted) return 'halted';
          // A dropped answer leaves its message missing; not asking the batch again in this run avoids a loop.
          if (result.written < answers.length) for (const a of answers) this.skipped.add(a.recordId);
          if (result.matchesChanged) this.requestAnnounce();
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
        if (answers.length) {
          this.counts = await this.deps.countWork(this.clock.now());
          if (signal.aborted) return 'halted';
          if (!this.paused) this.setStatus(this.matchingStatus());
        }
      }

      this.paused = false;
      this.retryDelayMs = PRIORITY_RETRY_FIRST_MS;
      this.setStatus({ state: 'idle' });
      return 'done';
    } catch (error) {
      // An abort is rethrown by decide when stop() or settingsChanged() ends the pass: not an error.
      if (signal.aborted) return 'halted';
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
  ): Promise<Exclude<DecisionResult, { reason: 'rate-limited' }> | 'ineligible' | 'empty' | 'stale' | null> {
    const questions = Object.fromEntries(item.priorities.map((p) => [p.id, p.text]));
    for (;;) {
      const start = this.deps.gate.tryStartMatch();
      if (!start.ok) {
        await this.sleep(start.waitMs, signal);
        if (signal.aborted) return null;
        continue;
      }
      const read = await this.deps.readText(item.recordId, this.clock.now());
      if (signal.aborted) return null;
      if (read.kind !== 'text') return read.kind;
      const generation = this.generation;
      const decision = await this.deps.decide({ state: read.text, questions }, signal);
      if (signal.aborted) return null;
      if (generation !== this.generation) return 'stale';
      if (!decision.ok && decision.reason === 'rate-limited') {
        this.deps.gate.providerWait(decision.retryAfterMs ?? PRIORITY_RATE_LIMIT_DEFAULT_MS);
        continue;
      }
      return decision as Exclude<DecisionResult, { reason: 'rate-limited' }>;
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
    if (this.announceTimer !== null) return;
    const now = this.clock.now();
    const since = this.lastAnnounceAt === null ? Infinity : now - this.lastAnnounceAt;
    if (since >= PRIORITY_ANNOUNCE_MS) {
      this.lastAnnounceAt = now;
      this.callAnnounce();
      return;
    }
    this.announceTimer = this.clock.setTimeout(() => {
      this.announceTimer = null;
      if (this.stopped) return;
      this.lastAnnounceAt = this.clock.now();
      this.callAnnounce();
    }, PRIORITY_ANNOUNCE_MS - since);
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
