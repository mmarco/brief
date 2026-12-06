// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { navigationShortcutDelta } from './navigationShortcuts.js';

afterEach(() => {
  document.body.replaceChildren();
});

function key(target: Element, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 'ArrowLeft',
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

describe('navigationShortcutDelta', () => {
  it('accepts exactly the two unconsumed Meta arrows', () => {
    expect(navigationShortcutDelta(key(document.body))).toBe(-1);
    expect(navigationShortcutDelta(key(document.body, { key: 'ArrowRight' }))).toBe(1);
    for (const init of [
      { key: 'ArrowUp' },
      { metaKey: false },
      { shiftKey: true },
      { altKey: true },
      { ctrlKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      expect(navigationShortcutDelta(key(document.body, init))).toBeNull();
    const consumed = key(document.body);
    consumed.preventDefault();
    expect(navigationShortcutDelta(consumed)).toBeNull();
  });

  it.each(['input', 'textarea', 'select', '[role="textbox"]', '[contenteditable="true"]'])(
    'leaves editable descendants of %s alone',
    (selector) => {
      const owner = selector.startsWith('[') ? document.createElement('div') : document.createElement(selector);
      if (selector.includes('role')) owner.setAttribute('role', 'textbox');
      if (selector.includes('contenteditable')) owner.setAttribute('contenteditable', 'true');
      const child = document.createElement('span');
      owner.appendChild(child);
      document.body.appendChild(owner);
      expect(navigationShortcutDelta(key(child))).toBeNull();
    },
  );

  it.each(['dialog', 'menu', 'sheet', 'media'])(
    'leaves an active %s interaction alone even with focus outside',
    (kind) => {
      const overlay = document.createElement('div');
      if (kind === 'dialog') overlay.setAttribute('role', 'dialog');
      if (kind === 'menu') overlay.setAttribute('role', 'menu');
      if (kind === 'sheet') overlay.setAttribute('data-brief-sheet', 'open');
      if (kind === 'media') overlay.className = 'yarl__portal';
      document.body.appendChild(overlay);
      expect(navigationShortcutDelta(key(document.body))).toBeNull();
    },
  );

  it('does not treat a hidden dialog as active', () => {
    const hidden = document.createElement('div');
    hidden.setAttribute('role', 'dialog');
    hidden.hidden = true;
    document.body.appendChild(hidden);
    expect(navigationShortcutDelta(key(document.body))).toBe(-1);
  });
});
