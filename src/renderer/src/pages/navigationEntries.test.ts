// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationHistoryProvider, useNavigationHistory } from '../lib/navigationHistoryContext.js';
import { NavigationLink } from '../components/NavigationLink.js';
import { InspectedContentPage } from './InspectedContentPage.js';

vi.mock('../lib/useInspectedContent.js', () => ({
  useInspectedContent: () => ({ detail: { source: 'gmail', title: 'Budget' }, loading: false, error: null }),
}));
vi.mock('../components/content-detail/InspectedContentReader.js', () => ({
  InspectedContentReader: () => React.createElement('div', null, 'Budget reader'),
}));

let container: HTMLDivElement;
let root: Root;
function Controls(): React.ReactElement {
  const trail = useNavigationHistory(),
    location = useLocation();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('output', { 'data-testid': 'location' }, location.pathname),
    React.createElement('button', { onClick: () => trail.go(-1), disabled: !trail.back }, 'Back'),
    React.createElement('button', { onClick: () => trail.go(1), disabled: !trail.forward }, 'Forward'),
    React.createElement(NavigationLink, { to: '/contact/eduardo', intent: 'root' }, 'People shortcut'),
  );
}
function Person(): React.ReactElement {
  return React.createElement(NavigationLink, { to: '/content/budget', intent: 'drilldown' }, 'Open budget');
}
async function click(text: string): Promise<void> {
  const target = [...container.querySelectorAll('button,a')].find((node) => node.textContent === text);
  expect(target).toBeTruthy();
  await act(async () => {
    (target as HTMLElement).click();
  });
}
beforeEach(async () => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contact/eduardo'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(Controls),
          React.createElement(
            Routes,
            null,
            React.createElement(Route, { path: '/contact/:id', element: React.createElement(Person) }),
            React.createElement(Route, { path: '/content/:id', element: React.createElement(InspectedContentPage) }),
          ),
        ),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('record entry points', () => {
  it('uses the shared predecessor for a record opened from a person', async () => {
    await click('Open budget');
    expect(container.textContent).toContain('Budget reader');
    expect(container.querySelector('.content-detail__back')).toBeNull();
    await click('Back');
    expect(container.querySelector('[data-testid="location"]')?.textContent).toBe('/contact/eduardo');
    await click('Forward');
    expect(container.textContent).toContain('Budget reader');
  });
  it('resets the trail when a shortcut selects the same address after Back', async () => {
    await click('Open budget');
    await click('Back');
    await click('People shortcut');
    expect((container.querySelector('button') as HTMLButtonElement).disabled).toBe(true);
    expect((container.querySelectorAll('button')[1] as HTMLButtonElement).disabled).toBe(true);
  });
});
