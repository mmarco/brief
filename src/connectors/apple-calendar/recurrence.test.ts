import { describe, expect, it } from 'vitest';
import { ruleToRrule, seriesFromRules } from './recurrence';
import type { RawRecurrenceRule } from './native/index';

const rule = (over: Partial<RawRecurrenceRule> = {}): RawRecurrenceRule => ({
  frequency: 1,
  interval: 1,
  firstDayOfTheWeek: 0,
  daysOfTheWeek: [],
  daysOfTheMonth: [],
  daysOfTheYear: [],
  weeksOfTheYear: [],
  monthsOfTheYear: [],
  setPositions: [],
  endCount: null,
  endDateMs: null,
  ...over,
});

describe('EventKit recurrence rules', () => {
  it('serializes the shapes Calendar produces', () => {
    expect(ruleToRrule(rule())).toBe('RRULE:FREQ=WEEKLY');
    expect(ruleToRrule(rule({ frequency: 0, interval: 3 }))).toBe('RRULE:FREQ=DAILY;INTERVAL=3');
    // Weekly on Tuesday and Thursday, week starting Monday.
    expect(
      ruleToRrule(
        rule({
          daysOfTheWeek: [
            { dayOfTheWeek: 3, weekNumber: 0 },
            { dayOfTheWeek: 5, weekNumber: 0 },
          ],
          firstDayOfTheWeek: 2,
        }),
      ),
    ).toBe('RRULE:FREQ=WEEKLY;BYDAY=TU,TH;WKST=MO');
    // Monthly on the second Tuesday, and on the last weekday of the month.
    expect(ruleToRrule(rule({ frequency: 2, daysOfTheWeek: [{ dayOfTheWeek: 3, weekNumber: 2 }] }))).toBe(
      'RRULE:FREQ=MONTHLY;BYDAY=2TU',
    );
    expect(
      ruleToRrule(rule({ frequency: 2, daysOfTheWeek: [{ dayOfTheWeek: 6, weekNumber: -1 }], setPositions: [-1] })),
    ).toBe('RRULE:FREQ=MONTHLY;BYDAY=-1FR;BYSETPOS=-1');
    // Yearly on 25 December.
    expect(ruleToRrule(rule({ frequency: 3, daysOfTheMonth: [25], monthsOfTheYear: [12] }))).toBe(
      'RRULE:FREQ=YEARLY;BYMONTHDAY=25;BYMONTH=12',
    );
  });

  it('serializes both ways a rule ends', () => {
    expect(ruleToRrule(rule({ endCount: 10 }))).toBe('RRULE:FREQ=WEEKLY;COUNT=10');
    expect(ruleToRrule(rule({ endDateMs: Date.UTC(2026, 11, 25, 9, 30, 0) }))).toBe(
      'RRULE:FREQ=WEEKLY;UNTIL=20261225T093000Z',
    );
  });

  it('refuses a rule it cannot express rather than inventing one', () => {
    for (const bad of [
      rule({ frequency: 9 }),
      rule({ interval: 0 }),
      rule({ interval: 1.5 }),
      rule({ daysOfTheWeek: [{ dayOfTheWeek: 8, weekNumber: 0 }] }),
      rule({ firstDayOfTheWeek: 9 }),
      rule({ endCount: 10, endDateMs: 1 }),
      rule({ endCount: 0 }),
      rule({ endDateMs: Number.NaN }),
      rule({ daysOfTheMonth: [1.5] }),
    ])
      expect(ruleToRrule(bad)).toBeNull();
  });

  it('reports a series as unavailable when any of its rules is unavailable', () => {
    expect(seriesFromRules([], 5)).toBeNull();
    expect(seriesFromRules([rule()], 5)).toEqual({ state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: 5 });
    expect(seriesFromRules([rule(), rule({ frequency: 9 })], 5)).toEqual({ state: 'unavailable' });
    expect(seriesFromRules([rule({ frequency: 0 }), rule({ frequency: 2, daysOfTheMonth: [1] })], null)).toEqual({
      state: 'fetched',
      recurrence: ['RRULE:FREQ=DAILY', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=1'],
      updatedAt: null,
    });
  });
});
