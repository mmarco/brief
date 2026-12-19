/**
 * Inbox priorities (add-inbox-priorities): the user's priorities in four quadrants. The database owner is
 * src/db/inbox/priorities.ts. Quadrant 1 is Urgent and important, 2 Important and not urgent, 3 Urgent and not
 * important, 4 Neither.
 */

export type PriorityQuadrant = 1 | 2 | 3 | 4;

export interface RowSummaryWording {
  summary: string;
  compact?: string;
}

export interface PriorityRowSummary extends RowSummaryWording {
  id: string;
  version: string;
}

export interface Priority {
  id: string;
  quadrant: PriorityQuadrant;
  /** The position in its quadrant: 0, 1, 2 and so on with no gap. */
  rank: number;
  text: string;
  /** When the text last changed. Answers for an older text are stale. */
  textUpdatedAt: number;
  todayMarkedAt: number | null;
  /** The order of its Needs your attention group, or null when the priority is not active (design D5). */
  groupPosition: number | null;
}

/** The most characters a priority holds, counted as JavaScript `length` counts. */
export const PRIORITY_TEXT_MAX = 200;
/** The most priorities a profile holds. */
export const PRIORITY_LIMIT = 20;
/** An answer at or above this probability is a match (D1). */
export const PRIORITY_MATCH_THRESHOLD = 0.5;

/** The selected Slack evidence mode. A sent reply supplies history only while history is enabled. */
export interface PriorityContextSettings {
  historyEnabled: boolean;
  includeSentReplies: boolean;
  modeRevision: number;
  teamsHistoryEnabled?: boolean;
  teamsIncludeSentReplies?: boolean;
  teamsModeRevision?: number;
}

export type PriorityContextSettingsPatch = Partial<
  Pick<
    PriorityContextSettings,
    'historyEnabled' | 'includeSentReplies' | 'teamsHistoryEnabled' | 'teamsIncludeSentReplies'
  >
>;

/**
 * The state of priority matching (D3), as main's PriorityMatcher reports it. `matching` counts candidate messages:
 * `done` have an answer for every current priority, out of `total`.
 */
export type PriorityMatchingStatus =
  | { state: 'off' }
  | { state: 'no-key' }
  | { state: 'idle' }
  | { state: 'ranking-limit' }
  | { state: 'ranking'; done: number; total: number }
  | { state: 'matching'; done: number; total: number }
  | { state: 'paused' }
  /** The provider refused its key (401 or 403); `provider` names which, so the page can say it. */
  | { state: 'key-refused'; provider: import('../askBackends').AskBackendId }
  /**
   * Matching has no model to use, and sends nothing: on Ollama, no Matching model is saved and Ollama lists none (it is
   * not running), so matching waits for it; under the legacy rule, the provider serves no decision models (D5).
   */
  | { state: 'unavailable'; provider: import('../askBackends').AskBackendId };

export type PriorityRejection = 'limit' | 'empty' | 'too-long' | 'not-found';

/**
 * What the Priorities page reads (D10): every priority, and whether the new-day prompt shows. Main computes the prompt
 * with its own clock: false once the prompt is answered on today's local day, else true when a Today mark or a counted
 * Done is older than the start of the day.
 */
export interface PrioritiesView {
  priorities: Priority[];
  dayPrompt: boolean;
}

/** A priorities write's answer: saved (with its extra fields), or refused with its reason and nothing written. */
export type PriorityWriteResult<Saved extends object = object> =
  ({ ok: true } & Saved) | { ok: false; reason: PriorityRejection };

/** A priorities write that Brief refuses. Nothing is written. */
export class PriorityRejected extends Error {
  readonly reason: PriorityRejection;
  constructor(reason: PriorityRejection) {
    super(`priority-${reason}`);
    this.name = 'PriorityRejected';
    this.reason = reason;
  }
}
