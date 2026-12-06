/**
 * What a source import reports while it runs (show-import-progress D1).
 *
 *   driver ── noteRunActivity(note) ── throttled reporter ── progress message ── ImportProgressStore (main)
 *                                                                                       └─ SourceSyncSnapshot.progress ── Settings
 *
 * Every field is a fact the run holds: a total, date or count it does not
 * know is absent, never 0. Reports carry nouns, counts, epoch-ms dates and
 * enum reasons only, never record text, names or identifiers.
 */

export type ImportStep = 'connecting' | 'listing' | 'reading' | 'preparing-search';
export type ListNoun = 'calendars' | 'conversations';
export type RecordNoun = 'messages' | 'events' | 'contacts' | 'files' | 'notes';
export type SlowReason = 'provider-pacing' | 'provider-paused' | 'waiting-on-phone';
/** The order a source's first import walks its records in (D4). */
export type SourceReach = 'newest-first' | 'oldest-first' | 'none';

/** Slack's sign-in catalog read (D7). */
export interface CatalogProgress {
  phase: 'catalog' | 'counts' | 'suggest' | 'done';
  channels?: number;
  directMessages?: number;
  /** Conversations `counts` found with unread messages. */
  unread?: number;
  /** Epoch ms of the oldest message the suggestion search has reached. */
  suggestReachedAt?: number;
  suggested?: number;
  suggestFailed?: 'offline' | 'failed';
  /** The conversations read (`catalog`) or the unread check (`counts`) failed, and why. */
  readFailed?: { phase: 'catalog' | 'counts'; reason: 'offline' | 'paused' | 'failed' };
}

export interface ImportProgress {
  step: ImportStep;
  /** Records committed so far, including the account's prior committed count. */
  read: { noun: RecordNoun; count: number };
  /** Only where the import commits a list with a known total first (D5). */
  listed?: { noun: ListNoun; total: number };
  /** Only where the source knows a real total. */
  of?: { done: number; total: number };
  /** Epoch ms of records committed so far, date-ordered walks only. */
  span?: { oldest: number; newest: number };
  /** Worker clock when a page last committed. */
  lastCommitAt?: number;
  slowReason?: SlowReason;
  catalog?: CatalogProgress;
}

/** A partial update; `accountId` names the account inside a store-wide run, else the spec's account. */
export type ImportProgressNote = Partial<Omit<ImportProgress, 'read' | 'catalog'>> & {
  accountId?: string;
  read?: Partial<ImportProgress['read']>;
  catalog?: Partial<CatalogProgress>;
  /** Clears a reported `slowReason`. */
  clearSlow?: true;
};

export interface ImportProgressReport {
  accountId: string | null;
  progress: ImportProgress;
}

/** What Settings reads for one import: the merged report plus main's own facts about it (D2, D3). */
export interface ImportProgressView extends ImportProgress {
  /** The last dispatch failed; steps, counts and span are where it stopped. */
  failed: boolean;
  /** Reading has finished; the import waits only on search preparation. */
  readingDone: boolean;
  /** Main's time since `read.count` last changed. */
  quietForMs: number;
  windowStartMs: number | null;
  reach: SourceReach;
}

/** Merge `note` into `prev`. Undefined until the step and the record noun are known. */
export function mergeImportProgress(
  prev: ImportProgress | undefined,
  note: ImportProgressNote,
): ImportProgress | undefined {
  const step = note.step ?? prev?.step;
  const noun = note.read?.noun ?? prev?.read.noun;
  if (step === undefined || noun === undefined) return undefined;
  const next: ImportProgress = {
    step,
    read: { noun, count: note.read?.count ?? prev?.read.count ?? 0 },
  };
  const listed = note.listed ?? prev?.listed;
  if (listed) next.listed = listed;
  const of = note.of ?? prev?.of;
  if (of) next.of = of;
  const span = unionSpan(prev?.span, note.span);
  if (span) next.span = span;
  const lastCommitAt = note.lastCommitAt ?? prev?.lastCommitAt;
  if (lastCommitAt !== undefined) next.lastCommitAt = lastCommitAt;
  const slowReason = note.slowReason ?? (note.clearSlow ? undefined : prev?.slowReason);
  if (slowReason) next.slowReason = slowReason;
  const catalog = mergeCatalog(prev?.catalog, note.catalog);
  if (catalog) next.catalog = catalog;
  return next;
}

function unionSpan(a: ImportProgress['span'], b: ImportProgress['span']): ImportProgress['span'] {
  if (!a) return b;
  if (!b) return a;
  return { oldest: Math.min(a.oldest, b.oldest), newest: Math.max(a.newest, b.newest) };
}

function mergeCatalog(
  prev: CatalogProgress | undefined,
  note: Partial<CatalogProgress> | undefined,
): CatalogProgress | undefined {
  if (!note) return prev;
  const phase = note.phase ?? prev?.phase;
  if (phase === undefined) return prev;
  return { ...prev, ...note, phase };
}

/**
 * Two notes as one, the later winning: kept while a run has not yet named its step and record noun, so a listing
 * total or a slow reason noted before the first page is not lost.
 */
export function combineNotes(a: ImportProgressNote | undefined, b: ImportProgressNote): ImportProgressNote {
  if (!a) return b;
  const { slowReason: earlierSlow, ...earlier } = a;
  const out: ImportProgressNote = { ...earlier, ...b };
  const slow = b.slowReason ?? (b.clearSlow ? undefined : earlierSlow);
  if (slow) out.slowReason = slow;
  if (a.read || b.read) out.read = { ...a.read, ...b.read };
  if (a.catalog || b.catalog) out.catalog = { ...a.catalog, ...b.catalog };
  const span = unionSpan(a.span, b.span);
  if (span) out.span = span;
  return out;
}
