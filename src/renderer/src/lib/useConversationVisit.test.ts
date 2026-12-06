// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { ContactInteraction } from '../../../shared/web/types.js';
import { createNavigationVisitState } from './navigationVisitState.js';
import { useConversationPages } from './useConversationPages.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const visits = createNavigationVisitState();
vi.mock('./navigationHistoryContext.js', () => ({ useNavigationVisitStore: () => visits }));
const asked: Array<string | null> = [];
const read = async (cursor: string | null) => {
  asked.push(cursor);
  const start = cursor ? Number(cursor) : 0;
  return {
    items: Array.from({ length: 50 }, (_, i) => ({
      recordId: `r${start + i}`,
      timestamp: 100 - start - i,
    })) as ContactInteraction[],
    nextCursor: start < 100 ? String(start + 50) : null,
  };
};
let state: ReturnType<typeof useConversationPages>;
function Probe({ visitId }: { visitId: string }): null {
  state = useConversationPages({ key: 'contact-a', read, enabled: true, visitId });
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
  asked.length = 0;
});

it('re-reads the loaded cursor chain when the same visit returns after unmount', async () => {
  visits.retain(new Set(['a', 'b']));
  await mount('a');
  await act(async () => state.loadOlder());
  expect(state.rows).toHaveLength(100);
  await leave();
  await mount('b');
  expect(state.rows).toHaveLength(50);
  await leave();
  asked.length = 0;
  await mount('a');
  expect(asked).toEqual([null, '50']);
  expect(state.rows).toHaveLength(100);
  expect(visits.get('a', 'conversation:contact-a')).toEqual([null, '50']);
});

it('keeps a queued explicit refresh foreground when a later quiet event arrives', async () => {
  let release!: (value: Awaited<ReturnType<typeof read>>) => void;
  const lanes: string[] = [];
  let calls = 0;
  const heldRead = (cursor: string | null, lane = 'foreground') => {
    lanes.push(lane);
    if (++calls === 2)
      return new Promise<Awaited<ReturnType<typeof read>>>((resolve) => {
        release = resolve;
      });
    return read(cursor);
  };
  const HeldProbe = (): null => {
    state = useConversationPages({ key: 'held', read: heldRead, enabled: true });
    return null;
  };
  root = createRoot(document.createElement('div'));
  await act(async () => root!.render(React.createElement(HeldProbe)));
  act(() => state.refresh('background'));
  act(() => {
    state.refresh();
    state.refresh('background');
  });
  await act(async () => release(await read(null)));
  expect(lanes).toEqual(['foreground', 'background', 'foreground']);
});
