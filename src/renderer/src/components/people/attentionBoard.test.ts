/** restructure-people-three-tabs tasks 6.2 and 8: the pure rules of the Groups list and the board. */
import { describe, expect, it } from 'vitest';
import type { AttentionGroupRow, AttentionGroupsView, AttentionSources } from '../../../../shared/web/attention';
import { boardColumns, changeNotice, groupAttentionText, groupFacts, temporaryRecord } from './attentionBoard';

const row = (over: Partial<AttentionGroupRow> & { id: string; name: string }): AttentionGroupRow => ({
  level: 'priorities',
  count: 0,
  exceptions: 0,
  ...over,
});
const view = (rows: AttentionGroupRow[]): AttentionGroupsView =>
  ({ view: {} as AttentionGroupsView['view'], rows, nextCursor: null }) as AttentionGroupsView;

describe('boardColumns', () => {
  const rows = [
    row({ id: 'favorites', name: 'Favorites', level: 'always', count: 3 }),
    row({ id: 'g-work', name: 'Work VIPs', level: 'always', count: 5, origin: 'local' }),
    row({ id: 'g-family', name: 'Family', level: 'always', count: 9, origin: 'local' }),
    row({ id: 'g-club', name: 'Book club', level: 'priorities', count: 6, origin: 'local' }),
    row({
      id: 'imported:google-contacts:a:coworkers',
      name: 'Coworkers',
      level: 'priorities',
      count: 42,
      origin: 'imported',
      source: 'google-contacts',
      accountKey: 'me@example.test',
      readOnly: true,
    }),
    row({ id: 'services', name: 'Services', level: 'never', count: 714 }),
    row({ id: 'everyone', name: 'Everyone else', level: 'priorities', count: 1391 }),
    row({ id: 'unknown', name: 'Unknown', level: 'never', count: 2108 }),
  ];
  const columns = boardColumns(view(rows));

  it('puts built-in sets first, then local Groups in rank order, then imported Groups', () => {
    expect(columns.always.map((card) => card.name)).toEqual(['Favorites', 'Work VIPs', 'Family']);
    expect(columns.priorities.map((card) => card.name)).toEqual(['Everyone else you know', 'Book club', 'Coworkers']);
    expect(columns.never.map((card) => card.name)).toEqual(['Unknown', 'Services']);
    expect(columns.priorities.map((card) => card.kind)).toEqual(['everyone', 'local', 'imported']);
    expect(columns.always[0]).toMatchObject({ key: 'favorites', count: 3, level: 'always' });
  });

  it('allows only what the origin permits', () => {
    const can = (name: string) =>
      Object.values(columns)
        .flat()
        .find((card) => card.name === name)!.can;
    expect(can('Favorites')).toEqual({ addMember: true, removeMember: true, rename: false, remove: false });
    expect(can('Family')).toEqual({ addMember: true, removeMember: true, rename: true, remove: true });
    for (const name of ['Everyone else you know', 'Unknown', 'Services', 'Coworkers'])
      expect(can(name)).toEqual({ addMember: false, removeMember: false, rename: false, remove: false });
  });

  it('labels a card only when two Groups share a name', () => {
    expect(
      Object.values(columns)
        .flat()
        .every((card) => card.label === undefined),
    ).toBe(true);
    const twins = boardColumns(
      view([
        row({ id: 'g1', name: 'Product team', origin: 'local' }),
        row({
          id: 'imported:google-contacts:a:p',
          name: 'product team',
          origin: 'imported',
          source: 'google-contacts',
          accountKey: 'me@example.test',
        }),
        row({ id: 'g2', name: 'Family', origin: 'local' }),
      ]),
    ).priorities;
    expect(twins.map((card) => [card.name, card.label])).toEqual([
      ['Product team', 'Your group'],
      ['Family', undefined],
      ['product team', 'Google Contacts · me@example.test'],
    ]);
  });

  it('gives every level a column, empty or not', () => {
    expect(boardColumns(view([]))).toEqual({ always: [], priorities: [], never: [] });
  });
});

