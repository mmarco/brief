/** The one list-date rule: today's time, Yesterday, the day, or the day and year; never seconds. */
import { describe, expect, it } from 'vitest';
import { formatDay, formatListDate, formatRecordDate } from './listDate';
import { allDayKey } from '../../../shared/web/allDayDate';

const local = (y: number, m: number, d: number, h = 0, min = 0): number => new Date(y, m - 1, d, h, min).getTime();
const NOW = local(2026, 9, 30, 15, 0);

describe('formatListDate', () => {
  it('shows the time alone for today, even just after midnight', () => {
    expect(formatListDate(local(2026, 9, 30, 0, 5), false, NOW, 'en-US')).toBe('12:05 AM');
  });
  it('says Yesterday for yesterday, even just before midnight', () => {
    expect(formatListDate(local(2026, 9, 29, 23, 59), false, NOW, 'en-US')).toBe('Yesterday');
  });
  it('shows the day for earlier this year and never the time alone', () => {
    expect(formatListDate(local(2026, 9, 27, 21, 14), false, NOW, 'en-US')).toBe('Sep 27');
  });
  it('adds the year for an older record', () => {
    expect(formatListDate(local(2025, 9, 24), false, NOW, 'en-US')).toBe('Sep 24, 2025');
  });
  it('counts calendar days across a DST change', () => {
    // US clocks move back on 2026-11-01; a day before and after is still one day.
    const after = local(2026, 11, 2, 9);
    expect(formatListDate(local(2026, 11, 1, 9), false, after, 'en-US')).toBe('Yesterday');
  });
  it('shows nothing for a missing time', () => {
    expect(formatListDate(Number.NaN, false, NOW, 'en-US')).toBe('');
  });
  it('shows an all-day record as its date, without zone arithmetic', () => {
    expect(formatListDate(allDayKey('2026-10-02'), true, NOW, 'en-US')).toBe('Oct 2');
    expect(formatListDate(allDayKey('2025-12-31'), true, NOW, 'en-US')).toBe('Dec 31, 2025');
  });
});

describe('formatRecordDate', () => {
  it('shows the weekday, date and minute, never seconds', () => {
    expect(formatRecordDate(local(2026, 9, 30, 23, 38) + 48_000, false, 'en-US')).toBe('Wed, Sep 30, 2026 · 11:38 PM');
  });
  it('shows an all-day record as its date alone', () => {
    expect(formatRecordDate(allDayKey('2026-10-02'), true, 'en-US')).toBe('Fri, Oct 2, 2026 · All day');
  });
  it('shows nothing for a missing time', () => {
    expect(formatRecordDate(Number.NaN, false, 'en-US')).toBe('');
  });
});

describe('formatDay', () => {
  it('shows the day without a time', () => {
    expect(formatDay(local(2025, 9, 30, 18, 5), 'en-US')).toBe('Sep 30, 2025');
  });
});
