import { describe, expect, it } from 'vitest';
import {
  coreDataToMs,
  localMidnightMs,
  startOfTodayLocal,
  zonedMidnightMs,
  civilDateAt,
  nextCivilDate,
  allDayKeyBounds,
} from './time.js';
import { allDayKey } from '../web/allDayDate.js';

const UTC = 'UTC';
const NY = 'America/New_York';
const TOKYO = 'Asia/Tokyo';

it('compares date-only calendar ranges using civil dates rather than UTC offsets', () => {
  expect(civilDateAt(Date.parse('2026-03-08T03:00:00Z'), NY)).toBe('2026-03-07');
  expect(nextCivilDate('2026-03-08')).toBe('2026-03-09');
  expect(nextCivilDate('2026-02-30')).toBeNull();
  expect(nextCivilDate('0050-12-31')).toBe('0051-01-01');
});

describe('startOfTodayLocal', () => {
  it('returns a unix-ms instant ≤ nowMs', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    expect(startOfTodayLocal(now, UTC)).toBeLessThanOrEqual(now);
  });

  it('UTC: midnight is 00:00:00.000Z', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const mid = startOfTodayLocal(now, UTC);
    expect(new Date(mid).toISOString()).toBe('2026-05-10T00:00:00.000Z');
  });

  it('America/New_York: midnight EDT is 04:00 UTC in May', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const mid = startOfTodayLocal(now, NY);
    expect(new Date(mid).toISOString()).toBe('2026-05-10T04:00:00.000Z');
  });

  it('America/New_York: midnight EST is 05:00 UTC in January', () => {
    const now = Date.parse('2026-01-15T15:00:00Z');
    const mid = startOfTodayLocal(now, NY);
    expect(new Date(mid).toISOString()).toBe('2026-01-15T05:00:00.000Z');
  });

  it('Asia/Tokyo: midnight JST is the prior UTC day at 15:00', () => {
    // 2026-05-10T15:23:45Z = 2026-05-11T00:23:45 in JST → start of today JST
    // is 2026-05-10T15:00:00Z.
    const now = Date.parse('2026-05-10T15:23:45Z');
    const mid = startOfTodayLocal(now, TOKYO);
    expect(new Date(mid).toISOString()).toBe('2026-05-10T15:00:00.000Z');
  });

  it('idempotent: passing the start instant back returns itself', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const mid = startOfTodayLocal(now, NY);
    expect(startOfTodayLocal(mid, NY)).toBe(mid);
  });

  it('uses the system tz when none provided', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const mid = startOfTodayLocal(now);
    expect(typeof mid).toBe('number');
    expect(mid).toBeLessThanOrEqual(now);
  });
});

describe('localMidnightMs', () => {
  it('returns the next local midnight strictly after nowMs', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const next = localMidnightMs(now, UTC);
    expect(next).toBeGreaterThan(now);
    expect(new Date(next).toISOString()).toBe('2026-05-11T00:00:00.000Z');
  });

  it('start + 1 day equals next midnight on a non-DST day (UTC)', () => {
    const now = Date.parse('2026-05-10T15:23:45Z');
    const start = startOfTodayLocal(now, UTC);
    const next = localMidnightMs(now, UTC);
    expect(next - start).toBe(24 * 60 * 60 * 1000);
  });

  it('America/New_York DST spring-forward: today is 23 hours', () => {
    // March 8, 2026 is the 2nd Sunday of March, DST starts at 02:00 local.
    const now = Date.parse('2026-03-08T15:00:00Z'); // 11:00 EDT
    const start = startOfTodayLocal(now, NY);
    const next = localMidnightMs(now, NY);
    expect(next - start).toBe(23 * 60 * 60 * 1000);
  });

  it('America/New_York DST fall-back: today is 25 hours', () => {
    // November 1, 2026 is the 1st Sunday of November, DST ends at 02:00 local.
    const now = Date.parse('2026-11-01T15:00:00Z'); // 10:00 EST after fallback
    const start = startOfTodayLocal(now, NY);
    const next = localMidnightMs(now, NY);
    expect(next - start).toBe(25 * 60 * 60 * 1000);
  });
});

describe('coreDataToMs', () => {
  it('converts the Mac/Core Data epoch to 2001-01-01T00:00:00Z', () => {
    expect(new Date(coreDataToMs(0)).toISOString()).toBe('2001-01-01T00:00:00.000Z');
  });

  it('converts a known recent timestamp', () => {
    // 2026-05-10T15:00:00Z is 794847600 seconds after 2001-01-01T00:00:00Z.
    const cf = (Date.parse('2026-05-10T15:00:00Z') - Date.parse('2001-01-01T00:00:00Z')) / 1000;
    expect(new Date(coreDataToMs(cf)).toISOString()).toBe('2026-05-10T15:00:00.000Z');
  });

  it('handles fractional seconds', () => {
    // 0.5s after Mac epoch.
    expect(coreDataToMs(0.5)).toBe(Date.parse('2001-01-01T00:00:00.500Z'));
  });

  it('returns 0 for non-finite input rather than NaN', () => {
    expect(coreDataToMs(Number.NaN)).toBe(0);
    expect(coreDataToMs(Number.POSITIVE_INFINITY)).toBe(0);
  });
});

