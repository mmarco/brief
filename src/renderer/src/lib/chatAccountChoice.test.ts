import { expect, it } from 'vitest';
import { accountShown, toggleAccountChoice } from './chatAccountChoice';

const accounts = [
  { accountId: 's1', source: 'slack' as const },
  { accountId: 's2', source: 'slack' as const },
  { accountId: 'w1', source: 'whatsapp' as const },
];
const choice = (sources: Array<'slack' | 'whatsapp' | 'imessage'>, hiddenAccountIds: string[] = []) => ({
  mode: 'chat' as const,
  sources,
  hiddenAccountIds,
});

it('shows an account when its source is selected and the account is not hidden', () => {
  expect(accountShown(choice(['slack'], ['s2']), 'slack', 's1')).toBe(true);
  expect(accountShown(choice(['slack'], ['s2']), 'slack', 's2')).toBe(false);
  expect(accountShown(choice(['whatsapp']), 'slack', 's1')).toBe(false);
});
it('hides a shown account and leaves the other choices alone', () => {
  expect(toggleAccountChoice(choice(['slack', 'whatsapp'], ['w1']), accounts, 'slack', 's1')).toEqual(
    choice(['slack', 'whatsapp'], ['w1', 's1']),
  );
});
it('shows a hidden account of a selected source again', () => {
  expect(toggleAccountChoice(choice(['slack'], ['s1', 's2']), accounts, 'slack', 's2')).toEqual(
    choice(['slack'], ['s1']),
  );
});
it('selects the source of a ticked account and shows only that account', () => {
  expect(toggleAccountChoice(choice(['whatsapp']), accounts, 'slack', 's2')).toEqual(
    choice(['whatsapp', 'slack'], ['s1']),
  );
});
it('keeps the mode it was given', () => {
  expect(toggleAccountChoice({ ...choice(['slack']), mode: 'brief' }, accounts, 'slack', 's1').mode).toBe('brief');
});
