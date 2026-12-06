import { describe, expect, it } from 'vitest';
import { formatLocal, parseBound, resolveBounds } from './dates';

const LISBON = 'Europe/Lisbon';

describe('date bounds', () => {
  it('reads a date alone as local midnight, across the 23-hour DST day', () => {
    const from = parseBound('2026-03-29', LISBON)!,
      to = parseBound('2026-03-30', LISBON)!;
    expect(from).toBe(Date.parse('2026-03-29T00:00:00Z')); // WET, UTC+0
    expect(to).toBe(Date.parse('2026-03-29T23:00:00Z')); // WEST, UTC+1
    expect(to - from).toBe(23 * 3_600_000);
  });

  it('reads a local date-time in the zone and an offset date-time as that instant', () => {
    expect(parseBound('2026-07-01T09:30', LISBON)).toBe(Date.parse('2026-07-01T08:30:00Z'));
    expect(parseBound('2026-07-01T09:30:00Z', LISBON)).toBe(Date.parse('2026-07-01T09:30:00Z'));
    expect(parseBound('2026-07-01T09:30:00-03:00', LISBON)).toBe(Date.parse('2026-07-01T12:30:00Z'));
  });

  it('refuses anything else', () => {
    for (const bad of ['yesterday', '2026-02-30', '2026-13-01', '01/02/2026', '2026-07-01T25:00', ''])
      expect(parseBound(bad, LISBON), bad).toBeNull();
  });

  it('names the bound at fault and requires from before to', () => {
    expect(resolveBounds({ from: 'last week' }, LISBON)).toEqual({ error: expect.stringContaining('from:') });
    expect(resolveBounds({ from: '2026-03-30', to: '2026-03-29' }, LISBON)).toEqual({
      error: 'from must be before to',
    });
    expect(resolveBounds({}, LISBON)).toEqual({});
  });

  it('formats an instant in local time with its offset', () => {
    expect(formatLocal(Date.parse('2026-03-29T00:30:00Z'), LISBON)).toBe('2026-03-29T00:30:00+00:00');
    expect(formatLocal(Date.parse('2026-03-29T23:30:00Z'), LISBON)).toBe('2026-03-30T00:30:00+01:00');
    expect(formatLocal(Date.parse('2026-09-22T14:00:00Z'), 'America/New_York')).toBe('2026-09-22T10:00:00-04:00');
    expect(formatLocal(Date.parse('2026-09-22T14:00:00Z'), 'Asia/Kolkata')).toBe('2026-09-22T19:30:00+05:30');
  });
});

it('refuses a bound past the last supported date with an error result, never a throw', () => {
  expect(resolveBounds({ from: '2026-01-01', to: '9999-12-31T23:00' }, 'America/New_York')).toEqual({
    error: 'from/to: dates must fall before 9999-12-31',
  });
  expect(resolveBounds({ from: '2026-10-03', to: '2026-10-04' }, 'America/New_York')).toMatchObject({
    allDayFrom: Date.UTC(2026, 9, 3),
    allDayTo: Date.UTC(2026, 9, 4),
  });
});
