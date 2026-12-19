/**
 * The Group suggestion scheduler (refresh-people-and-suggest-groups D5, D6, D9). Main owns it: one active run per
 * profile, durable runs and budget, and every fence between the evidence, the settings and publication.
 *
 *   change ──▶ 60 s debounce ──▶ budget (1 per 6 h, 4 per rolling 24 h, from durable starts)
 *                                   │
 *     settings + route + own key ───┤ refused: status only, nothing read or sent
 *                                   ▼
 *     background read of the bounded input ──▶ unchanged fingerprint? stop
 *                                   ▼
 *     evidence still current? ── no ──▶ rebuild later (no run, no budget)
 *                                   ▼
 *     run starts (budget consumed) ──▶ one tool-free request ──▶ fence ──▶ publish | cancelled | failed
 *
 * A failed or interrupted run pauses automatic work until Retry or a saved configuration change. Disable, a route,
 * prompt or consent change and shutdown abort the active request; a late completion never becomes current.
 */
import { createHash } from 'node:crypto';
import type { Db } from '../../db/index';
import {
  automaticRunStartsSince,
  createGroupSuggestionRun,
  interruptActiveGroupSuggestionRuns,
  lastSucceededFingerprint,
  latestGroupSuggestionRun,
  groupSuggestionInputCurrent,
  publishGroupSuggestionRun,
  updateGroupSuggestionRun,
} from '../../db/contacts/contactGroupSuggestions';
import { interpretGroupSuggestions, resolveGroupSuggestionRoute } from '../../ask/groupSuggestions';
import type { ModelStep } from '../../ask/backends/types';
import type { LlmRoute, RouterEnv } from '../../llm/askRoute';
import type { AskBackendId, LlmapiEffort } from '../../shared/web/askBackends';
import {
  GROUP_SUGGESTION_LIMITS as LIMITS,
  type GroupSuggestionInput,
  type GroupSuggestionReadiness,
  type GroupSuggestionSettings,
  type GroupSuggestionStatus,
} from '../../shared/web/contactGroupSuggestions';

export const GROUP_SUGGESTION_DEBOUNCE_MS = 60_000;
export const GROUP_SUGGESTION_INTERVAL_MS = 6 * 3_600_000;
export const GROUP_SUGGESTION_DAY_MS = 24 * 3_600_000;
export const GROUP_SUGGESTION_DAILY_STARTS = 4;

export interface SchedulerClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: SchedulerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface GroupSuggestionAskSelection {
  backend: AskBackendId;
  modelId: string | null;
  llmapiEffort: LlmapiEffort | null;
  /** Ollama only: the newest installed model that can use tools, when none is saved (main's cached catalog). */
  ollamaDefault?: string | null | undefined;
}

export interface GroupSuggestionSchedulerDeps {
  /** main's writer connection, for runs, fences and publication. */
  db(): Db | undefined;
  settings(): { groupSuggestions: GroupSuggestionSettings; ask: GroupSuggestionAskSelection };
  /** The keys as main's key store resolves them per request. */
  env(): RouterEnv;
  /** The bounded input, read on the background reader lane. */
  readInput(now: number): Promise<GroupSuggestionInput>;
  /** `nativeStep` over the resolved route's provider. */
  step(route: LlmRoute): ModelStep;
  clock?: SchedulerClock;
  onStatus?(status: GroupSuggestionStatus): void;
  log?(line: string): void;
}

export type GroupSuggestionRetryResult =
  { started: true } | { started: false; reason: 'active' | 'off' | 'consent-required' | 'missing-key' | 'unavailable' };

const promptHashOf = (instructions: string): string =>
  createHash('sha256').update(instructions).digest('hex').slice(0, 32);

/** The fence input of a run: its record versions and candidate Contacts. */
const fenceOf = (input: GroupSuggestionInput) => ({
  records: input.records.map((r) => ({ recordId: r.recordId, revision: r.revision })),
  candidateIds: input.candidates.map((c) => c.id),
});

interface ActiveRun {
  runId: string;
  controller: AbortController;
  generation: number;
  route: string;
  /** Set by whoever aborted the run, which also records its end state. */
  ended: boolean;
  done: Promise<void>;
}

export class GroupSuggestionScheduler {
  private readonly clock: SchedulerClock;
  private timer: unknown = null;
  private dueAt: number | null = null;
  private active: ActiveRun | null = null;
  private pending: Promise<void> | null = null;
  private transient: { run: 'insufficient-evidence' } | null = null;
  private stopped = false;

