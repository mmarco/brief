// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createNavigationVisitState } from './navigationVisitState.js';
import { useExpandedMessages } from './useExpandedMessages.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const visits = createNavigationVisitState();
vi.mock('./navigationHistoryContext.js', () => ({ useNavigationVisitStore: () => visits }));
let expansion: ReturnType<typeof useExpandedMessages>;
const load = vi.fn(async () => 'Full text');
function Probe({ visitId }: { visitId: string }): null {
  expansion = useExpandedMessages('contact:a', visitId, load);
  return null;
}
let root: Root | undefined;
const mount = async (visitId: string) => {
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(React.createElement(Probe, { visitId })));
};
const leave = async () => {
  if (!root) return;
  await act(async () => root!.unmount());
  root = undefined;
};
afterEach(async () => {
  await leave();
  visits.retain(new Set());
  load.mockClear();
});

it('restores expanded IDs and re-reads full text without saving that text in the visit', async () => {
  visits.retain(new Set(['a', 'b']));
  await mount('a');
  await act(async () => expansion.toggle('record-1', load));
  expect(expansion.full('record-1')).toEqual({ state: 'ready', text: 'Full text' });
  await leave();
  expect(visits.get('a', 'expanded:contact:a')).toEqual(['record-1']);

  await mount('b');
  expect(expansion.isExpanded('record-1')).toBe(false);
  await leave();
  await mount('a');
  expect(expansion.isExpanded('record-1')).toBe(true);
  expect(expansion.full('record-1')).toEqual({ state: 'ready', text: 'Full text' });
  expect(load).toHaveBeenCalledTimes(2);
});