describe('zonedMidnightMs', () => {
  it('is midnight of the date in the named zone', () => {
    expect(zonedMidnightMs('2026-09-19', 'UTC')).toBe(Date.UTC(2026, 8, 19));
    expect(zonedMidnightMs('2026-09-19', 'America/New_York')).toBe(Date.UTC(2026, 8, 19, 4));
    expect(zonedMidnightMs('2026-09-19', 'Asia/Tokyo')).toBe(Date.UTC(2026, 8, 18, 15));
  });
  it('follows DST: the offset before and after a transition', () => {
    // US DST ends 2026-11-01: midnight that day is still EDT (UTC-4), the next is EST (UTC-5).
    expect(zonedMidnightMs('2026-11-01', 'America/New_York')).toBe(Date.UTC(2026, 10, 1, 4));
    expect(zonedMidnightMs('2026-11-02', 'America/New_York')).toBe(Date.UTC(2026, 10, 2, 5));
    // Europe starts DST on 2026-03-29 at 01:00 UTC; midnight that day is still CET.
    expect(zonedMidnightMs('2026-03-29', 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 28, 23));
    expect(zonedMidnightMs('2026-03-30', 'Europe/Berlin')).toBe(Date.UTC(2026, 2, 29, 22));
  });
  it('handles far zones on both sides of the date line', () => {
    expect(zonedMidnightMs('2026-01-01', 'Pacific/Kiritimati')).toBe(Date.UTC(2025, 11, 31, 10));
    expect(zonedMidnightMs('2026-01-01', 'Pacific/Pago_Pago')).toBe(Date.UTC(2026, 0, 1, 11));
  });
  it('falls back to UTC for a null or unknown zone, and rejects a malformed date', () => {
    expect(zonedMidnightMs('2026-09-19', null)).toBe(Date.UTC(2026, 8, 19));
    expect(zonedMidnightMs('2026-09-19', 'Mars/Olympus')).toBe(Date.UTC(2026, 8, 19));
    expect(() => zonedMidnightMs('19/09/2026', 'UTC')).toThrow(RangeError);
  });
});

describe('allDayKeyBounds (start date only)', () => {
  const key = allDayKey;
  it('maps local-midnight bounds to the same dates', () => {
    const from = zonedMidnightMs('2026-10-03', NY),
      to = zonedMidnightMs('2026-10-04', NY);
    expect(allDayKeyBounds({ from, to }, NY)).toEqual({ from: key('2026-10-03'), to: key('2026-10-04') });
    const tFrom = zonedMidnightMs('2026-10-03', TOKYO),
      tTo = zonedMidnightMs('2026-10-04', TOKYO);
    expect(allDayKeyBounds({ from: tFrom, to: tTo }, TOKYO)).toEqual({
      from: key('2026-10-03'),
      to: key('2026-10-04'),
    });
  });

  it('rounds a mid-day bound up to the next date, whose midnight is the first inside it', () => {
    // 2026-10-03 14:00 in New York: the 3rd's midnight is before it, so the 3rd no longer starts inside.
    const midDay = Date.parse('2026-10-03T18:00:00Z');
    expect(allDayKeyBounds({ from: midDay }, NY)).toEqual({ from: key('2026-10-04') });
    expect(allDayKeyBounds({ to: midDay }, NY)).toEqual({ to: key('2026-10-04') });
  });

  it('keeps an event on its date for a Mac west of UTC', () => {
    const b = allDayKeyBounds({ from: zonedMidnightMs('2026-10-03', NY), to: zonedMidnightMs('2026-10-04', NY) }, NY);
    const oct3 = key('2026-10-03');
    expect(oct3 >= b.from! && oct3 < b.to!).toBe(true);
    const prev = allDayKeyBounds(
      { from: zonedMidnightMs('2026-10-02', NY), to: zonedMidnightMs('2026-10-03', NY) },
      NY,
    );
    expect(oct3 >= prev.from! && oct3 < prev.to!).toBe(false);
  });

  it('follows 23- and 25-hour days', () => {
    expect(
      allDayKeyBounds({ from: zonedMidnightMs('2026-03-08', NY), to: zonedMidnightMs('2026-03-09', NY) }, NY),
    ).toEqual({ from: key('2026-03-08'), to: key('2026-03-09') });
    expect(
      allDayKeyBounds({ from: zonedMidnightMs('2026-11-01', NY), to: zonedMidnightMs('2026-11-02', NY) }, NY),
    ).toEqual({ from: key('2026-11-01'), to: key('2026-11-02') });
  });

  it('keeps a date whose midnight a DST gap skips (America/Santiago, 2026-09-06 starts at 01:00)', () => {
    const SCL = 'America/Santiago';
    const from = Date.parse('2026-09-06T01:00:00-03:00'),
      to = Date.parse('2026-09-07T00:00:00-03:00');
    expect(allDayKeyBounds({ from, to }, SCL)).toEqual({ from: key('2026-09-06'), to: key('2026-09-07') });
    // A date-only bound resolves the missing midnight too, and selects the same date.
    const dateOnly = zonedMidnightMs('2026-09-06', SCL);
    expect(allDayKeyBounds({ from: dateOnly, to }, SCL)).toEqual({ from: key('2026-09-06'), to: key('2026-09-07') });
  });

  it('leaves out a bound that was not given', () => {
    expect(allDayKeyBounds({}, UTC)).toEqual({});
  });
});
