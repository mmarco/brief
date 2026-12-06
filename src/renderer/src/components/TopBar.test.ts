// @vitest-environment jsdom
// Value: protects=Back and Forward sit in the shared app bar, after the compact toggle and before the search field, on
// every route including Search (app-navigation-history "Shared app-bar controls name the available screens");
// fails_when=the chevrons return to the sidebar header or leave the bar on /search; why_new=add-collapsible-left-navigation 2.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TopBar } from './TopBar.js';
import { setBriefForTests } from '../lib/brief.js';

vi.mock('../lib/navigationHistoryContext.js', async (original) => ({
  ...(await original<typeof import('../lib/navigationHistoryContext.js')>()),
  useNavigationHistory: () => ({ back: null, forward: null, go: vi.fn() }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  setBriefForTests({ search: async () => ({ contacts: [], contentStatus: 'ok' }) });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const render = (path: string, assistantOpen = false, onCollapseAssistant?: () => void) =>
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(TopBar, {
          assistantOpen,
          ...(onCollapseAssistant ? { onCollapseAssistant } : {}),
          onOpenNavigation: () => undefined,
          navigationToggleRef: createRef<HTMLButtonElement>(),
          navigationOpen: false,
        }),
      ),
    ),
  );

describe('TopBar', () => {
  it('shows Back and Forward after the navigation toggle and before the search field', () => {
    render('/inbox');
    const bar = container.querySelector('header.top-bar')!;
    const history = bar.querySelector('[data-testid="navigation-history"]')!;
    expect(history).not.toBeNull();
    expect([...history.querySelectorAll('button')].map((button) => button.getAttribute('aria-label'))).toEqual([
      'Back',
      'Forward',
    ]);
    expect(history.previousElementSibling?.getAttribute('data-testid')).toBe('shell-nav-toggle');
    const field = bar.querySelector('.search-bar__input')!;
    expect(history.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps Back and Forward beside the current query on Search', () => {
    render('/search?q=anna');
    const bar = container.querySelector('header.top-bar')!;
    expect(bar.querySelectorAll('[data-testid="navigation-history"]')).toHaveLength(1);
    expect(bar.querySelector<HTMLInputElement>('.search-bar__input')?.value).toBe('anna');
  });
});

it('places the Assistant button after the search input', () => {
  render('/inbox');
  const button = container.querySelector<HTMLButtonElement>('header button[aria-label="Assistant"]');
  expect(button).toBeTruthy();
  const search = container.querySelector('.search-bar__input')!;
  expect(search.compareDocumentPosition(button!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('puts the Assistant collapse button in the open dock heading', () => {
  const collapse = vi.fn();
  render('/inbox', true, collapse);
  const title = container.querySelector('.assistant-dock-title')!;
  const button = title.querySelector<HTMLButtonElement>('button[aria-label="Collapse Assistant"]');
  expect(button?.getAttribute('aria-controls')).toBe('assistant-dock');
  expect(button?.getAttribute('aria-expanded')).toBe('true');
  expect(button?.textContent?.trim()).toBe('right_panel_close');
  act(() => button?.click());
  expect(collapse).toHaveBeenCalledOnce();
  act(() => {
    button?.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
  });
  expect(collapse).toHaveBeenCalledTimes(2);
});
