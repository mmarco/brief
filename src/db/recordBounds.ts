/**
 * Half-open date bounds on a record (fix-all-day-calendar-dates): THE one
 * owner of how `from`/`to` select records, in memory (`passesRecordFilters`)
 * and in SQL (`recordBoundsSql`), for Ask's search, `list_records` and the
 * person leg.
 *
 * A timed record passes by its start instant. An all-day record passes by its
 * START DATE only: its timestamp is the all-day date key
 * (src/shared/web/allDayDate.ts), compared with the key range the caller
 * resolved in the Mac's zone (`allDayKeyBounds`, src/shared/node/time.ts).
 * The two ranges always travel together, so an all-day record is never
 * compared with an instant. An undated record drops when bounded.
 */

export interface RecordBounds {
  /** Unix ms, inclusive and exclusive: timed records. */
  from?: number | undefined;
  to?: number | undefined;
  /** All-day date keys, inclusive and exclusive: the dates whose local midnight lies in [from, to). */
  allDayFrom?: number | undefined;
  allDayTo?: number | undefined;
}

/** Ask's narrowing of a search: sources, and the paired date bounds. */
export interface RecordFilters extends RecordBounds {
  sources?: readonly string[] | undefined;
}

/** Throws when a bound lacks its all-day twin: a caller that skipped `allDayKeyBounds`. */
function paired(b: RecordBounds): boolean {
  if ((b.from === undefined) !== (b.allDayFrom === undefined) || (b.to === undefined) !== (b.allDayTo === undefined))
    throw new Error('record-bounds-unpaired');
  return b.from !== undefined || b.to !== undefined;
}

/** Whether a hit satisfies the filters. */
export function passesRecordFilters(
  hit: { source: string; timestamp: number | null; allDay: boolean },
  filters: RecordFilters,
): boolean {
  if (filters.sources?.length && !filters.sources.includes(hit.source)) return false;
  if (!paired(filters)) return true;
  if (hit.timestamp === null) return false;
  const [from, to] = hit.allDay ? [filters.allDayFrom, filters.allDayTo] : [filters.from, filters.to];
  if (from !== undefined && hit.timestamp < from) return false;
  return to === undefined || hit.timestamp < to;
}

/** The bounds as one SQL condition over an alias with `timestamp` and `all_day` columns, or null when unbounded. */
export function recordBoundsSql(alias: string, b: RecordBounds): { sql: string; params: unknown[] } | null {
  if (!paired(b)) return null;
  const range = (lo: number | undefined, hi: number | undefined, params: unknown[]): string => {
    const parts: string[] = [];
    if (lo !== undefined) {
      parts.push(`${alias}.timestamp>=?`);
      params.push(lo);
    }
    if (hi !== undefined) {
      parts.push(`${alias}.timestamp<?`);
      params.push(hi);
    }
    return parts.join(' AND ');
  };
  const params: unknown[] = [];
  const timed = range(b.from, b.to, params);
  const allDay = range(b.allDayFrom, b.allDayTo, params);
  return {
    sql: `(${alias}.timestamp IS NOT NULL AND ((${alias}.all_day=0 AND ${timed}) OR (${alias}.all_day=1 AND ${allDay})))`,
    params,
  };
}
