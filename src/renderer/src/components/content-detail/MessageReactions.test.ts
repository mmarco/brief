// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { readerExamples } from '../../../preview/data/readerExamples';
import { MessageReactions } from './MessageReactions';

it('uses the same chips for personal and other reactions on a read-only copy', () => {
  const container = document.createElement('div');
  container.innerHTML = renderToStaticMarkup(
    createElement(MessageReactions, {
      detail: {
        ...readerExamples.slack,
        reactions: [
          { emoji: 'wave', by: ['You', 'Ada'], count: 2, self: true },
          { emoji: 'eyes', by: ['Ben'], count: 1, self: false },
        ],
      },
    }),
  );
  const chips = container.querySelectorAll('.message-reaction-chip');
  expect(chips).toHaveLength(2);
  expect(chips[0]?.hasAttribute('data-self')).toBe(true);
  expect(chips[1]?.hasAttribute('data-self')).toBe(false);
  expect(container.querySelectorAll('button')).toHaveLength(2);
  expect([...container.querySelectorAll('.message-reaction-chip__count')].map((el) => el.textContent)).toEqual([
    '2',
    '1',
  ]);
});
