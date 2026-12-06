// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NavigationHistoryProvider, useNavigationHistory } from './navigationHistoryContext.js';
import { useListVisit } from './useCursorPages.js';

let root: Root, container: HTMLDivElement;
let trail: ReturnType<typeof useNavigationHistory>;
let visit: string;
function Probe(): null {
  trail = useNavigationHistory();
  visit = useListVisit();
  return null;
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/search?q=budget'] },
        React.createElement(NavigationHistoryProvider, null, React.createElement(Probe)),
      ),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it('uses the same stable list slot on Back despite a router replace key', async () => {
  const original = trail.visitId;
  expect(visit).toBe(original);
  await act(async () => trail.navigate('/content/message', { intent: 'drilldown' }));
  expect(visit).toBe(trail.visitId);
  expect(visit).not.toBe(original);
  await act(async () => trail.go(-1));
  expect(visit).toBe(original);
});

it('starts a fresh list slot for same-address explicit section navigation', async () => {
  const original = visit;
  await act(async () => trail.navigate('/search?q=budget', { intent: 'root' }));
  expect(visit).not.toBe(original);
  expect(visit).toBe(trail.visitId);
});
