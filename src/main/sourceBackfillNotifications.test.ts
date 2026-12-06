import { afterEach, expect, it, vi } from 'vitest';
const send = vi.hoisted(() => vi.fn());
vi.mock('./ipc/events.js', () => ({ sendToWindows: send }));
vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  utilityProcess: {},
  BrowserWindow: { getAllWindows: () => [] },
}));
import { createSourceBackfill } from './sourceBackfill';
import type { SourceSyncCoordinator } from './sourceSyncCoordinator';
afterEach(() => {
  vi.useRealTimers();
  send.mockClear();
});
it('coalesces catalog/native-name publication under one monotonic main sequence', async () => {
  vi.useFakeTimers();
  const owner = createSourceBackfill({ db: () => undefined, coordinator: {} as SourceSyncCoordinator });
  owner.announceChatCatalog('catalog', ['a']);
  owner.announceChatCatalog('catalog', ['a', 'b']);
  owner.announceSourceChange('contacts');
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(150);
  expect(send.mock.calls.filter(([kind]) => kind === 'onChatCatalogChanged')).toEqual([
    ['onChatCatalogChanged', { sequence: 1, kind: 'names', accountIds: [] }],
    ['onChatCatalogChanged', { sequence: 2, kind: 'catalog', accountIds: ['a', 'b'] }],
  ]);
  owner.announceChatCatalog('catalog', ['b']);
  await vi.advanceTimersByTimeAsync(150);
  expect(send.mock.calls.at(-1)).toEqual(['onChatCatalogChanged', { sequence: 3, kind: 'catalog', accountIds: ['b'] }]);
});
// Value: protects=a retention announcement survives coalescing with an ordinary one, so warm pages still drop (Review Focus 5); fails_when=the flag is lost, or an ordinary change carries it; why_new=new field; seam=none
it('marks an account announced as a removal within the window, and no other', async () => {
  vi.useFakeTimers();
  const owner = createSourceBackfill({ db: () => undefined, coordinator: {} as SourceSyncCoordinator });
  owner.announceSourceChange('a');
  owner.announceSourceChange('a', { removal: true });
  owner.announceSourceChange('a');
  owner.announceSourceChange('b');
  await vi.advanceTimersByTimeAsync(150);
  const events = send.mock.calls.filter(([kind]) => kind === 'onSourceDataChanged').map(([, event]) => event);
  expect(events).toEqual([
    { accountId: 'a', sequence: 1, removal: true },
    { accountId: 'b', sequence: 2 },
  ]);
});
// Value: protects=an attention rule write (Contacts, groups, message types: 'contacts'; a conversation: its account)
// starts a priority matching pass through runtime's onAnyChange (add-inbox-priorities D4, A-M2); fails_when=a coalesced
// announcement skips onAnyChange; why_new=review finding; seam=none
it('offers every coalesced announcement, the Contacts one included, to onAnyChange', async () => {
  vi.useFakeTimers();
  const any = vi.fn();
  const owner = createSourceBackfill({
    db: () => undefined,
    coordinator: {} as SourceSyncCoordinator,
    onAnyChange: any,
  });
  owner.announceSourceChange('contacts');
  owner.announceSourceChange('imessage-account');
  owner.announceSourceChange('contacts');
  expect(any).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(150);
  expect(any.mock.calls).toEqual([
    ['contacts', false],
    ['imessage-account', false],
  ]);
});
it('offers each committed account announcement once to local Sent proof after coalescing', async () => {
  vi.useFakeTimers();
  const acquired = vi.fn();
  const owner = createSourceBackfill({
    db: () => undefined,
    coordinator: {} as SourceSyncCoordinator,
    onSourceDataChanged: acquired,
  });
  owner.announceSourceChange('gmail-account');
  owner.announceSourceChange('gmail-account');
  owner.announceSourceChange('removed-account', { removal: true });
  owner.announceSourceChange('contacts');
  await vi.advanceTimersByTimeAsync(150);
  expect(acquired).toHaveBeenCalledTimes(1);
  expect(acquired).toHaveBeenCalledWith('gmail-account');
});