  constructor(private readonly deps: GroupSuggestionSchedulerDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** At launch: a run without a recorded completion becomes Interrupted; eligible work is scheduled. */
  start(): void {
    this.stopped = false;
    const db = this.deps.db();
    if (db) interruptActiveGroupSuggestionRuns(db, this.clock.now());
    if (this.automaticAllowed()) this.arm(GROUP_SUGGESTION_DEBOUNCE_MS);
    this.emit();
  }

  /** A source, Contact, retention or purge change: coalesced into one run after 60 seconds. */
  notifyChange(): void {
    if (this.stopped || !this.automaticAllowed()) return;
    if (this.timer !== null) return;
    this.arm(GROUP_SUGGESTION_DEBOUNCE_MS);
  }

  /**
   * A saved setting changed (feature, prompt, consent) or the Ask selection changed. Work under the previous settings is
   * aborted; eligible work is scheduled within the existing budget.
   */
  settingsChanged(): void {
    const { groupSuggestions } = this.deps.settings();
    const route = this.route();
    const active = this.active;
    if (
      active &&
      (!groupSuggestions.enabled ||
        active.generation !== groupSuggestions.generation ||
        active.route !== route.fingerprint)
    )
      this.abortActive('cancelled', 'settings-changed');
    this.transient = null;
    this.disarm();
    if (this.automaticAllowed()) this.arm(GROUP_SUGGESTION_DEBOUNCE_MS);
    this.emit();
  }

  /** Explicit Retry: ignores the failure pause and the automatic budget, never a second active run. */
  retry(): GroupSuggestionRetryResult {
    if (this.active || this.pending) return { started: false, reason: 'active' };
    const refusal = this.refusal();
    if (refusal) return { started: false, reason: refusal };
    this.pending = this.run('retry').finally(() => {
      this.pending = null;
    });
    return { started: true };
  }

  status(): GroupSuggestionStatus {
    const { groupSuggestions, ask } = this.deps.settings();
    const db = this.deps.db();
    const latest = db ? latestGroupSuggestionRun(db) : null;
    const run: GroupSuggestionStatus['run'] = this.active
      ? 'running'
      : this.pending
        ? 'queued'
        : this.transient
          ? this.transient.run
          : !latest
            ? 'idle'
            : latest.state === 'succeeded'
              ? 'succeeded'
              : latest.state === 'failed'
                ? 'failed'
                : latest.state === 'interrupted'
                  ? 'interrupted'
                  : latest.state === 'queued' || latest.state === 'running'
                    ? 'running'
                    : 'idle';
    return {
      enabled: groupSuggestions.enabled,
      readiness: this.readiness(),
      run,
      failure: run === 'failed' || run === 'interrupted' ? (latest?.failure ?? null) : null,
      paused: this.pausedByFailure(),
      lastRunAt: latest?.finishedAt ?? latest?.startedAt ?? null,
      nextRunAt: this.dueAt,
      coverage: latest?.coverage ?? null,
      backend: ask.backend,
      modelId: ask.modelId,
    };
  }

  /** Resolves once no run is active or about to start (tests and quit). */
  async idle(): Promise<void> {
    while (this.pending || this.active) await (this.pending ?? this.active?.done);
  }

  /** Quit: no further timer; the active request is aborted and recorded as Interrupted. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.disarm();
    this.abortActive('interrupted', 'interrupted');
    await this.idle().catch(() => undefined);
  }

  // ─── internals ──────────────────────────────────────────────────────────────────────────────────────────────

  private route() {
    const { ask } = this.deps.settings();
    return resolveGroupSuggestionRoute(ask, this.deps.env());
  }

  private readiness(): GroupSuggestionReadiness {
    const { groupSuggestions } = this.deps.settings();
    if (!groupSuggestions.enabled) return 'off';
    const route = this.route();
    if (groupSuggestions.consentedRoute !== route.fingerprint) return 'consent-required';
    return route.ready ? 'ready' : 'missing-key';
  }

  private refusal(): 'off' | 'consent-required' | 'missing-key' | 'unavailable' | null {
    if (!this.deps.db()) return 'unavailable';
    const readiness = this.readiness();
    return readiness === 'ready' ? null : readiness;
  }

  /** The latest run failed or was interrupted under the current saved settings. */
  private pausedByFailure(): boolean {
    const db = this.deps.db();
    const latest = db ? latestGroupSuggestionRun(db) : null;
    return (
      !!latest &&
      (latest.state === 'failed' || latest.state === 'interrupted') &&
      latest.settingsGeneration === this.deps.settings().groupSuggestions.generation
    );
  }

  private automaticAllowed(): boolean {
    return this.refusal() === null && !this.pausedByFailure();
  }

  /** When the automatic budget next allows a start, from durable starts. */
  private budgetAllowsAt(now: number): number {
    const db = this.deps.db();
    if (!db) return now;
    const starts = automaticRunStartsSince(db, now - GROUP_SUGGESTION_DAY_MS);
    let at = now;
    const last = starts.at(-1);
    if (last !== undefined) at = Math.max(at, last + GROUP_SUGGESTION_INTERVAL_MS);
    if (starts.length >= GROUP_SUGGESTION_DAILY_STARTS)
      at = Math.max(at, starts[starts.length - GROUP_SUGGESTION_DAILY_STARTS]! + GROUP_SUGGESTION_DAY_MS);
    return at;
  }

  private arm(delayMs: number): void {
    this.disarm();
    const now = this.clock.now();
    const at = Math.max(now + delayMs, this.budgetAllowsAt(now));
    this.dueAt = at;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.dueAt = null;
      if (this.active || this.pending) return;
      this.pending = this.run('automatic').finally(() => {
        this.pending = null;
      });
    }, at - now);
  }

  private disarm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.dueAt = null;
  }

  private emit(): void {
    this.deps.onStatus?.(this.status());
  }

  private abortActive(state: 'cancelled' | 'interrupted', failure: string): void {
    const active = this.active;
    const db = this.deps.db();
    if (!active || active.ended) return;
    active.ended = true;
    if (db) updateGroupSuggestionRun(db, active.runId, { state, failure }, this.clock.now());
    active.controller.abort();
  }

  private async run(trigger: 'automatic' | 'retry'): Promise<void> {
    const db = this.deps.db();
    if (!db || this.stopped) return;
    const { groupSuggestions, ask } = this.deps.settings();
    if (this.refusal() !== null) return this.emit();
    if (trigger === 'automatic') {
      if (this.pausedByFailure()) return this.emit();
      const allowed = this.budgetAllowsAt(this.clock.now());
      if (allowed > this.clock.now()) {
        this.arm(0);
        return this.emit();
      }
    }
    const route = this.route();
    if (!route.ready) return this.emit();
    this.transient = null;
    let input: GroupSuggestionInput;
    try {
      input = await this.deps.readInput(this.clock.now());
    } catch {
      this.deps.log?.('[group-suggestions] input unavailable');
      return this.emit();
    }
    // Settings, the Ask route or its key may have changed while the input was read: nothing is sent then, and
    // settingsChanged() re-arms eligible work.
    if (this.deps.settings().groupSuggestions.generation !== groupSuggestions.generation || this.stopped) return;
    if (this.refusal() !== null || this.route().fingerprint !== route.fingerprint) return this.emit();
    if (input.records.length === 0 || input.candidates.length < LIMITS.membersMin) {
      this.transient = { run: 'insufficient-evidence' };
      return this.emit();
    }
    const promptHash = promptHashOf(groupSuggestions.instructions);
    if (trigger === 'automatic' && lastSucceededFingerprint(db, promptHash) === input.fingerprint) return this.emit();
    // Evidence or a Contact changed since the read: rebuild later, without consuming the budget.
    if (!groupSuggestionInputCurrent(db, fenceOf(input))) {
      if (this.automaticAllowed()) this.arm(GROUP_SUGGESTION_DEBOUNCE_MS);
      return this.emit();
    }
    const runId = createGroupSuggestionRun(
      db,
      {
        trigger,
        promptHash,
        promptRevision: groupSuggestions.instructionsRevision,
        route: route.fingerprint,
        settingsGeneration: groupSuggestions.generation,
      },
      this.clock.now(),
    );
    updateGroupSuggestionRun(
      db,
      runId,
      {
        state: 'running',
        inputFingerprint: input.fingerprint,
        coverage: input.coverage,
        inputs: input.records.map((r) => ({ recordId: r.recordId, revision: r.revision })),
      },
      this.clock.now(),
    );
    let finish!: () => void;
    const active: ActiveRun = {
      runId,
      controller: new AbortController(),
      generation: groupSuggestions.generation,
      route: route.fingerprint,
      ended: false,
      done: new Promise<void>((resolve) => (finish = resolve)),
    };
    this.active = active;
    this.emit();
    try {
      const outcome = await interpretGroupSuggestions(
        input,
        groupSuggestions.instructions,
        { step: this.deps.step(route.route), modelId: route.route.modelId },
        active.controller.signal,
      );
      if (active.ended) return;
      const now = this.clock.now();
      const current = this.deps.settings();
      const fenced =
        !current.groupSuggestions.enabled ||
        current.groupSuggestions.generation !== active.generation ||
        this.route().fingerprint !== active.route ||
        current.ask.backend !== ask.backend;
      if (fenced) {
        active.ended = true;
        updateGroupSuggestionRun(db, runId, { state: 'cancelled', failure: 'settings-changed' }, now);
      } else if (!outcome.ok) {
        active.ended = true;
        updateGroupSuggestionRun(db, runId, { state: 'failed', failure: outcome.failure }, now);
      } else {
        // Fences and publication in one immediate transaction (D6, D9): stale evidence cancels the run.
        publishGroupSuggestionRun(
          db,
          {
            runId,
            promptHash,
            promptRevision: groupSuggestions.instructionsRevision,
            coverage: input.coverage,
            ...fenceOf(input),
            suggestions: outcome.suggestions,
          },
          now,
        );
        active.ended = true;
      }
    } catch {
      if (!active.ended) {
        active.ended = true;
        updateGroupSuggestionRun(db, runId, { state: 'failed', failure: 'internal' }, this.clock.now());
      }
    } finally {
      this.active = null;
      finish();
      this.emit();
    }
  }
}
