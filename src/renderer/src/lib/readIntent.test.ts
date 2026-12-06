// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { ReadLane } from '../../../shared/web/ipc/readIntent.js';
import { brief, setBriefForTests } from './brief.js';
import { useCursorPages } from './useCursorPages.js';

let root: Root | undefined;
let host: HTMLDivElement;
let pages: ReturnType<typeof useCursorPages<{ id: string }>>;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const settle = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  host?.remove();
  setBriefForTests(null);
});

test('test bridge exposes declared background reads without effects or events', async () => {
  const read = vi.fn(async () => []);
  setBriefForTests({ inspectionSummaries: read, setRecordRead: vi.fn(), onSourceDataChanged: vi.fn() });
  expect(await brief('background').inspectionSummaries()).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(brief('background')).not.toHaveProperty('setRecordRead');
  expect(brief('background')).not.toHaveProperty('onSourceDataChanged');
});

test('cursor page user reads and quiet refresh select their actual bridge facades', async () => {
  const foreground = vi.fn(async (query: { cursor?: string }) => ({
    rows: [{ id: query.cursor ?? 'first' }],
    nextCursor: query.cursor ? null : 'second',
  }));
  const background = vi.fn(async (query: { cursor?: string }) => ({
    rows: [{ id: query.cursor ?? 'first' }],
    nextCursor: query.cursor ? null : 'second',
  }));
  setBriefForTests({ listInspectedContent: foreground, backgroundReads: { listInspectedContent: background } });
  const read = (cursor: string | null, lane: ReadLane = 'foreground') =>
    brief(lane)
      .listInspectedContent({ source: 'gmail', limit: 50, ...(cursor ? { cursor } : {}) })
      .then((page) => ({ items: page.rows, nextCursor: page.nextCursor }));
  const Harness = (): null => {
    pages = useCursorPages({ key: 'gmail', read });
    return null;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Harness)));
  expect(foreground).toHaveBeenCalledTimes(1); // initial page
  expect(background).not.toHaveBeenCalled();

  await act(async () => pages.next());
  await settle();
  expect(foreground).toHaveBeenCalledTimes(2); // explicit Next
  await act(async () => pages.previous());
  await settle();
  expect(foreground).toHaveBeenCalledTimes(3); // explicit Previous
  await act(async () => pages.refresh());
  await settle();
  expect(foreground).toHaveBeenCalledTimes(4); // explicit Refresh, same query as quiet change
  await act(async () => pages.changed());
  await settle();
  expect(background).toHaveBeenCalledTimes(1);
  expect(background).toHaveBeenCalledWith({ source: 'gmail', limit: 50 });
});

test('a quiet retry after an initial read failure remains foreground until a usable page exists', async () => {
  const foreground = vi
    .fn()
    .mockRejectedValueOnce(new Error('reader unavailable'))
    .mockResolvedValue({ rows: [{ id: 'ready' }], nextCursor: null });
  const background = vi.fn(async () => ({ rows: [{ id: 'quiet' }], nextCursor: null }));
  setBriefForTests({ listInspectedContent: foreground, backgroundReads: { listInspectedContent: background } });
  const Harness = (): null => {
    pages = useCursorPages({
      key: 'gmail',
      read: (cursor, lane = 'foreground') =>
        brief(lane)
          .listInspectedContent({ source: 'gmail', limit: 50, ...(cursor ? { cursor } : {}) })
          .then((page) => ({ items: page.rows, nextCursor: page.nextCursor })),
    });
    return null;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Harness)));
  expect(pages.error).toContain('reader unavailable');
  await act(async () => pages.changed());
  expect(foreground).toHaveBeenCalledTimes(2);
  expect(background).not.toHaveBeenCalled();
  expect(pages.rows).toEqual([{ id: 'ready' }]);
  await act(async () => pages.changed());
  expect(background).toHaveBeenCalledTimes(1);
});

test('a warm seed revalidates in background while a change during first load waits for its foreground result', async () => {
  let release!: (value: { rows: { id: string }[]; nextCursor: null }) => void;
  const foreground = vi.fn(
    () =>
      new Promise<{ rows: { id: string }[]; nextCursor: null }>((resolve) => {
        release = resolve;
      }),
  );
  const background = vi.fn(async () => ({ rows: [{ id: 'updated' }], nextCursor: null }));
  setBriefForTests({ listInspectedContent: foreground, backgroundReads: { listInspectedContent: background } });
  const Harness = ({ warm }: { warm: boolean }): null => {
    pages = useCursorPages({
      key: warm ? 'warm' : 'cold',
      read: (_cursor, lane = 'foreground') =>
        brief(lane)
          .listInspectedContent({ source: 'gmail', limit: 50 })
          .then((page) => ({ items: page.rows, nextCursor: page.nextCursor })),
      ...(warm ? { initial: { items: [{ id: 'seed' }], nextCursor: null } } : {}),
    });
    return null;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Harness, { warm: false })));
  expect(foreground).toHaveBeenCalledTimes(1);
  act(() => pages.changed());
  expect(background).not.toHaveBeenCalled();
  await act(async () => release({ rows: [{ id: 'first' }], nextCursor: null }));
  expect(background).toHaveBeenCalledTimes(1);
  await act(async () => root!.render(React.createElement(Harness, { warm: true })));
  expect(pages.rows).toEqual([{ id: 'updated' }]);
  expect(background).toHaveBeenCalledTimes(2);
  expect(foreground).toHaveBeenCalledTimes(1);
});

test('a late background page cannot replace a newer selection or restored visit', async () => {
  let release!: (value: { items: { id: string }[]; nextCursor: null }) => void;
  const pending = new Promise<{ items: { id: string }[]; nextCursor: null }>((resolve) => {
    release = resolve;
  });
  const foreground = vi.fn(async (key: string) => ({ items: [{ id: key }], nextCursor: null }));
  const background = vi.fn(() => pending);
  const Harness = ({ listKey }: { listKey: string }): null => {
    pages = useCursorPages({
      key: listKey,
      read: (_cursor, lane = 'foreground') => (lane === 'background' ? background() : foreground(listKey)),
    });
    return null;
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Harness, { listKey: 'A' })));
  expect(pages.rows.map((row) => row.id)).toEqual(['A']);
  await act(async () => pages.changed());
  expect(background).toHaveBeenCalledTimes(1);
  await act(async () => root!.render(React.createElement(Harness, { listKey: 'B' })));
  expect(pages.rows.map((row) => row.id)).toEqual(['B']);
  await act(async () => release({ items: [{ id: 'stale-A' }], nextCursor: null }));
  expect(pages.rows.map((row) => row.id)).toEqual(['B']);
  await act(async () => root!.render(React.createElement(Harness, { listKey: 'A' })));
  expect(pages.rows.map((row) => row.id)).toEqual(['A']);
  expect(foreground).toHaveBeenCalledTimes(3);
});
