/**
 * Ask's scope reads (broaden-ask-tools D6, src/db/readerReads.ts):
 * `count_records` and `list_threads` walk a whole scope, so the reader answers
 * them off main's thread. Main resolves the scope; the clock and zone travel
 * as arguments.
 */
import type { Db } from '../index';
import { count, page, type ReaderReads } from '../readerReads';
import { countRecords, type CountGroupBy } from '../recordCounts';
import type { RecordScope } from '../recordListing';
import { listThreads } from '../threadListing';

export const askScopeReads = {
  // A whole-scope count (count_records): it waits behind pages at most 2 s, then goes in arrival order.
  countRecords: count((db: Db, scope: RecordScope, groupBy: CountGroupBy, limit: number, zone: string) =>
    countRecords(db, scope, groupBy, limit, zone),
  ),
  listThreads: page((db: Db, query: Parameters<typeof listThreads>[1]) => listThreads(db, query)),
} satisfies ReaderReads;
