/**
 * EventKit recurrence rules → RFC 5545 RRULE lines.
 *
 * EventKit publishes no RRULE string: `EKRecurrenceRule` is a bag of
 * structured fields, and the binding hands them over as numbers (§2,
 * `RawRecurrenceRule`). This module is the only place that turns them into
 * text, and it refuses rather than guesses — a rule it cannot express
 * completely becomes `{ state: 'unavailable' }`, which the repository stores as
 * such and the detail view reports honestly. An invented rule would be worse
 * than a missing one: it would read as fact.
 *
 * Pure: no I/O, no clock, no native objects.
 */
import type { RawRecurrenceRule } from './native/index.js';
import type { AppleCalendarSeries } from '../../source/contract.js';

/** EKRecurrenceFrequency raw values. */
const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const;
/** EKWeekday: 1 Sunday … 7 Saturday. */
const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'] as const;

const integers = (values: readonly number[]): string | null => {
  const out: string[] = [];
  for (const value of values) {
    if (!Number.isInteger(value)) return null;
    out.push(String(value));
  }
  return out.length === 0 ? null : out.join(',');
};

/** `YYYYMMDDTHHMMSSZ`, the only UNTIL form RFC 5545 allows with a UTC start. */
function until(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const iso = new Date(ms).toISOString();
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) return null;
  return `${iso.slice(0, 19).replace(/[-:]/g, '')}Z`;
}

/**
 * One rule as an `RRULE:` line, or null when any part of it cannot be
 * expressed — an unknown frequency or weekday, a non-integer interval, or an
 * end date outside the representable range.
 */
export function ruleToRrule(rule: RawRecurrenceRule): string | null {
  const frequency = FREQUENCIES[rule.frequency];
  if (frequency === undefined) return null;
  if (!Number.isInteger(rule.interval) || rule.interval < 1) return null;
  const parts = [`FREQ=${frequency}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);

  if (rule.daysOfTheWeek.length > 0) {
    const days: string[] = [];
    for (const day of rule.daysOfTheWeek) {
      const name = WEEKDAYS[day.dayOfTheWeek - 1];
      if (name === undefined) return null;
      if (!Number.isInteger(day.weekNumber)) return null;
      // A positioned day ("the second Tuesday") carries its ordinal.
      days.push(day.weekNumber === 0 ? name : `${day.weekNumber}${name}`);
    }
    parts.push(`BYDAY=${days.join(',')}`);
  }
  for (const [name, values] of [
    ['BYMONTHDAY', rule.daysOfTheMonth],
    ['BYYEARDAY', rule.daysOfTheYear],
    ['BYWEEKNO', rule.weeksOfTheYear],
    ['BYMONTH', rule.monthsOfTheYear],
    ['BYSETPOS', rule.setPositions],
  ] as const) {
    if (values.length === 0) continue;
    const list = integers(values);
    if (list === null) return null;
    parts.push(`${name}=${list}`);
  }
  if (rule.firstDayOfTheWeek !== 0) {
    const start = WEEKDAYS[rule.firstDayOfTheWeek - 1];
    if (start === undefined) return null;
    parts.push(`WKST=${start}`);
  }
  // A rule ends after a count or on a date, never both.
  if (rule.endCount !== null && rule.endDateMs !== null) return null;
  if (rule.endCount !== null) {
    if (!Number.isInteger(rule.endCount) || rule.endCount < 1) return null;
    parts.push(`COUNT=${rule.endCount}`);
  } else if (rule.endDateMs !== null) {
    const stamp = until(rule.endDateMs);
    if (stamp === null) return null;
    parts.push(`UNTIL=${stamp}`);
  }
  return `RRULE:${parts.join(';')}`;
}

/**
 * The series value stored with an occurrence. An event with no rules has no
 * series to describe (`null`); a recurring event whose rules cannot all be
 * expressed is `unavailable`, never a partial list.
 */
export function seriesFromRules(
  rules: readonly RawRecurrenceRule[],
  updatedAt: number | null,
): AppleCalendarSeries | null {
  if (rules.length === 0) return null;
  const lines: string[] = [];
  for (const rule of rules) {
    const line = ruleToRrule(rule);
    if (line === null) return { state: 'unavailable' };
    lines.push(line);
  }
  return { state: 'fetched', recurrence: lines, updatedAt };
}
