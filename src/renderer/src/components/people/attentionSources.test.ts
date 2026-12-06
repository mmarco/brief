/** restructure-people-three-tabs task 7: the rows and the rule line of the attention source tooltip. */
import { describe, expect, it } from 'vitest';
import type { AttentionSources } from '../../../../shared/web/attention';
import { attentionRuleLine, tooltipRows } from './attentionSources';

const group = (name: string) => ({ kind: 'group' as const, groupId: name, name, rank: 1 });
const jonas: AttentionSources = {
  contactId: 'jonas',
  level: 'priorities',
  afterReset: 'always',
  rule: 'personal',
  rows: [
    { source: { kind: 'personal' }, level: 'priorities', decides: true },
    { source: { kind: 'favorites' }, level: 'always', decides: false },
    { source: group('Design team'), level: 'always', decides: false },
  ],
};

describe('attentionRuleLine', () => {
  it('states the rule that decided', () => {
    expect(attentionRuleLine('personal')).toBe('A choice for one person comes first.');
    expect(attentionRuleLine('favorites')).toBe('Favorites come before groups.');
    expect(attentionRuleLine('group')).toBe('The most attentive group applies.');
    expect(attentionRuleLine('unknown')).toBe('An unknown sender stays muted until you review them.');
    expect(attentionRuleLine(null)).toBeNull();
  });
});

describe('tooltipRows', () => {
  it('shows the current level with the personal choice deciding', () => {
    expect(tooltipRows(jonas, 'current', 'Jonas Berg')).toEqual({
      title: 'By priority',
      level: 'priorities',
      rows: [
        { name: 'Set for Jonas', level: 'By priority', decides: true },
        { name: 'Favorites', level: 'Always', decides: false },
        { name: 'Design team', level: 'Always', decides: false },
      ],
      line: 'A choice for one person comes first.',
    });
  });

  it('shows the level after reset without the personal choice', () => {
    expect(tooltipRows(jonas, 'after-reset', 'Jonas Berg')).toEqual({
      title: 'Always after reset',
      level: 'always',
      rows: [
        { name: 'Favorites', level: 'Always', decides: true },
        { name: 'Design team', level: 'Always', decides: false },
      ],
      line: 'Favorites come before groups.',
    });
  });

  it('names the most attentive Group between two Groups', () => {
    expect(
      tooltipRows(
        {
          contactId: 'sam',
          level: 'always',
          afterReset: 'always',
          rule: 'group',
          rows: [
            { source: group('Family'), level: 'always', decides: true },
            { source: group('Book club'), level: 'priorities', decides: false },
          ],
        },
        'current',
        'Sam Okafor',
      ),
    ).toMatchObject({ title: 'Always', line: 'The most attentive group applies.' });
  });

  it('shows one row and no rule line for one source, in both modes', () => {
    const olivia: AttentionSources = {
      contactId: 'olivia',
      level: 'priorities',
      afterReset: 'priorities',
      rule: null,
      rows: [{ source: { kind: 'everyone' }, level: 'priorities', decides: true }],
    };
    expect(tooltipRows(olivia, 'current', 'Olivia Park')).toEqual({
      title: 'By priority',
      level: 'priorities',
      rows: [{ name: 'Everyone else', level: 'By priority', decides: true }],
      line: null,
    });
    // A personal choice over one inherited source: after reset only that source is left.
    const tom: AttentionSources = {
      contactId: 'tom',
      level: 'never',
      afterReset: 'priorities',
      rule: 'personal',
      rows: [
        { source: { kind: 'personal' }, level: 'never', decides: true },
        { source: { kind: 'everyone' }, level: 'priorities', decides: false },
      ],
    };
    expect(tooltipRows(tom, 'after-reset', 'Tom Keller')).toEqual({
      title: 'By priority after reset',
      level: 'priorities',
      rows: [{ name: 'Everyone else', level: 'By priority', decides: true }],
      line: null,
    });
  });

  it('keeps the Unknown default first for an unknown sender', () => {
    expect(
      tooltipRows(
        {
          contactId: 'x',
          level: 'never',
          afterReset: 'never',
          rule: 'unknown',
          rows: [
            { source: { kind: 'unknown' }, level: 'never', decides: true },
            { source: { kind: 'favorites' }, level: 'always', decides: false },
          ],
        },
        'current',
        '+1 555 0171',
      ),
    ).toMatchObject({
      rows: [
        { name: 'Unknown senders', level: 'Never', decides: true },
        { name: 'Favorites', level: 'Always', decides: false },
      ],
      line: 'An unknown sender stays muted until you review them.',
    });
  });
});
