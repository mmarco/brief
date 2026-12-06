// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SlackReactionEmoji, SourceEmojiImage, reactionLabel } from './sourceEmoji.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ID = '0123456789abcdef0123456789abcdef';
let container: HTMLDivElement;
let root: Root;
let reduced = false;
let listeners: Array<(e: { matches: boolean }) => void> = [];
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  reduced = false;
  listeners = [];
  vi.stubGlobal(
    'matchMedia',
    vi.fn((query: string) => ({
      matches: query.includes('prefers-reduced-motion') && reduced,
      addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.push(l),
      removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => {
        listeners = listeners.filter((x) => x !== l);
      },
    })),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const render = (node: React.ReactElement) => act(() => root.render(node));
const h = React.createElement;
const img = () => container.querySelector('img');

describe('SourceEmojiImage', () => {
  it('shows the saved image with the code as alternative text and title, not draggable', () => {
    render(h(SourceEmojiImage, { name: 'chef-kiss', emoji: { image: ID, animated: false } }));
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}`);
    expect(img()?.getAttribute('alt')).toBe(':chef-kiss:');
    expect(img()?.getAttribute('title')).toBe(':chef-kiss:');
    expect(img()?.getAttribute('draggable')).toBe('false');
    expect(img()?.className).toBe('markdown-emoji');
  });

  // Review Focus 4: the file is missing or changed on disk.
  it('shows the code as text, with no image, when the image does not load', () => {
    render(h(SourceEmojiImage, { name: 'chef-kiss', emoji: { image: ID, animated: false } }));
    act(() => {
      img()!.dispatchEvent(new Event('error'));
    });
    expect(img()).toBeNull();
    expect(container.textContent).toBe(':chef-kiss:');
  });

  it('asks for the still of an animated image while reduced motion is on, and never for a static one', () => {
    reduced = true;
    render(h(SourceEmojiImage, { name: 'party-blob', emoji: { image: ID, animated: true } }));
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}?still=1`);
    render(h(SourceEmojiImage, { name: 'chef-kiss', emoji: { image: ID, animated: false } }));
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}`);
  });

  it('plays an animated image while reduced motion is off, and follows a change of the setting', () => {
    render(h(SourceEmojiImage, { name: 'party-blob', emoji: { image: ID, animated: true } }));
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}`);
    act(() => {
      for (const l of [...listeners]) l({ matches: true });
    });
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}?still=1`);
  });

  it('shows the character for an alias of a standard emoji', () => {
    render(h(SourceEmojiImage, { name: 'shipit-now', emoji: { char: '🚀' } }));
    expect(img()).toBeNull();
    expect(container.textContent).toBe('🚀');
  });
});

describe('SlackReactionEmoji', () => {
  const map = {
    'chef-kiss': { image: ID, animated: false },
    'shipit-now': { char: '🚀' },
    tada: { image: 'f'.repeat(32), animated: false },
  } as const;

  it.each([
    ['a standard name', '+1', '👍'],
    ['a standard name with a skin tone', '+1::skin-tone-3', '👍🏼'],
    ['a standard name that the map also holds', 'tada', '🎉'],
    ['an alias of a standard emoji', 'shipit-now', '🚀'],
    ['a custom name with no saved image', 'unknown-one', ':unknown-one:'],
    ['an emoji character', '👍', '👍'],
  ])('shows %s as text', (_label, name, text) => {
    render(h(SlackReactionEmoji, { name, emoji: map }));
    expect(img()).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it('shows a saved custom emoji as a small image, with or without a skin tone', () => {
    render(h(SlackReactionEmoji, { name: 'chef-kiss', emoji: map }));
    expect(img()?.className).toBe('reaction-emoji');
    expect(img()?.getAttribute('alt')).toBe(':chef-kiss:');
    render(h(SlackReactionEmoji, { name: 'chef-kiss::skin-tone-2', emoji: map }));
    expect(img()?.getAttribute('src')).toBe(`brief-emoji://e/${ID}`);
  });

  it('shows the code when no map is given', () => {
    render(h(SlackReactionEmoji, { name: 'chef-kiss' }));
    expect(img()).toBeNull();
    expect(container.textContent).toBe(':chef-kiss:');
  });

  it('labels a reaction with its emoji, a custom name in colons, and an emoji as it is', () => {
    expect(reactionLabel('+1')).toBe('👍');
    expect(reactionLabel('party-parrot')).toBe(':party-parrot:');
    expect(reactionLabel('👍')).toBe('👍');
    expect(reactionLabel('+1::skin-tone-3')).toBe('👍🏼');
    expect(reactionLabel('party-parrot::skin-tone-3')).toBe(':party-parrot::skin-tone-3:');
  });
});
