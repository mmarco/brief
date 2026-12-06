// @vitest-environment jsdom
/**
 * The Full Disk Access banner is an explicit destination (complete-uat-ws10-navigation-recovery D1): the window loads
 * its restored location first, and the banner's redirect to Settings then wins over it.
 */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { setBriefForTests } from './lib/brief.js';
import { BootBannerProvider } from './lib/bootBanner.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('./components/AppShell.js', () => ({ AppShell: ({ children }: { children: React.ReactNode }) => children }));
const { BootBannerRedirect } = await import('./App.js');

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
});

it('FDA banner redirect wins over the saved location', async () => {
  setBriefForTests({ getBootBanner: vi.fn(async () => 'fda-granted' as const) });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  let path = '';
  function Where() {
    path = useLocation().pathname;
    return null;
  }
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox/starred'] },
        React.createElement(
          BootBannerProvider,
          null,
          React.createElement(BootBannerRedirect),
          React.createElement(Where),
        ),
      ),
    ),
  );
  expect(path).toBe('/settings');
});
