// @vitest-environment jsdom
import { act } from 'react';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createNavigationVisitState } from './navigationVisitState.js';
import { createPositionStore, useCursorPages, usePositionForVisit, useSavedPosition } from './useCursorPages.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const visits = createNavigationVisitState();
let visitId = 'first';
vi.mock('./navigationHistoryContext.js', () => ({
  useOptionalNavigationHistory: () => ({ visitId }),
  useNavigationVisitStore: () => visits,
}));

const positions = createPositionStore(1);
let shown: ReturnType<typeof useCursorPages<string>>;
let remember: (id: string) => void;
const asked: Array<string | null> = [];
const read = async (cursor: string | null) => {
  asked.push(cursor);
  const start = cursor ? Number(cursor) : 0;
  return {
    items: Array.from({ length: 50 }, (_, i) => `row-${start + i}`),
    nextCursor: start < 150 ? String(start + 50) : null,
  };
};

function Probe({ slot }: { slot: string }): null {
  const saved = usePositionForVisit(positions, slot);
  shown = useCursorPages({ key: slot, read, restore: saved });
  remember = useSavedPosition(positions, slot, shown).remember;
  return null;
}

let host: HTMLDivElement;
let root: Root;
const mount = async (slot: string) => {
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { future: { v7_startTransition: true, v7_relativeSplatPath: true } },
        React.createElement(Probe, { slot }),
      ),
    ),
  );
};
const leave = async () => {
  await act(async () => root.unmount());
};

afterEach(async () => {
  if (root) await leave();
  positions.delete('first');
  positions.delete('evict');
  visits.retain(new Set());
  asked.length = 0;
  visitId = 'first';
});

it('re-reads the original cursor after the normal position cache is evicted', async () => {
  visits.retain(new Set(['first', 'other']));
  await mount('first');
  await act(async () => shown.next());
  await act(async () => shown.next());
  await act(async () => remember('row-110'));
  expect(shown.rows[0]).toBe('row-100');
  await leave();

  visitId = 'other';
  await mount('evict');
  await leave();
  expect(positions.get('first')).toBeUndefined();

  visitId = 'first';
  asked.length = 0;
  await mount('first');
  expect(asked).toEqual(['100']);
  expect(shown.rows[0]).toBe('row-100');
  expect(shown.restoredFocusId).toBe('row-110');
  expect(visits.get('first', 'cursor:first')).toEqual({ starts: [null, '50', '100'], index: 2, focusId: 'row-110' });
});
