/**
 * Retained source record lifecycle (retain-deleted-source-records): the
 * renderer-safe vocabulary shared by db, main and the window. These types carry
 * opaque IDs, states and times only: never a raw payload, native key, path or
 * credential.
 */

/** One immutable acquired version of a source record. `versionId` is opaque. */
export type SourceVersionRef = { recordId: string; versionId: string; sourceRevision: number };

/**
 * Shown as: current (no label), "Deleted at source", "Access lost", "Deleted from Brief". Access lost
 * (complete-uat-ws05-search-drive, REV-28) is a Drive file the account no longer reaches: kept and inspectable through
 * existing citations, but out of new Search, Ask's tools and replay.
 */
export const SOURCE_LIFECYCLE_STATES = ['current', 'deleted-at-source', 'access-lost', 'deleted-from-brief'] as const;
export type SourceLifecycleState = (typeof SOURCE_LIFECYCLE_STATES)[number];

/** Each state's label, the one copy MCP results and the window show (current has none). */
export const SOURCE_LIFECYCLE_LABELS: Readonly<Record<Exclude<SourceLifecycleState, 'current'>, string>> = {
  'deleted-at-source': 'Deleted at source',
  'access-lost': 'Access lost',
  'deleted-from-brief': 'Deleted from Brief',
};

/**
 * A record's lifecycle. `epoch` advances on every lifecycle transition, so a
 * holder of evidence can tell whether the record changed state since it read.
 * A record Brief has never recorded a transition for is current at epoch 0.
 */
export type SourceLifecycleStatus = {
  state: SourceLifecycleState;
  epoch: number;
  reason: string | null;
  /** The provider's deletion time, when the source reports one. */
  sourceDeletedAt: number | null;
  /** When Brief learned of the deletion. */
  observedAt: number | null;
};

/** A source owner's verified deletion of one record. */
export type SourceDeletionEvidence = {
  reason: string;
  sourceDeletedAt: number | null;
  observedAt: number;
};

/**
 * What Delete from Brief would remove; `token` binds a confirmation to this exact scope (the record's lifecycle and
 * revision, its versions and the copies counted here), so any change to it requires a refreshed preview.
 */
export type RecordDeletePreview = {
  recordId: string;
  token: string;
  /** Retained versions of the record's acquired content. */
  versionCount: number;
  /** Ask source evidence held as its own version (exactly what Ask sent at a revision, or evidence saved before versions). */
  evidenceCount: number;
  /** Brief-owned attachment copies the record's versions hold now (never a reservation, staging file or transfer). */
  ownedFileCount: number;
  /** The record's source kind, for naming it in the confirmation. */
  source: string;
  /** The record's account as Settings names it; null when no account survives (legacy evidence). */
  accountLabel: string | null;
};

export type RecordPurgeJob = { id: string; recordId: string; epoch: number };

/**
 * A Delete from Brief's cleanup as the window shows it (content-free): `complete` only once owned retained content is
 * gone; `failed` offers Retry; `helper-cache-retained` names the WhatsApp or Slack helper store that still holds the
 * record until Brief erases it there or the account's Disconnect releases it (access in Brief is already removed).
 */
export type RecordPurgeProgress = {
  jobId: string;
  /** The record's source kind (names the helper cache that still holds it). */
  source: string;
  status: 'pending' | 'running' | 'failed' | 'complete';
  errorCode: 'file-cleanup-pending' | 'file-cleanup-failed' | 'helper-cache-retained' | null;
  /**
   * With `helper-cache-retained` (erase-helper-cached-records): `erasing` when Brief erases the message from the
   * helper's store itself (and tries again until it can); `waiting-for-send` while Brief's own send of that WhatsApp
   * message is unsettled; `at-disconnect` when only the account's Disconnect releases it (a Slack profile card).
   */
  helperCleanup?: 'erasing' | 'waiting-for-send' | 'at-disconnect';
};

export type PurgePageResult = { processed: number; done: boolean };

/**
 * How a retained version came to be (migration 079's `provenance`): `acquired` / `normalized` content from the
 * source; `sent-evidence` exactly what Ask sent at a revision no acquired version holds; and the bounded upgrade's
 * labels for evidence saved before versions existed: `legacy-historical` (the record and the revision sent are
 * verified by Brief's registry) and `legacy-unverified` (no surviving account or trustworthy revision: legacy
 * evidence for its existing citations only, never a fresh record).
 */
export const SOURCE_VERSION_PROVENANCES = [
  'acquired',
  'normalized',
  'sent-evidence',
  'legacy-historical',
  'legacy-unverified',
] as const;
export type SourceVersionProvenance = (typeof SOURCE_VERSION_PROVENANCES)[number];

/** The bounded upgrade's phases, in order (src/db/source/sourceVersionBackfill.ts). */
export type SourceVersionBackfillPhase = 'records' | 'context-items' | 'tool-calls';

/**
 * The bounded upgrade's honest progress: `complete` only once every phase has finished; until then `phase` names
 * the one still converting and `examined` counts the items (records, saved copies, tool calls) its pages have
 * examined so far, converted or found already current.
 */
export type SourceVersionBackfillStatus = {
  complete: boolean;
  phase: SourceVersionBackfillPhase | null;
  examined: number;
  /** Items the upgrade could not convert (left as before it, read through under the purge boundary). */
  skipped: number;
};

/**
 * Broadcast to every window when source evidence becomes deleted from Brief (`onSourceEvidencePurged`): a Delete from
 * Brief was accepted for `recordIds`, or an account Delete was accepted for `accountIds`. Content-free. Every loaded
 * view holding those records' evidence (saved copies, citation previews, version views, Ask tool activity, the Sources
 * rail) drops it at once and re-reads; relying only on the next read is not enough (design Decision 5). A request
 * already sent to a provider is not recalled.
 */
export type SourceEvidencePurge = { recordIds: string[]; accountIds: string[] };

/**
 * What a retrieval result carries about the record it came from: the acquired
 * version its text is (null for a record acquired before retained versions
 * existed and unchanged since), and the record's lifecycle. A Deleted at
 * source result is historical evidence, never current provider state.
 */
export type RetrievalProvenance = { version: SourceVersionRef | null; sourceStatus: SourceLifecycleStatus };

/** The status of a record Brief never recorded a lifecycle transition for. */
export const CURRENT_SOURCE_STATUS: Readonly<SourceLifecycleStatus> = Object.freeze({
  state: 'current',
  epoch: 0,
  reason: null,
  sourceDeletedAt: null,
  observedAt: null,
});

/**
 * A whole tool result whose source evidence cannot be separated by record, once any of it was deleted from Brief:
 * what the model reads in its place (stored by src/db/ask/sourceEvidence.ts, replayed by Ask's transcript).
 */
export const UNAVAILABLE_TOOL_RESULT = JSON.stringify({
  unavailable: true,
  note: 'Deleted from Brief: this result held source evidence that is no longer available.',
});
