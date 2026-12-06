// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, test } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import {
  LIST_PAGE_SIZE,
  createPositionStore,
  useCursorPages,
  useSavedPosition,
  type CursorPage,
  type CursorPages,
  type PagePosition,
} from './useCursorPages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
});

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (error: Error) => void } {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  return {
    promise: new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    }),
    resolve,
    reject,
  };
}

/** 120 rows in pages of 50: the cursor is the index of the next row. */
const corpus =
  (key: string, total = 120) =>
  (cursor: string | null): Promise<CursorPage<string>> => {
    const start = cursor === null ? 0 : Number(cursor);
    const end = Math.min(total, start + LIST_PAGE_SIZE);
    return Promise.resolve({
      items: Array.from({ length: end - start }, (_v, i) => `${key}-${start + i}`),
      nextCursor: end < total ? String(end) : null,
    });
  };

let latest: CursorPages<string>;
function Harness(props: {
  listKey: string;
  read: (cursor: string | null) => Promise<CursorPage<string>>;
  enabled?: boolean;
  restore?: PagePosition;
  initial?: CursorPage<string>;
}): null {
  latest = useCursorPages({
    key: props.listKey,
    read: props.read,
    enabled: props.enabled ?? true,
    restore: props.restore,
    initial: props.initial,
  });
  return null;
}
async function render(props: Parameters<typeof Harness>[0]): Promise<void> {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(React.createElement(Harness, props)));
}
const settle = (): Promise<void> =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
const first = (): string | undefined => latest.rows[0];

test('Next, Previous and the last page read the right cursors', async () => {
  const asked: Array<string | null> = [];
  const read = (cursor: string | null) => {
    asked.push(cursor);
    return corpus('a')(cursor);
  };
  await render({ listKey: 'a', read });
  expect(first()).toBe('a-0');
  expect([latest.index, latest.hasPrevious, latest.hasNext, latest.rows.length]).toEqual([0, false, true, 50]);
  await act(async () => latest.next());
  await settle();
  expect([latest.index, first()]).toEqual([1, 'a-50']);
  await act(async () => latest.next());
  await settle();
  expect([latest.index, first(), latest.rows.length, latest.hasNext]).toEqual([2, 'a-100', 20, false]);
  await act(async () => latest.next());
  await settle();
  expect(latest.index).toBe(2);
  await act(async () => latest.previous());
  await settle();
  expect([latest.index, first(), latest.hasNext]).toEqual([1, 'a-50', true]);
  expect(latest.position).toEqual({ starts: [null, '50'], index: 1 });
  expect(asked).toEqual([null, '50', '100', '50']);
  expect(latest.turns).toBe(3);
});

test('Refresh re-reads the current page from its start', async () => {
  let total = 120;
  const read = (cursor: string | null) => corpus('a', total)(cursor);
  await render({ listKey: 'a', read });
  await act(async () => latest.next());
  await settle();
  await act(async () => latest.next());
  await settle();
  total = 90; // older rows deleted under the user
  await act(async () => latest.refresh());
  await settle();
  expect([latest.index, latest.rows, latest.hasPrevious]).toEqual([2, [], true]);
});

test('a key change mid-request drops the stale reply and starts on page 1', async () => {
  const late = deferred<CursorPage<string>>();
  const readA = (cursor: string | null) => (cursor === '50' ? late.promise : corpus('a')(cursor));
  await render({ listKey: 'a', read: readA });
  await act(async () => latest.next());
  expect(latest.loading).toBe(true);
  await render({ listKey: 'b', read: corpus('b') });
  await act(async () => late.resolve({ items: ['stale'], nextCursor: null }));
  await settle();
  expect([latest.key, latest.index, first(), latest.loading]).toEqual(['b', 0, 'b-0', false]);
});

