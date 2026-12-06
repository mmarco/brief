// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ErrorBoundary, reloadOnHome } from './components/ErrorBoundary.js';
import { setAppearance } from './lib/appearance.js';
import { setBriefForTests } from './lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The shell is the boundary's first child: a render error in it (or in any
// page below it) must reach the one boundary App.tsx puts around the tree.
const shell = vi.hoisted(() => ({ throws: true }));
vi.mock('./components/AppShell.js', () => ({
  AppShell: ({ children }: { children: React.ReactNode }) => {
    if (shell.throws) throw new Error('shell failed to render');
    return children;
  },
}));

const { App } = await import('./App.js');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  setBriefForTests({ getBootBanner: vi.fn(async () => null) });
  // React reports every error a boundary catches; the test expects them.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  act(() => root.unmount());
  setAppearance('light');
  container.remove();
  vi.restoreAllMocks();
});

function reloadButton(): HTMLButtonElement | undefined {
  return [...container.querySelectorAll('button')].find((button) => button.textContent === 'Reload');
}

describe('App error boundary', () => {
  it('shows the failure page with Reload when a child throws while rendering', async () => {
    shell.throws = true;
    await act(async () => {
      root.render(React.createElement(App));
      await Promise.resolve();
    });

    const page = container.querySelector('[data-testid="error-boundary"]');
    expect(page).not.toBeNull();
    expect(page?.classList.contains('brief-theme')).toBe(true);
    expect(container.querySelector('[role="alert"]')?.classList.contains('settings-failure')).toBe(true);
    expect(container.textContent).toContain('Brief could not show this page');
    // app-navigation-history "Reload after a failure": the page names where Reload goes.
    expect(container.textContent).toContain('Reload opens Brief again on Priorities.');
    expect(container.textContent).not.toContain('Today');
    expect(reloadButton()).toBeDefined();
  });

  it('Reload resets the boundary, re-renders the tree and calls the reload it was given', async () => {
    let throws = true;
    function Child(): JSX.Element {
      if (throws) throw new Error('child failed to render');
      return React.createElement('p', { 'data-testid': 'child' }, 'child rendered');
    }
    const reload = vi.fn(() => {
      throws = false;
    });

    await act(async () => {
      root.render(React.createElement(ErrorBoundary, { reload, children: React.createElement(Child) }));
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="error-boundary"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="child"]')).toBeNull();

    await act(async () => {
      reloadButton()?.click();
      await Promise.resolve();
    });

    expect(reload).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="error-boundary"]')).toBeNull();
    expect(container.querySelector('[data-testid="child"]')?.textContent).toBe('child rendered');
  });

  // Value: protects=the failure page follows the user's dark appearance although it replaces AppShell, which normally sets the theme; fails_when=FailedView drops data-theme or stops reading the resolved theme, so a dark-mode user gets a light failure page; why_new=the first case checks only the brief-theme class; seam=none
  it('draws the failure page in the resolved theme', async () => {
    shell.throws = true;
    setAppearance('dark');
    await act(async () => {
      root.render(React.createElement(App));
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="error-boundary"]')?.getAttribute('data-theme')).toBe('dark');
  });

  // Value: protects=Reload opens the home route (Priorities), so a page that fails on every render cannot trap the window; fails_when=the default stops moving to #/ or reloads before moving; why_new=the other cases inject their own reload; seam=none
  it('the default Reload moves to the home route before it reloads the window', () => {
    const steps: string[] = [];
    const location = {
      hash: '#/content/rec-1',
      reload: vi.fn(() => {
        steps.push(`reload at ${location.hash}`);
      }),
    };

    reloadOnHome(location);

    expect(steps).toEqual(['reload at #/']);
  });
});

describe('App home route', () => {
  // Value: protects=the home route opens the Priorities page and opening it only reads the priorities and the matcher
  // status over IPC, so a launch there makes no model request and starts no matching run (app-navigation-history
  // "Launch with no saved location"); fails_when=the catch-all still renders Today, or the page calls any other
  // request; why_new=add-inbox-priorities 5.1, with the reads of 5.2 and 5.5
  it('renders the Priorities page at the home route and calls nothing but the boot banner, the priorities read and the matcher status read', async () => {
    shell.throws = false;
    const getBootBanner = vi.fn(async () => null);
    const listPriorities = vi.fn(async () => ({ priorities: [], dayPrompt: false }));
    const getPriorityMatchingStatus = vi.fn(async () => ({ state: 'idle' }));
    // Any other bridge call throws, and the error boundary would show it.
    setBriefForTests({ getBootBanner, listPriorities, getPriorityMatchingStatus });
    // The test document opens at the home route; a hash change here would start a data-router navigation in jsdom.
    expect(['', '#/']).toContain(window.location.hash);
    await act(async () => {
      root.render(React.createElement(App));
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="error-boundary"]')).toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('Priorities');
    expect(container.querySelector('[data-testid="priorities-page"]')).not.toBeNull();
    expect(getBootBanner).toHaveBeenCalledTimes(1);
    expect(listPriorities).toHaveBeenCalledTimes(1);
    expect(getPriorityMatchingStatus).toHaveBeenCalledTimes(1);
  });
});