describe('groupFacts and groupAttentionText', () => {
  it('names the people count and the origin', () => {
    expect(groupFacts(row({ id: 'g', name: 'Family', count: 9, origin: 'local' }))).toBe('9 people · your group');
    expect(groupFacts(row({ id: 'g', name: 'Solo', count: 1, origin: 'local' }))).toBe('1 person · your group');
    expect(
      groupFacts(
        row({ id: 'i', name: 'Coworkers', count: 42, origin: 'imported', source: 'google-contacts', memberTotal: 45 }),
      ),
    ).toBe('42 people · from Google Contacts, members managed there · 45 at the source');
    expect(
      groupFacts(
        row({ id: 'i', name: 'Old', count: 2, origin: 'imported', source: 'apple-contacts', unresolvedCount: 3 }),
      ),
    ).toBe('2 people · from Apple Contacts, members managed there · 3 not matched to a Contact');
  });
  it('names the level and the people handled differently', () => {
    expect(groupAttentionText(row({ id: 'g', name: 'Family', level: 'always', exceptions: 1 }))).toBe(
      'Always · 1 person handled differently',
    );
    expect(groupAttentionText(row({ id: 'g', name: 'Family', level: 'priorities', exceptions: 3 }))).toBe(
      'By priority · 3 people handled differently',
    );
    expect(groupAttentionText(row({ id: 'g', name: 'Family', level: 'never' }))).toBe('Never');
  });
});

describe('changeNotice', () => {
  it('says what changed, with no pronoun', () => {
    expect(
      changeNotice(
        { target: 'contact', id: 'c', name: 'Olivia Park', before: null, after: 'never' },
        { count: 2, to: 'muted', minimum: false },
      ),
    ).toBe('Olivia Park is set to Never. 2 messages from this week moved to Muted by rule.');
    expect(changeNotice({ target: 'contact', id: 'c', name: 'Tom Keller', before: 'never', after: null }, null)).toBe(
      'Tom Keller follows the group rules again.',
    );
    expect(
      changeNotice(
        { target: 'group', id: 'g', name: 'Vendors', before: 'never', after: 'always' },
        { count: 1, to: 'attention', minimum: false },
      ),
    ).toBe('Vendors is moved to Always. 1 message from this week moved to Needs your attention.');
    // "One name on all surfaces": the notice names the second section For your information.
    expect(
      changeNotice(
        { target: 'group', id: 'g', name: 'Vendors', before: 'never', after: 'priorities' },
        { count: 3, to: 'caught-up', minimum: false },
      ),
    ).toBe('Vendors is moved to By priority. 3 messages from this week moved to For your information.');
  });
  it('reports a minimum and a mixed move honestly', () => {
    expect(
      changeNotice(
        { target: 'group', id: 'g', name: 'Vendors', before: 'never', after: 'priorities' },
        { count: 40, to: null, minimum: true },
      ),
    ).toBe('Vendors is moved to By priority. At least 40 messages from this week changed section.');
    expect(
      changeNotice(
        { target: 'contact', id: 'c', name: 'Ana Lima', before: null, after: 'always' },
        { count: 0, to: null, minimum: false },
      ),
    ).toBe('Ana Lima is set to Always.');
  });
});

describe('temporaryRecord', () => {
  const sources = (rows: AttentionSources['rows'], level: AttentionSources['level']): AttentionSources => ({
    contactId: 'c',
    level,
    afterReset: level,
    rows,
    rule: null,
  });
  it('offers the two other levels in column order', () => {
    expect(
      temporaryRecord(sources([{ source: { kind: 'everyone' }, level: 'priorities', decides: true }], 'priorities')),
    ).toEqual({ level: 'priorities', others: ['always', 'never'] });
    expect(temporaryRecord(sources([{ source: { kind: 'unknown' }, level: 'never', decides: true }], 'never'))).toEqual(
      { level: 'never', others: ['always', 'priorities'] },
    );
  });
  it('is the existing row for a personal choice and missing for no Contact', () => {
    expect(
      temporaryRecord(
        sources(
          [
            { source: { kind: 'personal' }, level: 'never', decides: true },
            { source: { kind: 'everyone' }, level: 'priorities', decides: false },
          ],
          'never',
        ),
      ),
    ).toBe('existing');
    expect(temporaryRecord(null)).toBe('missing');
  });
});
