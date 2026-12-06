// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SlackEmojiListItem } from '../../../../shared/web/sourceEmoji';
import { SlackPreview, slackCatalogEmojiMap } from './SlackComposeTools';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const host = document.createElement('div');
let root: Root;
afterEach(() => {
  if (root) act(() => root.unmount());
  host.replaceChildren();
});
it('presents an inert Slack-format preview of the draft', async () => {
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(SlackPreview, {
        body: 'Hi @Ada *ship it*',
        composition: { version: 1, mentions: [{ start: 3, end: 7, userId: 'UADA', label: 'Ada' }] },
      }),
    ),
  );
  const preview = host.querySelector('[aria-label="Slack preview"]');
  expect(preview).not.toBeNull();
  expect(preview!.textContent).toContain('ship it');
  // The panel draws no controls: the composer's footer Preview icon toggles it.
  expect(host.querySelectorAll('button')).toHaveLength(0);
});

// add-emoji-reactions-and-picker group 3: the preview draws the draft workspace's custom emoji.
const image = 'b'.repeat(32);
const catalog: SlackEmojiListItem[] = [
  { name: 'shipit', image, animated: false, aliasChar: null },
  { name: 'yay', image: null, animated: false, aliasChar: '🎉' },
  { name: 'pending-one', image: null, animated: false, aliasChar: null },
  // A custom emoji with a standard name: the standard emoji wins, as in message bodies.
  { name: 'tada', image: 'c'.repeat(32), animated: false, aliasChar: null },
];
it('maps the catalog to the saved images and alias characters, without names that show as typed', () => {
  expect(slackCatalogEmojiMap(undefined)).toBeUndefined();
  const map = slackCatalogEmojiMap(catalog)!;
  expect(map).toEqual({ shipit: { image, animated: false }, yay: { char: '🎉' } });
  // A name such as __proto__ is an own entry, not the object's prototype.
  const odd = slackCatalogEmojiMap([{ name: '__proto__', image, animated: true, aliasChar: null }])!;
  expect(Object.hasOwn(odd, '__proto__')).toBe(true);
});
it('the preview of :shipit: draws the saved image of the draft workspace and :unknown-one: as typed', async () => {
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(SlackPreview, {
        body: 'Done :shipit: :yay: :pending-one: :unknown-one:',
        composition: null,
        emoji: slackCatalogEmojiMap(catalog),
      }),
    ),
  );
  const preview = host.querySelector('[aria-label="Slack preview"]')!;
  const images = [...preview.querySelectorAll('img')];
  expect(images.map((img) => [img.getAttribute('src'), img.alt])).toEqual([[`brief-emoji://e/${image}`, ':shipit:']]);
  expect(preview.textContent).toContain('🎉');
  expect(preview.textContent).toContain(':pending-one:');
  expect(preview.textContent).toContain(':unknown-one:');
});
