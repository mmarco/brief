// @vitest-environment jsdom
// Sidebar width belongs to the current window. The People list preference persists across launches.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  resetNavigationLayoutForTests,
  setNavigationCollapsed,
  setPeopleOpen,
  useNavigationLayout,
  type NavigationLayout,
} from './navigationLayout.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let seen: NavigationLayout;

function Probe(): null {
  seen = useNavigationLayout();
  return null;
}
const render = () => act(() => root.render(React.createElement(Probe)));

/** This jsdom run has no localStorage of its own; `failing` models a window whose storage is denied. */
let stored: Map<string, string>;
let failing: boolean;
const storage = {
  getItem: (key: string): string | null => {
    if (failing) throw new Error('denied');
    return stored.get(key) ?? null;
  },
  setItem: (key: string, value: string): void => {
    if (failing) throw new Error('denied');
    stored.set(key, value);
  },
};

beforeEach(() => {
  stored = new Map();
  failing = false;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  resetNavigationLayoutForTests();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('navigationLayout', () => {
  it('opens collapsed with the People list open when nothing is stored', () => {
    render();
    expect(seen).toEqual({ collapsed: true, peopleOpen: true });
  });

  it('keeps the expanded rail on reload but not in a fresh window', () => {
    act(() => setNavigationCollapsed(false));
    resetNavigationLayoutForTests(true);
    render();
    expect(seen.collapsed).toBe(false);
    resetNavigationLayoutForTests();
    render();
    expect(seen.collapsed).toBe(true);
  });

  it('reads stored choices back', () => {
    window.localStorage.setItem('brief.navigation.collapsed', 'false');
    window.localStorage.setItem('brief.navigation.peopleOpen', 'false');
    render();
    expect(seen).toEqual({ collapsed: true, peopleOpen: false });
  });

  it('stores a choice and tells subscribers', () => {
    render();
    act(() => setNavigationCollapsed(true));
    expect(seen.collapsed).toBe(true);
    expect(window.localStorage.getItem('brief.navigation.collapsed')).toBeNull();
    act(() => setPeopleOpen(false));
    expect(seen.peopleOpen).toBe(false);
    expect(window.localStorage.getItem('brief.navigation.peopleOpen')).toBe('false');
    act(() => setNavigationCollapsed(false));
    expect(seen).toEqual({ collapsed: false, peopleOpen: false });
  });

  it.each(['yes', '', '1', 'TRUE'])('uses the default for the stored value %j', (value) => {
    window.localStorage.setItem('brief.navigation.collapsed', value);
    window.localStorage.setItem('brief.navigation.peopleOpen', value);
    render();
    expect(seen).toEqual({ collapsed: true, peopleOpen: true });
  });

  it('keeps the choice for the window when storage cannot be read or written', () => {
    failing = true;
    render();
    expect(seen).toEqual({ collapsed: true, peopleOpen: true });
    act(() => setNavigationCollapsed(true));
    act(() => setPeopleOpen(false));
    expect(seen).toEqual({ collapsed: true, peopleOpen: false });
  });
});
