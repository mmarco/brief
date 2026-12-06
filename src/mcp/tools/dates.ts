/**
 * Date bounds for the Brief tools. The model supplies ISO 8601 text; Brief
 * computes instants in code through src/shared/node/time.ts, correct across DST.
 *
 *   "2026-03-29"            local midnight in the Mac's zone
 *   "2026-03-29T09:30"      that wall-clock time in the Mac's zone
 *   "2026-03-29T09:30:00Z"  / "+01:00"  that exact instant
 *
 * `from` is inclusive and `to` exclusive.
 */
import { allDayKeyBounds, wallClockToMs, zonedMidnightMs } from '../../shared/node/time';

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Unix ms for one bound, or null when the text is not a valid ISO date or date-time. */
export function parseBound(text: string, zone: string): number | null {
  const value = text.trim();
  const date = DATE.exec(value);
  if (date) {
    if (!validDate(Number(date[1]), Number(date[2]), Number(date[3]))) return null;
    return zonedMidnightMs(value, zone);
  }
  const local = LOCAL.exec(value);
  if (local) {
    const [year, month, day, hour, minute, second] = local.slice(1, 7).map((n) => Number(n ?? 0)) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    if (!validDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
    return wallClockToMs({ year, month, day, hour, minute, second }, zone);
  }
  if (INSTANT.test(value)) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function validDate(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

/**
 * The instants, plus the all-day date keys they select (fix-all-day-calendar-dates):
 * an all-day record matches by its start date, whose local midnight must lie
 * in [from, to) (src/db/recordBounds.ts).
 */
export type Bounds = { from?: number; to?: number; allDayFrom?: number; allDayTo?: number };

/** Both bounds, or an error naming the argument at fault. */
export function resolveBounds(
  input: { from?: string | undefined; to?: string | undefined },
  zone: string,
): Bounds | { error: string } {
  const out: Bounds = {};
  for (const key of ['from', 'to'] as const) {
    const text = input[key];
    if (text === undefined) continue;
    const ms = parseBound(text, zone);
    if (ms === null)
      return { error: `${key}: expected an ISO 8601 date (YYYY-MM-DD) or date-time, got ${JSON.stringify(text)}` };
    out[key] = ms;
  }
  if (out.from !== undefined && out.to !== undefined && !(out.from < out.to))
    return { error: 'from must be before to' };
  // A bound past the last supported date (a to after local midnight on 9999-12-31) has no all-day key.
  let keys: { from?: number; to?: number };
  try {
    keys = allDayKeyBounds(out, zone);
  } catch (err) {
    if (err instanceof RangeError) return { error: 'from/to: dates must fall before 9999-12-31' };
    throw err;
  }
  if (keys.from !== undefined) out.allDayFrom = keys.from;
  if (keys.to !== undefined) out.allDayTo = keys.to;
  return out;
}

/** Local ISO 8601 with the zone's offset, e.g. 2026-09-22T10:15:00-04:00. */
export function formatLocal(ms: number, zone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  const offsetMin = Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const sign = offsetMin < 0 ? '-' : '+';
  return `${pad(get('year'), 4)}-${pad(get('month'))}-${pad(get('day'))}T${pad(get('hour'))}:${pad(get('minute'))}:${pad(get('second'))}${sign}${pad(Math.floor(Math.abs(offsetMin) / 60))}:${pad(Math.abs(offsetMin) % 60)}`;
}
