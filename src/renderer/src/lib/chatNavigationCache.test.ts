import { afterEach, expect, it, vi } from 'vitest';
import { ChatNavigationCache } from './chatNavigationCache';
import type { ChatPage, SourceConversation } from '../../../shared/web/chat';
const scope = { sources: ['slack' as const], accountIds: ['a'] };
const row = (id: string): SourceConversation => ({
  source: 'slack',
  accountId: 'a',
  nativeConversationId: id,
  label: id,
  kind: 'direct',
  count: 1,
  newest: 1,
  unread: 1,
  archived: false,
  selected: true,
  enabled: true,
  unavailable: false,
  coverage: null,
});
const page = (id: string, nextCursor: string | null = null): ChatPage<SourceConversation> => ({
  items: [row(id)],
  total: 2,
  nextCursor,
});
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
afterEach(() => vi.useRealTimers());
it('reuses equivalent scopes and independent modes across mounts, with four inactive LRU slots', async () => {
  const read = vi.fn(async () => page('D1'));
  const cache = new ChatNavigationCache(read);
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  await cache.ensure({ ...scope, accountIds: ['a', 'a'] }, 'recent');
  expect(read).toHaveBeenCalledTimes(1);
  cache.setMode('recent', 'all');
  expect(cache.modes.recent).toBe('all');
  await cache.ensure(scope, 'recent', 'all');
  await cache.ensure(scope, 'recent', 'recent');
  expect(read).toHaveBeenCalledTimes(2);
  for (let i = 0; i < 4; i++) {
    const next = { ...scope, accountIds: [`scope${i}`] };
    cache.activate(next);
    await cache.ensure(next, 'favorites');
  }
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  expect(read).toHaveBeenCalledTimes(6);
  for (let i = 0; i < 5; i++) cache.activate({ ...scope, accountIds: [`new${i}`] });
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  expect(read).toHaveBeenCalledTimes(7);
  cache.dispose();
});
it('coalesces bursts into one follow-up, excludes stale replies, and retains successful rows on failure/retry', async () => {
  vi.useFakeTimers();
  const first = deferred<ChatPage<SourceConversation>>(),
    second = deferred<ChatPage<SourceConversation>>();
  const read = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue(page('retry'));
  const cache = new ChatNavigationCache(read);
  const unsubscribe = cache.subscribe(() => {});
  cache.activate(scope);
  const pending = cache.ensure(scope, 'recent');
  await Promise.resolve();
  cache.invalidate(['a']);
  cache.invalidate(['a']);
  await vi.advanceTimersByTimeAsync(80);
  expect(read).toHaveBeenCalledTimes(1);
  first.resolve(page('stale'));
  await pending;
  expect(read).toHaveBeenCalledTimes(2);
  expect(cache.entry(scope, 'recent').page).toBeNull();
  second.resolve(page('fresh'));
  await cache.entry(scope, 'recent').pending;
  expect(cache.entry(scope, 'recent').page?.items[0]?.label).toBe('fresh');
  cache.invalidate(['a']);
  await vi.advanceTimersByTimeAsync(80);
  expect(cache.entry(scope, 'recent').error).toContain('unavailable');
  expect(cache.entry(scope, 'recent').page?.items[0]?.label).toBe('fresh');
  await cache.retry(scope, 'recent', 'recent');
  expect(cache.entry(scope, 'recent').page?.items[0]?.label).toBe('retry');
  unsubscribe();
  cache.dispose();
});
it('does not reload membership for unrelated accounts or favorite-only invalidation', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async (_scope: unknown, _section: string) => page('D1'));
  const cache = new ChatNavigationCache(read);
  cache.subscribe(() => {});
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  await cache.ensure(scope, 'favorites');
  read.mockClear();
  cache.invalidate(['elsewhere']);
  cache.invalidate(['a'], ['favorites']);
  await vi.advanceTimersByTimeAsync(80);
  expect(read.mock.calls.map((call) => call[1])).toEqual(['favorites']);
  cache.dispose();
});
it('invalidates imported Contact favorites in every Chat scope without reloading conversation sections', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async (_scope: unknown, _section: string) => page('D1'));
  const cache = new ChatNavigationCache(read);
  cache.subscribe(() => {});
  const other = { sources: ['whatsapp' as const], accountIds: ['b'] };
  cache.activate(other);
  await cache.ensure(other, 'favorites');
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  await cache.ensure(scope, 'favorites');
  cache.bindAccounts([{ accountId: 'google', source: 'google-contacts', phase: 'idle' }]);
  read.mockClear();
  cache.invalidateSource('google');
  await vi.advanceTimersByTimeAsync(80);
  expect(read.mock.calls.map((call) => call[1])).toEqual(['favorites']);
  expect(cache.entry(other, 'favorites').dirty).toBe(true);
  expect(cache.entry(scope, 'recent').dirty).toBe(false);
  cache.dispose();
});
it('refreshes Favorites at once on the foreground lane after a committed favorite change', async () => {
  vi.useFakeTimers();
  const background = deferred<ChatPage<SourceConversation>>();
  const read = vi
    .fn()
    .mockResolvedValueOnce(page('before'))
    .mockReturnValueOnce(background.promise)
    .mockResolvedValueOnce(page('after'));
  const cache = new ChatNavigationCache(read);
  cache.subscribe(() => {});
  cache.activate(scope);
  await cache.ensure(scope, 'favorites');
  // A sync change starts a background refresh, which waits behind other background reads.
  cache.invalidate(['a'], ['favorites']);
  await vi.advanceTimersByTimeAsync(80);
  expect(read).toHaveBeenLastCalledWith(scope, 'favorites', 'recent', undefined, 'background');
  // The user's own favorite change does not wait for the debounce or for that read.
  cache.favoritesChanged(['a']);
  // Microtasks only: no timer advances, so the 80 ms debounce cannot have fired.
  await Promise.resolve();
  expect(read).toHaveBeenCalledTimes(3);
  expect(read).toHaveBeenLastCalledWith(scope, 'favorites', 'recent', undefined, 'foreground');
  await cache.entry(scope, 'favorites').pending;
  expect(cache.entry(scope, 'favorites').page?.items[0]?.label).toBe('after');
  // The superseded background reply neither replaces the rows nor starts another read.
  background.resolve(page('stale'));
  await vi.advanceTimersByTimeAsync(80);
  expect(cache.entry(scope, 'favorites').page?.items[0]?.label).toBe('after');
  expect(cache.entry(scope, 'favorites').loading).toBe(false);
  expect(read).toHaveBeenCalledTimes(3);
  cache.dispose();
});
it('replaces alphabetical generations and restarts stale cursors without mixing pages', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(page('first', 'cursor'))
    .mockRejectedValueOnce(new Error('chat-cursor-stale'))
    .mockResolvedValueOnce(page('renamed', 'new'));
  const cache = new ChatNavigationCache(read);
  await cache.ensure(scope, 'recent', 'all');
  await cache.ensure(scope, 'recent', 'all', true);
  await cache.entry(scope, 'recent', 'all').pending;
  expect(cache.entry(scope, 'recent', 'all').page?.items.map((r) => r.label)).toEqual(['renamed']);
  expect(read.mock.calls[2]?.[3]).toBeUndefined();
  cache.dispose();
});
it('evicts removing accounts immediately and fences their pending reads across every scope/mode', async () => {
  const late = deferred<ChatPage<SourceConversation>>();
  const read = vi
    .fn()
    .mockResolvedValueOnce(page('held'))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue(page('deleted'));
  const cache = new ChatNavigationCache(read);
  await cache.ensure(scope, 'recent');
  const pending = cache.ensure(scope, 'recent', 'all');
  cache.evictAccount('a');
  expect(cache.entry(scope, 'recent').page?.items).toEqual([]);
  late.resolve(page('late'));
  await pending;
  await cache.entry(scope, 'recent', 'all').pending;
  expect(cache.entry(scope, 'recent', 'all').page?.items).toEqual([]);
  cache.dispose();
});
it('a long hidden return rereads no recent membership', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const read = vi.fn(async (_scope: unknown, _section: string) => page('D1'));
  const cache = new ChatNavigationCache(read);
  await cache.ensure(scope, 'recent');
  vi.setSystemTime(Date.now() + 61_000);
  await cache.ensure(scope, 'recent');
  expect(read.mock.calls.map((call) => call[1])).toEqual(['recent']);
  cache.dispose();
});

