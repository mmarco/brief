// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ScopeTabs } from './scope-tabs.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('ScopeTabs keyboard ownership', () => {
  it('chooses with ordinary arrows and leaves modified arrows to their owner', () => {
    const onSelect = vi.fn();
    act(() =>
      root.render(
        React.createElement(ScopeTabs<string>, {
          label: 'Sources',
          tabs: [
            { id: 'all', label: 'All' },
            { id: 'mail', label: 'Mail' },
          ],
          selected: 'all',
          onSelect,
        }),
      ),
    );
    const first = container.querySelector<HTMLButtonElement>('[role="tab"]')!;
    first.focus();
    for (const init of [{ metaKey: true }, { altKey: true }, { ctrlKey: true }, { shiftKey: true }]) {
      const event = new KeyboardEvent('keydown', { key: 'ArrowRight', ...init, bubbles: true, cancelable: true });
      act(() => {
        first.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(first);
      expect(onSelect).not.toHaveBeenCalled();
    }
    const ordinary = new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
    act(() => {
      first.dispatchEvent(ordinary);
    });
    expect(ordinary.defaultPrevented).toBe(true);
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledWith('mail');
  });
});
