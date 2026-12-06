// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { DebugPage } from './DebugPage';
import { setBriefForTests } from '../lib/brief';

vi.mock('../components/SourceSearchPreview.js', () => ({ SourceSearchPreview: () => null }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

it.each([true, false])(
  'rebuild stays explicit, refuses repeated busy activation and reports outcome %s',
  async (success) => {
    let resolve!: (value: { rows: number }) => void;
    let reject!: (error: Error) => void;
    const rebuild = vi.fn(
      () =>
        new Promise<{ rows: number }>((done, fail) => {
          resolve = done;
          reject = fail;
        }),
    );
    setBriefForTests({
      getStats: vi.fn(async () => ({ contacts: 1, contactIdentities: 1, sourceRecords: 3, calendarOccurrences: 0 })),
      rebuildSearchIndex: rebuild,
    } as never);
    const host = document.createElement('div');
    const root = createRoot(host);
    try {
      await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(DebugPage))));
      const button = host.querySelector('button')!;
      expect(rebuild).not.toHaveBeenCalled();
      await act(async () => button.click());
      expect(rebuild).toHaveBeenCalledOnce();
      expect(button.disabled).toBe(true);
      expect(button.textContent).toBe('Rebuilding…');
      await act(async () => button.click());
      expect(rebuild).toHaveBeenCalledOnce();
      await act(async () => {
        if (success) resolve({ rows: 42 });
        else reject(new Error('Fixture refused rebuild'));
      });
      expect(button.disabled).toBe(false);
      expect(host.textContent).toContain(success ? 'Indexed 42 documents' : 'Failed: Fixture refused rebuild');
    } finally {
      await act(async () => root.unmount());
      setBriefForTests(null);
    }
  },
);
