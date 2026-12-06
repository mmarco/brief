import { describe, expect, it } from 'vitest';
import { allDayKey, dateOfAllDayKey } from './allDayDate';

describe('all-day date key', () => {
  it('is UTC midnight of the date and round-trips', () => {
    expect(allDayKey('2026-10-03')).toBe(Date.UTC(2026, 9, 3));
    for (const date of ['2026-10-03', '2026-12-31', '2027-01-01', '2028-02-29', '1999-03-01'])
      expect(dateOfAllDayKey(allDayKey(date))).toBe(date);
  });

  it('keeps years 0-99 as written, never 1900-1999 (a birthday with a placeholder year)', () => {
    for (const date of ['0001-01-01', '0050-06-15', '0099-12-31', '0000-02-29'])
      expect(dateOfAllDayKey(allDayKey(date))).toBe(date);
    expect(allDayKey('0050-06-15')).toBeLessThan(allDayKey('1950-06-15'));
  });

  it('orders by date', () => {
    expect(allDayKey('2026-02-28')).toBeLessThan(allDayKey('2026-03-01'));
    expect(allDayKey('2026-03-01') - allDayKey('2026-02-28')).toBe(86_400_000);
  });

  it('refuses a malformed or impossible date', () => {
    for (const bad of ['2026-10-3', '2026/10/03', '2026-02-30', '2027-02-29', '2026-13-01', '', '2026-10-03T00:00'])
      expect(() => allDayKey(bad)).toThrow(RangeError);
  });
});
