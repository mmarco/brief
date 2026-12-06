// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TruncatedText } from './TruncatedText.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = '0123456789abcdef0123456789abcdef';
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const props = {
  dialect: 'slack' as const,
  lines: 4 as const,
  excerptTruncated: true,
  onToggle: vi.fn(),
  href: '/content/r1',
  onOpen: vi.fn(),
};

const show = (extra: Partial<Parameters<typeof TruncatedText>[0]> & { text: string }) =>
  act(() => root.render(React.createElement(TruncatedText, { ...props, expanded: false, full: undefined, ...extra })));

// add-slack-custom-emoji-images D6: a Contact's conversation row shows a Slack excerpt's saved custom emoji.
it('shows a saved custom emoji of the excerpt as an image', () => {
  show({ text: 'Thanks :chef-kiss: :other:', emoji: { 'chef-kiss': { image: ID, animated: false } } });
  expect(container.querySelector('img.markdown-emoji')?.getAttribute('alt')).toBe(':chef-kiss:');
  expect(container.querySelector('.markdown-viewer')?.textContent).toBe('Thanks  :other:');
});

it('shows the whole text with its own map after Show more', () => {
  show({
    text: 'Thanks :chef-kiss:',
    expanded: true,
    full: { state: 'ready', text: 'Thanks :chef-kiss: and later :party-blob:' },
    emoji: { 'chef-kiss': { image: ID, animated: false } },
    fullEmoji: {
      'chef-kiss': { image: ID, animated: false },
      'party-blob': { image: 'f'.repeat(32), animated: true },
    },
  });
  expect([...container.querySelectorAll('img.markdown-emoji')].map((i) => i.getAttribute('alt'))).toEqual([
    ':chef-kiss:',
    ':party-blob:',
  ]);
});

it('mounts no image when no map is given', () => {
  show({ text: 'Thanks :chef-kiss:' });
  expect(container.querySelector('img')).toBeNull();
});
