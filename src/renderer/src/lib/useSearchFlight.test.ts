// @vitest-environment jsdom
/** One search surface's flight, keyed on the query and the Search page's tab (add-search-source-filters). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useSearchFlight, type SearchFlight } from './useSearchFlight.js';
import type { SearchResults } from '../../../shared/web/types.js';
import { setBriefForTests } from './brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let container: HTMLDivElement;
let flight: SearchFlight;
let asked: Array<{ query: string; group: string | undefined; resolve: (r: SearchResults) => void }>;
const results = (tag: string): SearchResults => ({
  contacts: [],
  contentStatus: 'ok',
  sourceHits: [{ recordId: tag } as never],
});
function Probe(): null {
  flight = useSearchFlight('[test]');
  return null;
}
beforeEach(() => {
  asked = [];
  setBriefForTests({
    search: (query: string, opts?: { group?: string }) =>
      new Promise<SearchResults>((resolve) => {
        asked.push({ query, group: opts?.group, resolve });
      }),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(React.createElement(Probe)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it('sends All without options and a tab with its group', async () => {
  act(() => flight.request('budget'));
  expect(asked[0]).toMatchObject({ query: 'budget', group: undefined });
  await act(async () => asked[0]!.resolve(results('all')));
  act(() => flight.request('budget', 'mail'));
  expect(asked[1]).toMatchObject({ query: 'budget', group: 'mail' });
  await act(async () => asked[1]!.resolve(results('mail')));
  expect(flight.resultsGroup).toBe('mail');
  expect(flight.resultsQuery).toBe('budget');
});

it('drops a reply for a tab the page has moved past, and sends only the newest', async () => {
  act(() => flight.request('budget', 'mail'));
  act(() => flight.request('budget', 'notes'));
  act(() => flight.request('budget', 'messages'));
  expect(asked).toHaveLength(1);
  await act(async () => asked[0]!.resolve(results('mail')));
  expect(flight.results).toBeNull();
  expect(asked.map((a) => a.group)).toEqual(['mail', 'messages']);
  await act(async () => asked[1]!.resolve(results('messages')));
  expect(flight.results?.sourceHits?.[0]?.recordId).toBe('messages');
  expect(flight.resultsGroup).toBe('messages');
});

it('never confuses a query that looks like a key with a tabbed one', async () => {
  act(() => flight.request('["x","mail"]'));
  await act(async () => asked[0]!.resolve(results('literal')));
  expect(flight.resultsQuery).toBe('["x","mail"]');
  expect(flight.resultsGroup).toBe('all');
});
