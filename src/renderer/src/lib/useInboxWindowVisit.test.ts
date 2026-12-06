// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createNavigationVisitState } from './navigationVisitState.js';
import { clearInboxWindows, useInboxWindow, type InboxWindowPage, type InboxWindowQuery } from './useInboxWindow.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const visits = createNavigationVisitState();
vi.mock('./navigationHistoryContext.js', () => ({
  useNavigationVisitStore: () => visits,
  useOptionalNavigationHistory: () => null,
}));
vi.mock('./useSourceDataChanged', () => ({ useSourceDataChanged: () => undefined }));
const calls: InboxWindowQuery[] = [];
type Row = { id: string; body: string };
const page = (start: number, count: number, olderCursor: string | null): InboxWindowPage<Row, null> => ({
  items: Array.from({ length: count }, (_, i) => ({ id: `id-${start + i}`, body: `private-${start + i}` })),
  total: 125,
  olderCursor,
  newerCursor: null,
  meta: null,
});
const read = async (query: InboxWindowQuery): Promise<InboxWindowPage<Row, null>> => {
  calls.push(query);
  if (query.ids) return { ...page(0, 0, null), items: query.ids.map((id) => ({ id, body: `private-${id}` })) };
  if (query.direction === 'older') return page(75, 25, '75');
  return page(100, 25, '100');
};
let windowState: ReturnType<typeof useInboxWindow<Row, null>>;
function Probe({ visitId }: { visitId: string }): null {
  windowState = useInboxWindow('conversation', read, 'account', undefined, 'conversation', visitId);
  return null;
}
let root: Root | undefined;
const mount = async (visitId: string) => {
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(React.createElement(Probe, { visitId })));
};
const switchVisit = async (visitId: string) => {
  await act(async () => root!.render(React.createElement(Probe, { visitId })));
};
const leave = async () => {
  if (!root) return;
  await act(async () => root!.unmount());
  root = undefined;
};
afterEach(async () => {
  await leave();
  clearInboxWindows();
  visits.retain(new Set());
  calls.length = 0;
});

it('re-reads a 25-message window after cache eviction and retains only IDs and position', async () => {
  visits.retain(new Set(['a', 'b']));
  await mount('a');
  await act(async () => windowState.load('older'));
  await act(async () => {
    windowState.remember('id-80', 12);
    windowState.toggle('id-80');
  });
  expect(windowState.page?.items).toHaveLength(50);
  await leave();
  clearInboxWindows();

  await mount('b');
  expect(windowState.page?.items).toHaveLength(25);
  await leave();
  clearInboxWindows();
  calls.length = 0;
  await mount('a');
  expect(windowState.page?.items).toHaveLength(50);
  expect(windowState.anchor()).toEqual({ id: 'id-80', offset: 12 });
  expect(windowState.expanded).toContain('id-80');
  expect(calls.filter((query) => query.ids).every((query) => query.ids!.length <= 25)).toBe(true);
  expect(JSON.stringify(visits.get('a', 'inbox-window:conversation'))).not.toContain('private-');
});
it('starts newest when a fresh visit takes the same mounted reader', async () => {
  visits.retain(new Set(['a', 'b']));
  await mount('a');
  await act(async () => windowState.load('older'));
  expect(windowState.page?.items).toHaveLength(50);
  await switchVisit('b');
  expect(windowState.page?.items).toHaveLength(25);
});