test('a failed Next keeps the previous page, and Retry asks for the same page', async () => {
  let fail = true;
  const asked: Array<string | null> = [];
  const read = (cursor: string | null) => {
    asked.push(cursor);
    return cursor === '50' && fail ? Promise.reject(new Error('reader unavailable')) : corpus('a')(cursor);
  };
  await render({ listKey: 'a', read });
  await act(async () => latest.next());
  await settle();
  expect([latest.index, first(), latest.error, latest.loading]).toEqual([0, 'a-0', 'reader unavailable', false]);
  fail = false;
  await act(async () => latest.retry());
  await settle();
  expect([latest.index, first(), latest.error]).toEqual([1, 'a-50', '']);
  expect(asked).toEqual([null, '50', '50']);
});

test('restore re-reads the saved page and keeps its earlier starts', async () => {
  const asked: Array<string | null> = [];
  const read = (cursor: string | null) => {
    asked.push(cursor);
    return corpus('a')(cursor);
  };
  await render({ listKey: 'a', read, restore: { starts: [null, '50', '100'], index: 2 } });
  expect([latest.index, first(), latest.restored, latest.turns]).toEqual([2, 'a-100', true, 0]);
  expect(asked).toEqual(['100']);
  await act(async () => latest.previous());
  await settle();
  expect([latest.index, first(), latest.restored]).toEqual([1, 'a-50', false]);
});

test('a quiet refresh never replaces a page the user asked for', async () => {
  const late = deferred<CursorPage<string>>();
  const read = (cursor: string | null) => (cursor === '50' ? late.promise : corpus('a')(cursor));
  await render({ listKey: 'a', read });
  await act(async () => latest.next());
  await act(async () => latest.refresh({ quiet: true }));
  await act(async () => late.resolve({ items: ['a-50'], nextCursor: null }));
  await settle();
  expect([latest.index, first()]).toEqual([1, 'a-50']);
});

test('a disabled list shows nothing and reads nothing', async () => {
  const asked: Array<string | null> = [];
  await render({
    listKey: 'a',
    read: (cursor) => {
      asked.push(cursor);
      return corpus('a')(cursor);
    },
    enabled: false,
  });
  expect([latest.rows, latest.loading, latest.loaded]).toEqual([[], false, false]);
  expect(asked).toEqual([]);
});

test('a change on page 1 re-reads it quietly; on a later page it marks the page stale', async () => {
  let prefix = 'old';
  const read = (cursor: string | null) => corpus(prefix)(cursor);
  await render({ listKey: 'a', read });
  prefix = 'new';
  await act(async () => latest.changed());
  await settle();
  expect([first(), latest.stale]).toEqual(['new-0', false]);
  await act(async () => latest.next());
  await settle();
  prefix = 'newer';
  await act(async () => latest.changed());
  await settle();
  expect([latest.index, first(), latest.stale]).toEqual([1, 'new-50', true]);
  await act(async () => latest.refresh());
  await settle();
  expect([first(), latest.stale]).toEqual(['newer-50', false]);
});

test('a change during a page turn is applied when the page lands', async () => {
  const late = deferred<CursorPage<string>>();
  const read = (cursor: string | null) => (cursor === '50' ? late.promise : corpus('a')(cursor));
  await render({ listKey: 'a', read });
  await act(async () => latest.next());
  await act(async () => latest.changed());
  await act(async () => late.resolve({ items: ['pre-change'], nextCursor: null }));
  await settle();
  expect([latest.index, first(), latest.stale]).toEqual([1, 'pre-change', true]);
});

test('a new history entry of the same list keeps the opened row, so Back to it can focus that row', async () => {
  const store = createPositionStore();
  let remember!: (id: string) => void;
  function Saving(props: { slot: string }): null {
    const pages = useCursorPages({ key: 'cards', read: corpus('c') });
    remember = useSavedPosition(store, props.slot, pages).remember;
    latest = pages;
    return null;
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Saving, { slot: 'entry-1' })));
  await act(async () => latest.next());
  await settle();
  await act(async () => remember('c-60'));
  // Opening the card pushes a new history entry; the list stays mounted.
  await act(async () => root!.render(React.createElement(Saving, { slot: 'entry-2' })));
  expect(store.get('entry-2')).toEqual({ starts: [null, '50'], index: 1, focusId: 'c-60' });
  expect(store.get('entry-1')?.focusId).toBe('c-60');
});

