// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NavigationHistoryProvider, useNavigationHistory } from '../lib/navigationHistoryContext';
import { DrilldownLink, NavigationLink, RootLink, RootNavLink } from './NavigationLink';

let controller: ReturnType<typeof useNavigationHistory>;
let pathname: string;
let root: Root;
let host: HTMLDivElement;
let onClick: ReturnType<typeof vi.fn>;

function Probe(): JSX.Element {
  controller = useNavigationHistory();
  pathname = useLocation().pathname;
  return React.createElement(
    'div',
    null,
    React.createElement(NavigationLink, { to: '/content/a', intent: 'drilldown', onClick, children: 'Open A' }),
    React.createElement(DrilldownLink, { to: '/content/b', children: 'Open B' }),
    React.createElement(RootLink, { to: '/contacts', children: 'People' }),
    React.createElement(RootNavLink, { to: '/settings', children: 'Settings' }),
    React.createElement(NavigationLink, {
      to: '/content/c',
      intent: 'drilldown',
      target: '_blank',
      children: 'New window',
    }),
    React.createElement(NavigationLink, {
      to: '/content/file',
      intent: 'drilldown',
      download: '',
      children: 'Download',
    }),
  );
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onClick = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        {
          initialEntries: ['/ask/question'],
          future: { v7_startTransition: true, v7_relativeSplatPath: true },
        },
        React.createElement(NavigationHistoryProvider, null, React.createElement(Probe)),
      ),
    );
  });
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
});

async function click(label: string, init?: MouseEventInit): Promise<void> {
  const anchor = [...host.querySelectorAll('a')].find((item) => item.textContent === label);
  if (!anchor) throw new Error(`Missing link ${label}`);
  const suppressExternalNavigation = (event: Event): void => {
    event.preventDefault();
  };
  document.addEventListener('click', suppressExternalNavigation, { once: true });
  await act(async () => {
    anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  });
}

describe('NavigationLink wrappers', () => {
  it('preserves ordinary handlers and classifies committed drill-down versus root', async () => {
    await click('Open A');
    expect(onClick).toHaveBeenCalledOnce();
    expect(pathname).toBe('/content/a');
    expect(controller.back?.href).toBe('/ask/question');
    await click('Open B');
    expect(controller.back?.href).toBe('/content/a');
    await click('People');
    expect(pathname).toBe('/contacts');
    expect(controller.back).toBeNull();
    await click('Settings');
    expect(pathname).toBe('/settings');
    expect(controller.back).toBeNull();
  });

  it('leaves the trail untouched for modified, middle-button and targeted links', async () => {
    const id = controller.visitId;
    await click('Open A', { metaKey: true });
    await click('Open A', { button: 1 });
    await click('New window');
    await click('Download');
    expect(controller.visitId).toBe(id);
    expect(controller.back).toBeNull();
    expect(pathname).toBe('/ask/question');
    expect(onClick).toHaveBeenCalledTimes(2);
  });
});
