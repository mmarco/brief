// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NavigationHistoryProvider, useNavigationHistory, useNavigationNavigate } from './navigationHistoryContext.js';
import { NavigationLink } from '../components/NavigationLink.js';

let root: Root, host: HTMLDivElement;
let location: ReturnType<typeof useLocation>;
let trail: ReturnType<typeof useNavigationHistory>;
let navigate: ReturnType<typeof useNavigationNavigate>;
let nativeNavigate: ReturnType<typeof useNavigate>;
function Probe(): React.ReactElement {
  location = useLocation();
  trail = useNavigationHistory();
  navigate = useNavigationNavigate('drilldown');
  nativeNavigate = useNavigate();
  return React.createElement(NavigationLink, { to: '..', relative: 'path', intent: 'drilldown' }, 'Path parent');
}
function Observe(): React.ReactElement {
  location = useLocation();
  trail = useNavigationHistory();
  return React.createElement(Outlet);
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/parent/section/123'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(
            Routes,
            null,
            React.createElement(
              Route,
              { path: '/parent', element: React.createElement(Observe) },
              React.createElement(Route, { path: 'section/:id', element: React.createElement(Probe) }),
              React.createElement(Route, { path: 'section', element: React.createElement(Observe) }),
            ),
          ),
        ),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('resolves imperative route-relative parent as React Router does', async () => {
  await act(async () => navigate('..'));
  expect(location.pathname).toBe('/parent');
});
it('resolves imperative path-relative parent as React Router does', async () => {
  await act(async () => navigate('..', { relative: 'path' }));
  expect(location.pathname).toBe('/parent/section');
});
it('navigates a path-relative link to the href it renders', async () => {
  const link = host.querySelector('a')!;
  expect(link.getAttribute('href')).toBe('/parent/section');
  await act(async () => link.click());
  expect(location.pathname).toBe('/parent/section');
});
it('keeps a resolved label through native same-screen query cleanup', async () => {
  await act(async () => trail.setLabel('Eduardo Milagre'));
  await act(async () => nativeNavigate('/parent/section/123?filter=all', { replace: true }));
  await act(async () => trail.navigate('/parent', { intent: 'drilldown' }));
  expect(trail.back?.label).toBe('Eduardo Milagre');
});
