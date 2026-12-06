// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { ContactInteraction, ContactInteractionPage } from '../../../shared/web/types.js';
import { createConversationPositions, useConversationPages, type ConversationPages } from './useConversationPages.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root, latest: ConversationPages;
beforeEach(() => {
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
});

const row = (n: number): ContactInteraction => ({
  recordId: `r${String(n).padStart(3, '0')}`,
  accountId: 'a',
  source: 'gmail',
  timestamp: n,
  allDay: false,
  title: null,
  preview: '',
  parties: [],
  sender: { kind: 'contact', name: 'Ana', identity: 'a@x' },
  excerpt: '',
  excerptTruncated: false,
  bodyStatus: 'ok',
  bodyFormat: 'text',
  conversation: null,
  event: null,
  attachments: { coverage: 'complete', attachments: [] },
});
/** A history of `count` records, newest first, 50 per page; cursors are the index to continue from. */
function history(count: () => number) {
  return async (cursor: string | null): Promise<ContactInteractionPage> => {
    const all = Array.from({ length: count() }, (_, i) => row(count() - i));
    const from = cursor ? Number(cursor) : 0;
    return { items: all.slice(from, from + 50), nextCursor: from + 50 < all.length ? String(from + 50) : null };
  };
}
function Probe(props: Parameters<typeof useConversationPages>[0]): null {
  latest = useConversationPages(props);
  return null;
}
const mount = async (props: Parameters<typeof useConversationPages>[0]) => {
  await act(async () => {
    root.render(React.createElement(Probe, props));
  });
};

it('opens at the newest 50 and adds 50 older above each time, with no repeats, until the start', async () => {
  const read = history(() => 120);
  await mount({ key: 'A', read, enabled: true });
  expect(latest.rows).toHaveLength(50);
  expect(latest.rows[0]?.recordId).toBe('r120');
  expect(latest.hasOlder).toBe(true);
  await act(async () => latest.loadOlder());
  expect(latest.rows).toHaveLength(100);
  await act(async () => latest.loadOlder());
  expect(latest.rows.map((r) => r.recordId)).toEqual(Array.from({ length: 120 }, (_, i) => row(120 - i).recordId));
  expect(latest.hasOlder).toBe(false);
  expect(latest.cursors).toEqual([null, '50', '100']);
});

it('drops a reply for a filter the user has left', async () => {
  let release: (page: ContactInteractionPage) => void = () => undefined;
  const slow = () =>
    new Promise<ContactInteractionPage>((resolve) => {
      release = resolve;
    });
  await mount({ key: 'all', read: slow, enabled: true });
  const stale = release;
  await mount({ key: 'gmail', read: history(() => 3), enabled: true });
  await act(async () => stale({ items: [row(999)], nextCursor: null }));
  expect(latest.rows.map((r) => r.recordId)).toEqual(['r003', 'r002', 'r001']);
});

it('keeps the shown records when Load older fails and retries the same cursor', async () => {
  const good = history(() => 80);
  let fail = true;
  const asked: Array<string | null> = [];
  const read = async (cursor: string | null) => {
    asked.push(cursor);
    if (cursor && fail) throw Error('reader-unavailable');
    return good(cursor);
  };
  await mount({ key: 'A', read, enabled: true });
  await act(async () => latest.loadOlder());
  expect(latest.rows).toHaveLength(50);
  expect(latest.olderError).toBe('reader-unavailable');
  fail = false;
  await act(async () => latest.retry());
  expect(latest.rows).toHaveLength(80);
  expect(asked).toEqual([null, '50', '50']);
});

