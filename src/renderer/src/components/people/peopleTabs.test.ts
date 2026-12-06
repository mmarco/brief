import { expect, it } from 'vitest';
import { peopleSubtitle } from './PeopleTabs';

const review = { newSenders: 12, samePerson: 2, suggestedGroups: 1, total: 15, incomplete: false };
it('names the totals on every tab and the waiting decisions on Review only', () => {
  const totals = { people: 3511, services: 714 };
  expect(peopleSubtitle(totals, review, 'all')).toBe('3,511 people and 714 services');
  expect(peopleSubtitle(totals, review, 'review')).toBe('3,511 people and 714 services · 15 decisions wait for you');
  expect(peopleSubtitle({ people: 1, services: 1 }, { ...review, total: 1 }, 'review')).toBe(
    '1 person and 1 service · 1 decision waits for you',
  );
  expect(peopleSubtitle(null, { ...review, total: 0 }, 'review')).toBe('');
});
