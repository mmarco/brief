// @vitest-environment jsdom
/** A page turn brings the list into view without scrolling a visible page title away. */
import React, { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { usePageFocus } from './usePageFocus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('scrolls only as far as needed and focuses the list on a page turn', () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  function List({ turns }: { turns: number }): JSX.Element {
    const ref = useRef<HTMLOListElement>(null);
    usePageFocus(ref, turns, null, 1);
    return React.createElement('ol', { ref, tabIndex: -1 });
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(List, { turns: 0 })));
  expect(scroll).not.toHaveBeenCalled();
  act(() => root.render(React.createElement(List, { turns: 1 })));
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  expect(document.activeElement?.tagName).toBe('OL');
  act(() => root.unmount());
  host.remove();
});

it('leaves an open reader focused during list changes and restores its row when enabled', () => {
  const scroll = vi.fn();
  Element.prototype.scrollIntoView = scroll;
  function View({ turns, enabled }: { turns: number; enabled: boolean }) {
    const ref = useRef<HTMLOListElement>(null);
    usePageFocus(ref, turns, 'group', 1, enabled);
    return React.createElement(
      'div',
      null,
      React.createElement(
        'ol',
        { ref, tabIndex: -1 },
        React.createElement('li', { 'data-row-id': 'group' }, React.createElement('button', null, 'Conversation')),
      ),
      React.createElement('input', { 'aria-label': 'Reader' }),
    );
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(View, { turns: 0, enabled: false })));
  const reader = host.querySelector('input')!;
  reader.focus();
  act(() => root.render(React.createElement(View, { turns: 1, enabled: false })));
  expect(document.activeElement).toBe(reader);
  expect(scroll).not.toHaveBeenCalled();
  act(() => root.render(React.createElement(View, { turns: 1, enabled: true })));
  expect(document.activeElement).toBe(host.querySelector('button'));
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  act(() => root.unmount());
  host.remove();
});
