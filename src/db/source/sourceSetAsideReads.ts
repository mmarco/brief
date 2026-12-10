/**
 * The reads of set-aside items that Settings shows (make-source-imports-resilient D8, D10): the counts by kind and the
 * list. The shared table (`sourceSetAside.ts`) is the default. A source that keeps such items in its own store adds an
 * adapter here, and its items are read together with the shared ones.
 */
import type { Db } from '../index';
import type { SetAsideEntry, SetAsideKind } from '../../shared/web/setAsideKinds';
import type { SourceKind } from '../../shared/web/sourceDescriptors';
import { listSetAside, setAsideCounts } from './sourceSetAside';
import { slackSetAside } from '../slack/slackSetAside';

/** The reads of the set-aside items that 1 source keeps in its own store. */
export interface SetAsideAdapter {
  counts(db: Db, accountId: string): Partial<Record<SetAsideKind, number>>;
  list(db: Db, accountId: string): SetAsideEntry[];
}

/**
 * The per-source adapters. Slack keeps its refused conversations and threads in its own columns (D8), and its adapter
 * reads them (`src/db/slack/slackSetAside.ts`).
 */
export const SOURCE_SET_ASIDE_ADAPTERS: Partial<Record<SourceKind, SetAsideAdapter>> = {
  slack: slackSetAside,
};

function adapterOf(source: string): SetAsideAdapter | undefined {
  return Object.hasOwn(SOURCE_SET_ASIDE_ADAPTERS, source) ? SOURCE_SET_ASIDE_ADAPTERS[source as SourceKind] : undefined;
}

/** The set-aside items of 1 account by kind: the shared table and the source's own store. */
export function sourceSetAsideCounts(
  db: Db,
  accountId: string,
  source: string,
  now: number = Date.now(),
): Partial<Record<SetAsideKind, number>> {
  const counts = setAsideCounts(db, accountId, now);
  const own = adapterOf(source)?.counts(db, accountId) ?? {};
  for (const [kind, n] of Object.entries(own) as Array<[SetAsideKind, number]>) counts[kind] = (counts[kind] ?? 0) + n;
  return counts;
}

/** The set-aside list of 1 account, oldest first, with no key. */
export function sourceSetAsideList(
  db: Db,
  accountId: string,
  source: string,
  now: number = Date.now(),
): SetAsideEntry[] {
  const own = adapterOf(source)?.list(db, accountId) ?? [];
  return [...listSetAside(db, accountId, now), ...own].sort((a, b) => a.firstFailedAt - b.firstFailedAt);
}