test('the stale notice survives a page turn and clears on Refresh or page 1', async () => {
  await render({ listKey: 'a', read: corpus('a', 200) });
  await act(async () => latest.next());
  await settle();
  await act(async () => latest.changed());
  await settle();
  await act(async () => latest.next());
  await settle();
  expect([latest.index, latest.stale]).toEqual([2, true]);
  await act(async () => latest.refresh());
  await settle();
  expect(latest.stale).toBe(false);
  await act(async () => latest.changed());
  await settle();
  await act(async () => latest.previous());
  await settle();
  await act(async () => latest.previous());
  await settle();
  expect([latest.index, latest.stale]).toEqual([0, false]);
});

test("a page without meta keeps the list's meta; a new key clears it", async () => {
  const withMeta =
    (key: string) =>
    (cursor: string | null): Promise<CursorPage<string, number>> =>
      corpus(key)(cursor).then((page): CursorPage<string, number> =>
        cursor === null
          ? { items: page.items, nextCursor: page.nextCursor, meta: key === 'a' ? 7 : 9 }
          : { items: page.items, nextCursor: page.nextCursor },
      );
  let meta: number | undefined;
  function MetaHarness(props: { listKey: string }): null {
    const pages = useCursorPages<string, number>({ key: props.listKey, read: withMeta(props.listKey) });
    meta = pages.meta;
    latest = pages as unknown as CursorPages<string>;
    return null;
  }
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(MetaHarness, { listKey: 'a' })));
  expect(meta).toBe(7);
  await act(async () => latest.next());
  await settle();
  expect([latest.index, meta]).toEqual([1, 7]);
  await act(async () => root!.render(React.createElement(MetaHarness, { listKey: 'b' })));
  expect(meta).toBe(9);
  await act(async () => latest.next());
  await settle();
  expect([latest.key, latest.index, meta]).toEqual(['b', 1, 9]);
});

test('explicit restart recovers a page whose policy-bound cursor became stale', async () => {
  let generation = 'a';
  const read = (cursor: string | null) => {
    if (cursor && generation === 'b') return Promise.reject(new Error('Cursor is stale'));
    return corpus(generation)(cursor);
  };
  await render({ listKey: 'policy', read });
  await act(async () => latest.next());
  await settle();
  generation = 'b';
  await act(async () => latest.refresh());
  await settle();
  expect(latest.error).toContain('Cursor is stale');
  await act(async () => latest.refresh({ fromStart: true }));
  await settle();
  expect([latest.index, first(), latest.error]).toEqual([0, 'b-0', '']);
});

test('an initial page shows at once, then a quiet read replaces it in place', async () => {
  const reply = deferred<CursorPage<string>>();
  const asked: Array<string | null> = [];
  await render({
    listKey: 'w',
    read: (c) => (asked.push(c), reply.promise),
    initial: { items: ['w-old'], nextCursor: null },
  });
  expect([latest.loaded, latest.loading, first(), asked]).toEqual([true, false, 'w-old', [null]]);
  await act(async () => reply.resolve({ items: ['w-new'], nextCursor: null }));
  await settle();
  expect([first(), latest.index]).toEqual(['w-new', 0]);
});

test('a saved position wins over an initial page', async () => {
  await render({
    listKey: 'r',
    read: corpus('r'),
    restore: { starts: [null, '50'], index: 1 },
    initial: { items: ['stale'], nextCursor: null },
  });
  await settle();
  expect([latest.index, first()]).toEqual([1, 'r-50']);
});

test('a page turn never shows the initial page', async () => {
  await render({ listKey: 't', read: corpus('t'), initial: { items: ['t-0'], nextCursor: '50' } });
  await settle();
  await act(async () => latest.next());
  await settle();
  expect(first()).toBe('t-50');
});

test('a failed quiet read keeps the initial rows', async () => {
  await render({
    listKey: 'f',
    read: () => Promise.reject(new Error('reader down')),
    initial: { items: ['f-0'], nextCursor: null },
  });
  await settle();
  expect(first()).toBe('f-0');
});