it('refreshes in place: new records join at the bottom, a record no longer stored is marked gone where it was', async () => {
  let count = 60;
  const base = history(() => count);
  let drop: string | null = null;
  const read = async (cursor: string | null) => {
    const page = await base(cursor);
    return { ...page, items: page.items.filter((r) => r.recordId !== drop) };
  };
  await mount({ key: 'A', read, enabled: true });
  await act(async () => latest.loadOlder());
  count = 62;
  drop = 'r030';
  await act(async () => latest.refresh());
  expect(latest.rows.slice(0, 2).map((r) => r.recordId)).toEqual(['r062', 'r061']);
  expect(latest.added).toBe(2);
  const gone = latest.rows.find((r) => r.recordId === 'r030');
  expect(gone?.gone).toBe(true);
  expect(latest.rows.indexOf(gone!)).toBe(latest.rows.findIndex((r) => r.recordId === 'r031') + 1);
});

it('refreshes across page boundaries that newer records shifted without marking any record gone', async () => {
  // A keyset reader, like the real one: a cursor continues below the timestamp it names.
  let count = 100;
  const read = async (cursor: string | null): Promise<ContactInteractionPage> => {
    const below = cursor ? Number(cursor) : Infinity;
    const items = Array.from({ length: count }, (_, i) => row(count - i))
      .filter((r) => r.timestamp! < below)
      .slice(0, 50);
    const last = items.at(-1);
    return { items, nextCursor: last && last.timestamp! > 1 ? String(last.timestamp) : null };
  };
  await mount({ key: 'A', read, enabled: true });
  await act(async () => latest.loadOlder());
  expect(latest.rows).toHaveLength(100);
  count = 102;
  await act(async () => latest.refresh());
  expect(latest.rows.filter((r) => r.gone)).toEqual([]);
  expect(latest.rows.map((r) => r.recordId)).toEqual(Array.from({ length: 102 }, (_, i) => row(102 - i).recordId));
  expect(latest.added).toBe(2);
});

it('restores the loaded pages of a saved position', async () => {
  const positions = createConversationPositions(2);
  positions.set('entry1', { filter: '', cursors: [null, '50'] });
  positions.set('entry2', { filter: '', cursors: [null] });
  positions.set('entry3', { filter: '', cursors: [null] });
  expect(positions.get('entry1')).toBeUndefined();
  positions.set('entry2', { filter: '', cursors: [null, '50'] });
  await mount({ key: 'A', read: history(() => 120), enabled: true, restore: positions.get('entry2')!.cursors });
  expect(latest.rows).toHaveLength(100);
});
it('revalidates a source commit held behind the first foreground conversation page', async () => {
  let releaseFirst: (page: ContactInteractionPage) => void = () => undefined;
  const lanes: string[] = [];
  const read = (_cursor: string | null, lane = 'foreground') => {
    lanes.push(lane);
    if (lanes.length === 1)
      return new Promise<ContactInteractionPage>((resolve) => {
        releaseFirst = resolve;
      });
    return Promise.resolve({ items: [row(2), row(1)], nextCursor: null });
  };
  await mount({ key: 'first-commit', read, enabled: true });
  await act(async () => latest.refresh('background'));
  expect(lanes).toEqual(['foreground']);
  await act(async () => releaseFirst({ items: [row(1)], nextCursor: null }));
  expect(lanes).toEqual(['foreground', 'background']);
  expect(latest.rows.map((item) => item.recordId)).toEqual(['r002', 'r001']);
});

it('keeps a queued first-result retry on the foreground lane after a failed initial page', async () => {
  let failFirst: (error: Error) => void = () => undefined;
  const lanes: string[] = [];
  const read = (_cursor: string | null, lane = 'foreground') => {
    lanes.push(lane);
    if (lanes.length === 1)
      return new Promise<ContactInteractionPage>((_resolve, reject) => {
        failFirst = reject;
      });
    return Promise.resolve({ items: [row(1)], nextCursor: null });
  };
  await mount({ key: 'failed-first-commit', read, enabled: true });
  await act(async () => latest.refresh('background'));
  await act(async () => failFirst(new Error('reader unavailable')));
  expect(lanes).toEqual(['foreground', 'foreground']);
  expect(latest.rows.map((item) => item.recordId)).toEqual(['r001']);
});
