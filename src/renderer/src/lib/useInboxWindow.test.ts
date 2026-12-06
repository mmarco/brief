// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  clearInboxWindows,
  useInboxWindow,
  type InboxWindowPage,
  type InboxWindowQuery,
  purgeRemovedInboxAccounts,
} from './useInboxWindow';
import { brief, setBriefForTests } from './brief.js';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root, state: ReturnType<typeof useInboxWindow<{ id: string }, null>>;
const page = (
  start: number,
  count: number,
  older: string | null = null,
  newer: string | null = null,
): InboxWindowPage<{ id: string }, null> => ({
  items: Array.from({ length: count }, (_, i) => ({ id: String(start + i) })),
  total: 150,
  olderCursor: older,
  newerCursor: newer,
  meta: null,
});
const read = vi.fn<(query: InboxWindowQuery) => Promise<InboxWindowPage<{ id: string }, null>>>();
function Probe({ scope = 'one' }: { scope?: string }) {
  state = useInboxWindow(scope, read, 'G');
  return React.createElement('div', null, state.page?.items.map((item) => item.id).join(','), state.error);
}
const mount = async (scope = 'one') => act(async () => root.render(React.createElement(Probe, { scope })));
beforeEach(() => {
  clearInboxWindows();
  read.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  setBriefForTests({ onSourceDataChanged: () => () => {} });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
it('keeps a continuous window while each earlier/later response stays bounded and prepend indices remain stable', async () => {
  read
    .mockResolvedValueOnce(page(50, 50, 'older', 'newer'))
    .mockResolvedValueOnce(page(0, 50, null, 'middle'))
    .mockResolvedValueOnce(page(100, 50, 'middle', null));
  await mount();
  await act(async () => state.load('older'));
  expect(state.page?.items).toHaveLength(100);
  expect(state.firstIndex).toBe(999950);
  await act(async () => state.load('newer'));
  expect(state.page?.items).toHaveLength(150);
  expect(new Set(state.page!.items.map((i) => i.id)).size).toBe(150);
  expect(read.mock.calls).toEqual([
    [{}],
    [{ cursor: 'older', direction: 'older' }],
    [{ cursor: 'newer', direction: 'newer' }],
  ]);
});
it('Back restores expanded messages and anchors only after bounded record revalidation', async () => {
  read.mockResolvedValue(page(50, 50, 'older', 'newer'));
  await mount();
  act(() => {
    state.toggle('60');
    state.remember('65', -18);
  });
  await act(async () => root.render(null));
  read.mockImplementation(async (q) =>
    q.ids
      ? {
          ...page(0, 0),
          items: q.ids
            .filter((id) => id !== '61')
            .reverse()
            .map((id) => ({ id })),
        }
      : page(50, 50, 'older', 'newer'),
  );
  await mount();
  expect(state.restored).toBe(true);
  expect(state.expanded).toEqual(['60']);
  expect(state.anchor()).toEqual({ id: '65', offset: -18 });
  expect(state.page!.items.some((i) => i.id === '61')).toBe(false);
  expect(state.page!.items.slice(0, 3).map((i) => i.id)).toEqual(['50', '51', '52']);
  expect(read.mock.calls.some(([q]) => q.ids?.length === 25)).toBe(true);
});
it('Back revalidates a cached window 25 records at a time', async () => {
  read.mockResolvedValue(page(0, 70));
  await mount();
  await act(async () => root.render(null));
  read.mockImplementation(async (q) => (q.ids ? { ...page(0, 0), items: q.ids.map((id) => ({ id })) } : page(0, 70)));
  read.mockClear();
  await mount();
  expect(read.mock.calls.map(([q]) => q.ids?.length).filter(Boolean)).toEqual([25, 25, 20]);
  expect(state.page?.items).toHaveLength(70);
});
it('fences abandoned scope replies and clears a removed-target window', async () => {
  let release: (p: InboxWindowPage<{ id: string }, null>) => void = () => {};
  read.mockImplementationOnce(() => new Promise((r) => (release = r))).mockResolvedValue(page(1, 2));
  await mount();
  await mount('other');
  await act(async () => release(page(100, 50)));
  expect(state.page!.items.map((i) => i.id)).toEqual(['1', '2']);
  read.mockRejectedValue(Error('inbox-target-missing'));
  await act(async () => state.refresh());
  expect(state.page).toBeNull();
  expect(state.error).toContain('unavailable');
});
it.each(['inbox-conversations-changed', 'ask-thread-changed'])(
  'retries a transient %s before declaring held history unavailable',
  async (error) => {
    read.mockRejectedValueOnce(Error(error)).mockResolvedValueOnce(page(1, 2));
    await mount();
    expect(state.page?.items.map((item) => item.id)).toEqual(['1', '2']);
    expect(state.error).toBe('');
    expect(read).toHaveBeenCalledTimes(2);
  },
);
it.each(['inbox-conversations-changed', 'ask-thread-changed'])(
  'bounds repeated %s retries and retains the unavailable recovery',
  async (error) => {
    read.mockRejectedValue(Error(error));
    await mount();
    expect(state.page).toBeNull();
    expect(state.error).toContain('unavailable');
    expect(read).toHaveBeenCalledTimes(3);
  },
);
it('a failed earlier read preserves the last successful window and offers a truthful error', async () => {
  read.mockResolvedValueOnce(page(50, 50, 'older')).mockRejectedValueOnce(Error('reader offline'));
  await mount();
  await act(async () => state.load('older'));
  expect(state.page!.items).toHaveLength(50);
  expect(state.error).toContain('Could not load');
});
it('account removal purges inactive body sessions so a later mount reads fresh', async () => {
  read.mockResolvedValue(page(1, 2));
  await mount();
  await act(async () => root.render(null));
  purgeRemovedInboxAccounts(new Set());
  read.mockClear();
  await mount();
  expect(read.mock.calls).toEqual([[{}]]);
});

it('independent discussions share their reader session instead of evicting the original after four disclosures', async () => {
  function Session({ slot }: { slot: string }) {
    state = useInboxWindow(slot, read, 'G', undefined, 'conversation');
    return null;
  }
  const open = async (slot: string) => act(async () => root.render(React.createElement(Session, { slot })));
  read.mockResolvedValue(page(1, 2));
  await open('original');
  act(() => state.toggle('expanded'));
  await act(async () => root.render(null));
  for (let i = 0; i < 5; i++) {
    await open('discussion-' + i);
    await act(async () => root.render(null));
  }
  read.mockClear();
  await open('original');
  expect(state.expanded).toEqual(['expanded']);
  expect(read.mock.calls[0]?.[0]).toEqual({ ids: ['1', '2'] });
});

it('retains an active verified window on a temporary refresh error and clears a missing target', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  read.mockResolvedValue(page(1, 2));
  await mount();
  const verified = state.page;
  expect(state.restored).toBe(false);
  read.mockRejectedValue(Error('reader offline'));
  await act(async () => changed({ accountId: 'G', sequence: 1 }));
  expect(state.page).toBe(verified);
  expect(state.restored).toBe(false);
  expect(state.error).toContain('Last verified messages remain shown');
  read.mockRejectedValue(Error('inbox-target-missing'));
  await act(async () => changed({ accountId: 'G', sequence: 2 }));
  expect(state.page).toBeNull();
  expect(state.error).toContain('unavailable');
});

it('announces a removed cached message even when a new message keeps the total unchanged', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let currentStart = 50,
    removed: string | null = null;
  read.mockImplementation(async (query) =>
    query.ids
      ? { ...page(0, 0), items: query.ids.filter((id) => id !== removed).map((id) => ({ id })) }
      : page(currentStart, 50, 'older', 'newer'),
  );
  await mount();
  expect(state.changed).toBe(false);
  currentStart = 100;
  await act(async () => changed({ accountId: 'G', sequence: 1 }));
  expect(state.page?.items[0]?.id).toBe('50');
  expect(state.changed).toBe(false);
  removed = '61';
  await act(async () => changed({ accountId: 'G', sequence: 2 }));
  expect(state.page?.total).toBe(150);
  expect(state.page?.items.some((item) => item.id === '61')).toBe(false);
  expect(state.changed).toBe(true);
});

