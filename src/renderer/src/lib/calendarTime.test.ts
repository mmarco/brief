import { describe, expect, it } from 'vitest';
import { formatAllDayKey, formatCalendarWhen, zoneLine } from './calendarTime';
import { allDayKey } from '../../../shared/web/allDayDate';

const timed = (start: string, end: string, startZone: string | null, endZone: string | null) => ({
  allDay: false,
  start: Date.parse(start),
  end: Date.parse(end),
  startDate: null,
  endDate: null,
  startZone,
  endZone,
});
const allDay = (startDate: string, endDate: string) => ({
  allDay: true,
  start: null,
  end: null,
  startDate,
  endDate,
  startZone: null,
  endZone: null,
});

describe('calendar time', () => {
  it('shows all-day dates as dates, the end exclusive, without shifting a day', () => {
    expect(formatCalendarWhen(allDay('2026-09-19', '2026-09-20'), 'en-US')).toBe('Sat, Sep 19, 2026 (all day)');
    expect(formatCalendarWhen(allDay('2026-09-19', '2026-09-22'), 'en-US')).toBe(
      'Sat, Sep 19, 2026 – Mon, Sep 21, 2026 (all day)',
    );
    expect(formatCalendarWhen(allDay('2026-12-31', '2027-01-01'), 'en-US')).toBe('Thu, Dec 31, 2026 (all day)');
  });
  it('shows each end of a timed event in its own zone, and names the zones', () => {
    const when = timed('2026-09-19T13:00:00Z', '2026-09-19T14:00:00Z', 'America/New_York', 'Europe/London');
    const text = formatCalendarWhen(when, 'en-US');
    expect(text).toMatch(/9:00\s?AM EDT/);
    expect(text).toMatch(/3:00\s?PM GMT\+1/);
    expect(zoneLine(when)).toBe('Time zones: America/New_York → Europe/London');
    expect(zoneLine(timed('2026-09-19T13:00:00Z', '2026-09-19T14:00:00Z', 'Asia/Tokyo', 'Asia/Tokyo'))).toBe(
      'Time zone: Asia/Tokyo',
    );
    expect(zoneLine(allDay('2026-09-19', '2026-09-20'))).toBeNull();
  });
  it('falls back to UTC for an unknown zone and says so when there is no time', () => {
    expect(
      formatCalendarWhen(timed('2026-09-19T13:00:00Z', '2026-09-19T13:00:00Z', 'Mars/Olympus', null), 'en-US'),
    ).toMatch(/1:00\s?PM UTC/);
    expect(
      formatCalendarWhen({
        allDay: false,
        start: null,
        end: null,
        startDate: null,
        endDate: null,
        startZone: null,
        endZone: null,
      }),
    ).toBe('Time not recorded');
  });
  it("shows an all-day record's date key as its date, whatever the viewer's zone", () => {
    // UTC midnight of the 3rd would read as the evening of the 2nd west of UTC; the key is decoded, not converted.
    expect(formatAllDayKey(allDayKey('2026-10-03'), 'en-US')).toBe('Sat, Oct 3, 2026 (all day)');
    expect(formatAllDayKey(allDayKey('2027-01-01'), 'en-US')).toBe('Fri, Jan 1, 2027 (all day)');
  });
});
