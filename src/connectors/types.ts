/**
 * Connector — the universal contract.
 *
 * Every source (Gmail, Apple Mail, iMessage, Apple Notes, both calendars and
 * both contacts stores) implements this interface as Connector<SourceEnvelope>
 * (source-types.ts): it yields versioned envelopes that source ingestion
 * validates and commits. The legacy ConnectorBatch shape and its index writer
 * were removed by refactor-reliability-foundation, so `Batch` has no default.
 *
 * Increment 13 removed `exportToSeed()` along with seed mode. Connectors
 * are now exercised through per-source FIXTURES instead of a snapshot
 * format — see the BRIEF_*_FIXTURE env vars in src/main/index.ts.
 */

import type { ContentSource } from '../shared/web/types';

export type ConnectorContext = 'personal' | 'work' | 'ambiguous';

export interface ConnectorInitOptions {
  /**
   * Where this connector should persist its own per-connector state
   * (oauth tokens, last-sync cursors, etc). Connectors should NOT touch
   * the index database directly — they emit batches; the index orchestrator
   * writes them.
   */
  stateDir: string;
}

export interface BackfillOptions {
  /** If set, only fetch records strictly after this timestamp. */
  since?: Date;
}

export interface Connector<Batch> {
  /** Stable identifier. Convention: source name, optionally suffixed when multiple instances exist (e.g. `gmail`, `gmail:personal`). */
  readonly id: string;

  /** Source enum value emitted on Content/Contact records. */
  readonly source: ContentSource;

  /** Default context tag. Per-Content overrides may upgrade to 'ambiguous'. */
  readonly defaultContext: ConnectorContext;

  /**
   * One-time setup. Acquire OAuth tokens, prompt for permissions, set up
   * file watchers. Idempotent — should be safe to call again on next
   * launch. Should NOT block on user interaction; if a permission prompt
   * is needed, return a structured "needs permission" state and let the
   * UI orchestrate.
   */
  initialize(opts: ConnectorInitOptions): Promise<void>;

  /**
   * Bulk historical sync. Yields envelopes. Connectors are
   * expected to yield often (every 50-200 records) to give the indexer
   * progress signal. Resumable: a connector should remember its cursor
   * across runs and only yield records it hasn't yet emitted.
   */
  backfill(opts?: BackfillOptions): AsyncIterable<Batch>;

  /**
   * Long-running incremental updates after backfill is complete. May
   * never terminate. Implementations may use polling, webhooks, or file
   * watchers.
   */
  watch(): AsyncIterable<Batch>;
}
