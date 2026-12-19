import { describe, expect, it } from 'vitest';
import { inboxReadBounds, inboxDateBounds, parseInboxCustomMonths } from './inboxDateRange';

const now = new Date(2024, 4, 31, 14).getTime();
const time = (year: number, month: number, day: number) => new Date(year, month - 1, day).getTime();

describe('Inbox date ranges', () => {
  it.each([new Date(2026, 2, 9, 12), new Date(2026, 10, 2, 12)])(
    'uses 30 local dates across clock changes %s',
    (date) => {
      const from = new Date(date);
      from.setHours(0, 0, 0, 0);
      from.setDate(from.getDate() - 29);
      const before = new Date(date);
      before.setHours(24, 0, 0, 0);
      expect(inboxReadBounds(+date)).toEqual({ from: +from, before: +before });
    },
  );
  it('includes 14 local dates across the spring clock change', () => {
    expect(inboxDateBounds('14-days', new Date(2026, 2, 9, 12).getTime())).toEqual({
      from: time(2026, 2, 24),
      before: time(2026, 3, 10),
    });
  });

  it('includes today in the 30-day default', () => {
    expect(inboxDateBounds('30-days', now)).toEqual({ from: time(2024, 5, 2), before: time(2024, 6, 1) });
  });

  it('clamps calendar months to the last day of the target month', () => {
    expect(inboxDateBounds('3-months', now)).toEqual({ from: time(2024, 2, 29), before: time(2024, 6, 1) });
    expect(inboxDateBounds({ months: 1 }, now).from).toBe(time(2024, 4, 30));
    expect(inboxDateBounds('12-months', now).from).toBe(time(2023, 5, 31));
  });

  it('distinguishes the previous calendar year from year to date', () => {
    expect(inboxDateBounds('last-year', now)).toEqual({ from: time(2023, 1, 1), before: time(2024, 1, 1) });
    expect(inboxDateBounds('year-to-date', now)).toEqual({ from: time(2024, 1, 1), before: time(2024, 6, 1) });
  });

  it('accepts only positive whole months', () => {
    expect(parseInboxCustomMonths(' 2 ')).toBe(2);
    for (const invalid of ['', '0', '-1', '2.5', '1e2', '999999999999999999']) {
      expect(parseInboxCustomMonths(invalid)).toBeNull();
    }
  });
});
