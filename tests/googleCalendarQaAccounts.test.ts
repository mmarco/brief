import { expect, it } from 'vitest';
import { calendarQaAccounts } from '../e2e/helpers/calendarQaAccounts';

it('requires explicit independent accounts for each requested live check', () => {
  expect(() => calendarQaAccounts({})).toThrow();
  const first = { BRIEF_GOOGLE_CALENDAR_QA_ACCOUNT: 'first@example.invalid' };
  expect(calendarQaAccounts(first)).toEqual({ first: 'first@example.invalid' });
  const second = { ...first, BRIEF_GOOGLE_SECOND_ACCOUNT_QA: '1' };
  expect(() => calendarQaAccounts(second)).toThrow();
  expect(() =>
    calendarQaAccounts({ ...second, BRIEF_GOOGLE_CALENDAR_QA_SECOND_ACCOUNT: first.BRIEF_GOOGLE_CALENDAR_QA_ACCOUNT }),
  ).toThrow();
  expect(
    calendarQaAccounts({ ...second, BRIEF_GOOGLE_CALENDAR_QA_SECOND_ACCOUNT: 'second@example.invalid' }).second,
  ).toBe('second@example.invalid');
});