it('evicts accounts omitted from a complete lifecycle snapshot even if the pending phase was missed', async () => {
  const read = vi.fn(async () => page('held'));
  const cache = new ChatNavigationCache(read);
  cache.bindAccounts([{ accountId: 'a', source: 'slack', enabled: true, phase: 'idle' }]);
  await cache.ensure(scope, 'recent');
  cache.bindAccounts([{ accountId: null, source: 'slack' }]);
  expect(cache.entry(scope, 'recent').page?.items).toEqual([]);
  read.mockRejectedValue(new Error('reader-unavailable'));
  await cache.ensure(scope, 'recent');
  expect(cache.entry(scope, 'recent').page?.items).toEqual([]);
  cache.dispose();
});

it('favorites are not refreshed by the clock', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const read = vi.fn(async (_scope: unknown, section: string) =>
    section === 'favorites' ? page('favorite', 'next') : page('DM'),
  );
  const cache = new ChatNavigationCache(read);
  cache.subscribe(() => {});
  await cache.ensure(scope, 'favorites');
  await cache.ensure(scope, 'recent');
  expect(cache.nextMuteExpiry(Date.now())).toBeNull();
  vi.setSystemTime(Date.now() + 400 * 86_400_000);
  cache.clockChanged();
  await cache.ensure(scope, 'favorites');
  await cache.entry(scope, 'favorites').pending;
  expect(read.mock.calls.map((call) => call[1])).toEqual(['favorites', 'recent']);
  expect(cache.entry(scope, 'favorites').page?.items[0]?.label).toBe('favorite');
  expect('favorites' in cache.modes).toBe(false);
  cache.dispose();
});

