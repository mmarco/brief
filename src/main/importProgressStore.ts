/**
 * Main's memory of each source import's progress (show-import-progress D2).
 *
 * One entry per import, not per dispatch: a first import is many dispatches
 * (each yields after its page budget), and their reports merge into the same
 * entry, so a listing total, done-of-total and date span reported early
 * survive the yields that follow. Main stamps its own receive time on each
 * count change for the quiet rule and never trusts the worker clock.
 *
 * Nothing here is persisted. An entry opens only for an import (the
 * account's durable state says importing, or a Reimport or window extension
 * marked it), so a routine check of a caught-up account opens nothing. It
 * ends when reading and search preparation finish, on a new generation, on
 * Disconnect, or at quit.
 */
import {
  mergeImportProgress,
  type ImportProgress,
  type ImportProgressReport,
  type ImportProgressView,
  type SourceReach,
} from '../shared/web/importProgress.js';
import type { SourceKind } from '../source/kinds.js';
import { SOURCE_DESCRIPTORS } from '../shared/web/sourceDescriptors.js';

export interface ImportRunStart {
  source: SourceKind;
  accountId: string;
  generation: number;
  windowStartMs: number | null;
  /** The account's durable import state is importing or interrupted. */
  importing: boolean;
  /** Identity of this dispatch. Older dispatches cannot update its status. */
  operationId?: string;
}

interface Entry {
  operationId: string | undefined;
  generation: number;
  windowStartMs: number | null;
  progress?: ImportProgress;
  failed: boolean;
  readingDone: boolean;
  countChangedAt: number;
  /** A dispatch of the import is running. */
  active: boolean;
  /** Opened by a Reimport or window extension: the durable state may read complete throughout. */
  byMark: boolean;
  /** Records committed by the import's earlier dispatches: each dispatch counts only its own pages. */
  base: number;
}

/** The order a source walks its first import in (D4). */
function reachOf(source: SourceKind): SourceReach {
  return SOURCE_DESCRIPTORS[source].reach;
}

const keyOf = (source: SourceKind, accountId: string): string => `${source}\u0000${accountId}`;

export class ImportProgressStore {
  private readonly entries = new Map<string, Entry>();
  private readonly marked = new Set<string>();
  private readonly watchers = new Map<string, Set<(p: ImportProgress) => void>>();
  /** The latest merged report of each account, entry or not, for watchers. */
  private readonly latest = new Map<string, ImportProgress>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  /** A dispatch starts: open or continue the account's entry when this is an import; a new generation replaces it. */
  begin(run: ImportRunStart): void {
    const key = keyOf(run.source, run.accountId);
    const existing = this.entries.get(key);
    if (existing && existing.generation !== run.generation) this.entries.delete(key);
    this.latest.delete(key);
    const marked = this.marked.delete(key);
    const current = this.entries.get(key);
    if (!run.importing && !marked) {
      // A routine dispatch after the import finished: reading is done, search may still be catching up.
      if (current) this.finish(current);
      return;
    }
    if (current && !current.readingDone && !marked) {
      // The next dispatch of the same import: it clears a failure and counts on top of what is committed (D2).
      current.active = true;
      current.operationId = run.operationId;
      current.failed = false;
      current.base = current.progress?.read.count ?? current.base;
      return;
    }
    this.entries.set(key, {
      operationId: run.operationId,
      generation: run.generation,
      windowStartMs: run.windowStartMs,
      ...(current && !current.readingDone && current.progress ? { progress: current.progress } : {}),
      failed: current?.failed ?? false,
      readingDone: false,
      countChangedAt: current?.countChangedAt ?? this.now(),
      active: true,
      byMark: marked || (current?.byMark ?? false),
      base: 0,
    });
  }

  /**
   * Main's status read: an import whose durable state reached complete while no dispatch runs has finished reading.
   * Gmail, for one, records its completion after its last dispatch settles. A Reimport's entry waits for its own
   * dispatch to say so, since its durable state reads complete throughout.
   */
  reconcile(source: SourceKind, accountId: string, importing: boolean): void {
    const entry = this.entries.get(keyOf(source, accountId));
    if (entry && !importing && !entry.active && !entry.byMark && !entry.failed) this.finish(entry);
  }

  private finish(entry: Entry): void {
    if (entry.readingDone) return;
    entry.readingDone = true;
    entry.failed = false;
    entry.active = false;
    if (entry.progress) entry.progress = { ...entry.progress, step: 'preparing-search' };
  }

  /** A Reimport or window extension: the account's next dispatch opens an entry even if its import was complete. */
  markImport(source: SourceKind, accountId: string): void {
    this.marked.add(keyOf(source, accountId));
  }

  /** Reports from one run; each names its account, or belongs to the spec's account. */
  report(
    source: SourceKind,
    specAccountId: string | null,
    reports: readonly ImportProgressReport[],
    operationId?: string,
  ): void {
    for (const r of reports) {
      const accountId = r.accountId ?? specAccountId;
      if (accountId === null) continue;
      const key = keyOf(source, accountId);
      const entry = this.entries.get(key);
      if (entry?.operationId !== undefined && entry.operationId !== operationId) continue;
      const latest = mergeImportProgress(this.latest.get(key), r.progress);
      if (latest) this.latest.set(key, latest);
      if (entry && !entry.readingDone) {
        const counted = { ...r.progress, read: { ...r.progress.read, count: entry.base + r.progress.read.count } };
        const merged = mergeImportProgress(entry.progress, counted);
        if (merged) {
          if (merged.read.count !== entry.progress?.read.count) entry.countChangedAt = this.now();
          entry.progress = merged;
          entry.failed = false;
        }
      }
      if (latest) for (const fn of this.watchers.get(key) ?? []) fn(latest);
    }
  }

  /** A dispatch settled. */
  settle(
    source: SourceKind,
    accountId: string,
    outcome: 'yielded' | 'failed' | 'reading-done',
    operationId?: string,
  ): void {
    const entry = this.entries.get(keyOf(source, accountId));
    if (!entry || (entry.operationId !== undefined && entry.operationId !== operationId)) return;
    entry.active = false;
    if (outcome === 'yielded') return;
    if (outcome === 'failed') {
      entry.failed = true;
      return;
    }
    this.finish(entry);
  }

  clear(source: SourceKind, accountId: string, operationId?: string): void {
    const key = keyOf(source, accountId);
    const entry = this.entries.get(key);
    if (entry?.operationId !== undefined && entry.operationId !== operationId) return;
    this.entries.delete(key);
    this.marked.delete(key);
    this.latest.delete(key);
  }

  /** What Settings shows for the account's import, or null when none lives or none has reported yet. */
  view(source: SourceKind, accountId: string): ImportProgressView | null {
    const entry = this.entries.get(keyOf(source, accountId));
    if (!entry?.progress) return null;
    return {
      ...entry.progress,
      failed: entry.failed,
      readingDone: entry.readingDone,
      quietForMs: Math.max(0, this.now() - entry.countChangedAt),
      // A source without an import window has no window start to draw from.
      windowStartMs: SOURCE_DESCRIPTORS[source].window ? entry.windowStartMs : null,
      reach: reachOf(source),
    };
  }

  /** Every report for the account, import or not (Slack's sign-in watches its catalog run). */
  watch(source: SourceKind, accountId: string, fn: (p: ImportProgress) => void): () => void {
    const key = keyOf(source, accountId);
    let set = this.watchers.get(key);
    if (!set) this.watchers.set(key, (set = new Set()));
    set.add(fn);
    return () => {
      set.delete(fn);
      if (set.size === 0) this.watchers.delete(key);
    };
  }
}