it('revalidates the merged window after a source change arrives during an older read', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let finishOlder!: (value: InboxWindowPage<{ id: string }, null>) => void;
  read.mockImplementation((query) =>
    query.cursor === 'older'
      ? new Promise<InboxWindowPage<{ id: string }, null>>((resolve) => {
          finishOlder = resolve;
        })
      : Promise.resolve(
          query.ids
            ? { ...page(0, 0), items: query.ids.filter((id) => id !== '55').map((id) => ({ id })) }
            : page(50, 50, 'older', 'newer'),
        ),
  );
  await mount();
  let olderRead!: Promise<void>;
  act(() => {
    olderRead = state.load('older');
  });
  await act(async () => {
    changed({ accountId: 'other', sequence: 1 });
    changed({ accountId: 'G', sequence: 2 });
    changed({ accountId: 'G', sequence: 3 });
  });
  expect(read.mock.calls.some(([query]) => query.ids)).toBe(false);
  await act(async () => {
    finishOlder(page(0, 50, null, 'middle'));
    await olderRead;
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(read.mock.calls.filter(([query]) => query.ids).map(([query]) => query.ids?.length)).toEqual([25, 25, 25, 25]);
  expect(state.page?.items).toHaveLength(99);
  expect(state.page?.items.some((item) => item.id === '55')).toBe(false);
  expect(state.changed).toBe(true);
});

it('revalidates the first history window after a source change arrives during its read', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let finishFirst!: (value: InboxWindowPage<{ id: string }, null>) => void;
  read.mockImplementation((query) =>
    query.ids
      ? Promise.resolve({ ...page(0, 0), items: query.ids.filter((id) => id !== '55').map((id) => ({ id })) })
      : read.mock.calls.filter(([request]) => !request.ids).length === 1
        ? new Promise<InboxWindowPage<{ id: string }, null>>((resolve) => {
            finishFirst = resolve;
          })
        : Promise.resolve(page(50, 50, 'older', 'newer')),
  );
  await mount();
  expect(state.loading).toBe(true);
  await act(async () => changed({ accountId: 'G', sequence: 1 }));
  expect(read.mock.calls.some(([query]) => query.ids)).toBe(false);
  await act(async () => finishFirst(page(50, 50, 'older', 'newer')));
  expect(read.mock.calls.filter(([query]) => query.ids).map(([query]) => query.ids?.length)).toEqual([25, 25]);
  expect(state.page?.items.some((item) => item.id === '55')).toBe(false);
  expect(state.changed).toBe(true);
});

