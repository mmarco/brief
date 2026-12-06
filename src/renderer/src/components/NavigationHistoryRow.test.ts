// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NavigationHistoryRow } from './NavigationHistoryRow.js';

const history = vi.hoisted(() => ({
  back: null as null | { id: string; href: string; screenKey: string; label: string },
  forward: null as null | { id: string; href: string; screenKey: string; label: string },
  go: vi.fn(),
}));
vi.mock('../lib/navigationHistoryContext.js', () => ({
  useNavigationHistory: () => history,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  history.back = null;
  history.forward = null;
  history.go.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});
const render = () => act(() => root.render(React.createElement(NavigationHistoryRow)));
const controls = () => [...container.querySelectorAll<HTMLButtonElement>('button')];

describe('NavigationHistoryRow', () => {
  it('keeps disabled root chevrons without visible direction labels', () => {
    render();
    expect(controls()).toHaveLength(2);
    expect(controls().every((button) => button.classList.contains('brief-ui-button--icon'))).toBe(true);
    expect(controls().map((button) => [button.getAttribute('aria-label'), button.disabled])).toEqual([
      ['Back', true],
      ['Forward', true],
    ]);
    expect(container.querySelector('[data-testid="navigation-history"]')).not.toBeNull();
    expect(container.querySelector('[data-navigation-direction]')).toBeNull();
    expect(container.querySelector('[data-navigation-destination]')).toBeNull();
    act(() => controls().forEach((button) => button.click()));
    expect(history.go).not.toHaveBeenCalled();
  });

  it('names available destinations and traverses exactly once per activation', () => {
    history.back = { id: 'b', href: '/contacts/123', screenKey: 'contact:123', label: 'Eduardo Milagre' };
    history.forward = {
      id: 'f',
      href: '/content/456',
      screenKey: 'record:456',
      label: 'A very long source title that must stay separate from the arrow and direction',
    };
    render();
    const [back, forward] = controls();
    expect(back?.getAttribute('aria-label')).toBe('Back to Eduardo Milagre (⌘←)');
    expect(forward?.getAttribute('aria-label')).toContain('Forward to A very long source title');
    expect(back?.querySelector('.brief-icon')?.textContent).toBe('chevron_left');
    expect(forward?.querySelector('.brief-icon')?.textContent).toBe('chevron_right');
    expect(container.querySelector('[data-navigation-direction]')).toBeNull();
    expect(container.querySelector('[data-navigation-destination]')).toBeNull();
    act(() => back?.click());
    act(() => forward?.click());
    expect(history.go.mock.calls).toEqual([[-1], [1]]);
  });

  it('uses honest generic labels when destination names are unresolved', () => {
    history.back = { id: 'b', href: '/ask/secret-id', screenKey: 'ask:secret-id', label: '' };
    history.forward = { id: 'f', href: '/contacts/secret-id', screenKey: 'contact:secret-id', label: '' };
    render();
    const [back, forward] = controls();
    expect(back?.getAttribute('aria-label')).toBe('Back to Ask (⌘←)');
    expect(forward?.getAttribute('aria-label')).toBe('Forward to Contact (⌘→)');
    expect(container.textContent).not.toContain('secret-id');
  });
});
