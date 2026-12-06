/** restructure-people-three-tabs task 11: which messages a saved change moved between sections. */
import { expect, it } from 'vitest';
import type { AttentionPreview } from '../../../../shared/web/attention';
import { movedSummary, previewDiff } from './attentionPreviewDiff';

type Buckets = AttentionPreview['buckets'];

it('reports the ids that changed section and the one section that gained them', () => {
  const before: Buckets = [
    ['a', 'attention'],
    ['b', 'attention'],
    ['c', 'caught-up'],
    ['d', 'muted'],
  ];
  const after: Buckets = [
    ['a', 'muted'],
    ['b', 'muted'],
    ['c', 'caught-up'],
    ['d', 'muted'],
  ];
  expect(previewDiff(before, after)).toEqual({
    changed: [
      { id: 'a', was: 'attention', now: 'muted' },
      { id: 'b', was: 'attention', now: 'muted' },
    ],
    to: 'muted',
  });
});

it('names no section when two sections gained messages', () => {
  expect(
    previewDiff(
      [
        ['a', 'muted'],
        ['b', 'muted'],
      ],
      [
        ['a', 'attention'],
        ['b', 'caught-up'],
      ],
    ),
  ).toEqual({
    changed: [
      { id: 'a', was: 'muted', now: 'attention' },
      { id: 'b', was: 'muted', now: 'caught-up' },
    ],
    to: null,
  });
});

it('ignores an id that is in one list only, and reports nothing for equal lists', () => {
  expect(previewDiff([['a', 'attention']], [['b', 'muted']])).toEqual({ changed: [], to: null });
  const same: Buckets = [['a', 'attention']];
  expect(previewDiff(same, same)).toEqual({ changed: [], to: null });
});

it('summarizes the move for the notice and marks a capped comparison as a minimum', () => {
  const diff = previewDiff([['a', 'attention']], [['a', 'muted']]);
  expect(movedSummary(diff, false)).toEqual({ count: 1, to: 'muted', minimum: false });
  expect(movedSummary(diff, true)).toEqual({ count: 1, to: 'muted', minimum: true });
  expect(movedSummary({ changed: [], to: null }, true)).toEqual({ count: 0, to: null, minimum: true });
});