it('retries a failed first window once for a relevant commit received during that read', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let failFirst!: (error: Error) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failFirst = reject;
        }),
    )
    .mockRejectedValueOnce(Error('inbox-conversations-changed'))
    .mockRejectedValueOnce(Error('inbox-conversations-changed'))
    .mockResolvedValue(page(50, 2));
  await mount();
  await act(async () => changed({ accountId: 'G', sequence: 1 }));
  await act(async () => failFirst(Error('inbox-conversations-changed')));
  expect(state.page?.items.map((item) => item.id)).toEqual(['50', '51']);
  expect(state.error).toBe('');
  expect(read).toHaveBeenCalledTimes(4);
});

it.each(['G', 'contacts'])(
  'a later %s commit retries an unavailable first window without reconnecting',
  async (accountId) => {
    let changed: (change: { accountId: string; sequence: number }) => void = () => {};
    Object.assign(brief(), {
      onSourceDataChanged: (fn: typeof changed) => {
        changed = fn;
        return () => {};
      },
    });
    read.mockRejectedValue(Error('reader-unavailable'));
    await mount();
    expect(state.error).toContain('unavailable');
    read.mockResolvedValue(page(1, 2));
    await act(async () => changed({ accountId: 'other', sequence: 1 }));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => changed({ accountId, sequence: 2 }));
    expect(state.page?.items.map((item) => item.id)).toEqual(['1', '2']);
    expect(state.error).toBe('');
    expect(read).toHaveBeenCalledTimes(2);
  },
);

it('coalesces in-flight commits into one failed retry and stops without another change', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let failFirst!: (error: Error) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failFirst = reject;
        }),
    )
    .mockRejectedValue(Error('reader-unavailable'));
  await mount();
  await act(async () => {
    for (let sequence = 1; sequence <= 10; sequence++) changed({ accountId: 'G', sequence });
  });
  await act(async () => failFirst(Error('reader-unavailable')));
  expect(read).toHaveBeenCalledTimes(2);
  expect(state.page).toBeNull();
  expect(state.error).toContain('unavailable');
  await act(async () => {
    await Promise.resolve();
  });
  expect(read).toHaveBeenCalledTimes(2);
});

it('cannot restore an abandoned selection from a pending initial recovery', async () => {
  let changed: (change: { accountId: string; sequence: number }) => void = () => {};
  Object.assign(brief(), {
    onSourceDataChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
  });
  let finishRecovery!: (value: InboxWindowPage<{ id: string }, null>) => void;
  read
    .mockRejectedValueOnce(Error('reader-unavailable'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRecovery = resolve;
        }),
    )
    .mockResolvedValue(page(10, 2));
  await mount();
  await act(async () => changed({ accountId: 'G', sequence: 1 }));
  await mount('other');
  await act(async () => finishRecovery(page(90, 2)));
  expect(state.page?.items.map((item) => item.id)).toEqual(['10', '11']);
  expect(state.key).toBe('other');
  expect(read).toHaveBeenCalledTimes(3);
});
