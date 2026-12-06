// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import {
  NavigationHistoryProvider,
  useNavigationHistory,
  useNavigationNavigate,
} from '../../lib/navigationHistoryContext.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/inboxChoice', () => ({
  useInboxChoice: () => ({
    choice: { kind: 'all' },
    loaded: true,
  }),
}));
vi.mock('../../lib/useInboxFilterCounts', () => ({
  useInboxFilterCounts: () => ({ sum: () => 0 }),
}));

const { InboxNav } = await import('./InboxNav');
let host: HTMLDivElement;
let root: Root;

function Probe({ target }: { target: string }) {
  const open = useNavigationNavigate('drilldown');
  const history = useNavigationHistory();
  const { pathname } = useLocation();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('button', { onClick: () => open(target) }, 'Open contextually'),
    React.createElement('output', { 'data-testid': 'path' }, pathname),
    React.createElement('output', { 'data-testid': 'back' }, history.back ? 'yes' : 'no'),
    React.createElement('output', { 'data-testid': 'visit' }, history.visitId),
  );
}

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

// The sidebar holds Inbox alone; the views open from the View selector (compact-inbox-density-and-controls D2).
test('selecting the current Inbox link starts a root visit in the same layout', async () => {
  const target = '/inbox';
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const onNavigate = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contact/one'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(InboxNav, { onNavigate }),
          React.createElement(Probe, { target }),
        ),
      ),
    ),
  );
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Open contextually')!.click(),
  );
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe(target);
  expect(host.querySelector('[data-testid="back"]')?.textContent).toBe('yes');
  const oldVisit = host.querySelector('[data-testid="visit"]')?.textContent;

  const selected = [...host.querySelectorAll('a')].find((link) => link.querySelector('.sidebar__inbox-label'))!;
  act(() => selected.click());
  expect(host.querySelector('[data-testid="path"]')?.textContent).toBe(target);
  expect(host.querySelector('[data-testid="back"]')?.textContent).toBe('no');
  expect(host.querySelector('[data-testid="visit"]')?.textContent).not.toBe(oldVisit);
  expect(onNavigate).toHaveBeenCalledOnce();
});