it('a source/account scope change returns favorites to page 1', async () => {
  const other = { sources: ['whatsapp' as const], accountIds: [] };
  const read = vi.fn(async (_scope: unknown, _section: string, _mode: string, cursor?: string) =>
    cursor ? page(`page-after-${cursor}`, null) : page('first', 'p2'),
  );
  const cache = new ChatNavigationCache(read);
  cache.activate(scope);
  await cache.ensure(scope, 'favorites');
  await cache.ensure(scope, 'favorites', 'recent', true);
  const labels = () => cache.entry(scope, 'favorites').page?.items.map((r) => r.label);
  expect(labels()).toEqual(['first', 'page-after-p2']);
  cache.activate(scope);
  expect(labels()).toEqual(['first', 'page-after-p2']);
  cache.activate(other);
  await cache.ensure(other, 'favorites');
  cache.activate(scope);
  expect(labels()).toEqual(['first']);
  expect(cache.entry(scope, 'favorites').page?.nextCursor).toBe('p2');
  expect(read).toHaveBeenCalledTimes(3);
  await cache.ensure(scope, 'favorites', 'recent', true);
  expect(labels()).toEqual(['first', 'page-after-p2']);
  cache.firstPage(scope, 'favorites');
  expect(labels()).toEqual(['first']);
  expect(cache.entry(scope, 'favorites').page?.nextCursor).toBe('p2');
  cache.dispose();
});

it('coalesces invalidation and fences a read in flight when its account is evicted', async () => {
  vi.useFakeTimers();
  const late = deferred<ChatPage<SourceConversation>>();
  const read = vi
    .fn()
    .mockResolvedValueOnce(page('first'))
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue(page('after'));
  const cache = new ChatNavigationCache(read);
  cache.subscribe(() => {});
  cache.activate(scope);
  await cache.ensure(scope, 'recent');
  await cache.ensure({ ...scope, accountIds: ['a', 'a'] }, 'recent');
  expect(read).toHaveBeenCalledTimes(1);
  cache.invalidate(['a'], ['recent']);
  cache.invalidate(['a'], ['recent']);
  await vi.advanceTimersByTimeAsync(80);
  expect(read).toHaveBeenCalledTimes(2);
  cache.evictAccount('a');
  expect(cache.entry(scope, 'recent').page?.items).toEqual([]);
  late.resolve(page('late'));
  await cache.entry(scope, 'recent').pending;
  await cache.entry(scope, 'recent').pending;
  expect(cache.entry(scope, 'recent').page?.items).toEqual([]);
  cache.dispose();
});
