/**
 * Committed pages one scheduled dispatch may publish before yielding its lane.
 * Real-source acceptance (docs/validation/continuous-source-ingestion.md)
 * measured a budget of 1 re-dispatching once per page: each iMessage dispatch
 * respawns imsg and lists every chat, so a ~118-chat catch-up outlasted its
 * 60 s cadence, and one Notes rewalk took 489 dispatches. User decision
 * 2026-09-21: a fixed page budget, not a time budget.
 */
export const SCHEDULED_COMMITTED_PAGES = 25;

export { shouldYieldSourcePage } from '../index/sourceStream';
