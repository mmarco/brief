/**
 * What a db domain hands the reader utilityProcess (refactoring-roadmap-2026-10
 * D11): a table of reads, each a `(db, ...args) => result` function over the
 * reader's read-only connection, tagged with its priority. Each domain exports
 * its own table (`inboxReads`, `priorityReads`, `chatReads`, `contactReads`,
 * `contentReads`, `askScopeReads`) `satisfies ReaderReads`; main's
 * src/main/workers/reader-protocol.ts merges them into `READS` and derives
 * `READ_PRIORITY` from the tags, so adding a read edits only its domain's table.
 *
 * A read's arguments and result cross a process boundary by structured clone,
 * and its argument types are the IPC contract's when a request forwards to it.
 * A table entry may narrow the db function (drop an optional `now`, so the
 * reader uses its own clock rather than one a caller sent).
 */
import type { Db } from './index';
import { mergeDisjoint, type Merged } from '../shared/web/disjoint';

/**
 * Which reads go first (refactoring-roadmap-2026-10 D5, src/main/workers/readerQueue.ts):
 * a `page` (a list page, a detail, a history, Ask's `list_threads`) before a
 * `count` (a count or summary: coverage, Inbox and Chat counts, Ask's
 * `count_records`). A count that has waited COUNT_AGING_MS (2 s) goes among
 * the pages.
 */
export type ReadPriority = 'page' | 'count';

/** One reader read: a db function tagged with its priority. */
export type ReaderRead = ((db: Db, ...args: never[]) => unknown) & { readonly priority: ReadPriority };
/** A domain's reads table: every entry names its priority, so none can be left out of READ_PRIORITY. */
export type ReaderReads = Record<string, ReaderRead>;

type DbRead = (db: Db, ...args: never[]) => unknown;

function tag<P extends ReadPriority>(priority: P) {
  // A wrapper, so the tag never lands on the db function itself (one function may serve two tables).
  return <F extends DbRead>(read: F): F & { readonly priority: P } =>
    Object.assign(((db: Db, ...args: never[]) => read(db, ...args)) as F, { priority });
}
/** A page read: a list page, a detail or a history; answered before counts. */
export const page = tag('page');
/** A count or summary; it waits behind pages until it has aged COUNT_AGING_MS. */
export const count = tag('count');

/** The domains' tables as one, refusing a read named twice (a type error and a startup error). */
export function composeReads<T extends readonly ReaderReads[]>(...tables: T): Merged<T> {
  return mergeDisjoint('reader read', ...tables);
}
