import { expect, it, vi } from 'vitest';
import { REQUESTS } from './contract';

vi.mock('electron', () => ({ contextBridge: { exposeInMainWorld: () => undefined }, ipcRenderer: {} }));

it('exposes declared reads with background intent and never exposes writes or events', async () => {
  const { buildApi } = await import('../../../preload/index');
  const invoke = vi.fn(async () => null);
  const api = buildApi({ invoke: invoke as never, on: vi.fn() as never, removeListener: vi.fn() as never });
  await api.backgroundReads.getContact('c1');
  expect(invoke).toHaveBeenLastCalledWith('brief:getContact', { __briefRead: { lane: 'background', args: ['c1'] } });
  await api.getContact('c1');
  expect(invoke).toHaveBeenLastCalledWith('brief:getContact', 'c1');
  expect(api.backgroundReads).not.toHaveProperty('setRecordRead');
  expect(api.backgroundReads).not.toHaveProperty('onSourceDataChanged');
  expect(Object.keys(api.backgroundReads).sort()).toEqual(
    Object.entries(REQUESTS)
      .filter(([, spec]) => spec.execution !== 'effect')
      .map(([name]) => name)
      .sort(),
  );
});

it('classifies every request and keeps display queries distinct from effects', () => {
  for (const spec of Object.values(REQUESTS))
    expect(['reader', 'specialized-read', 'main-state-read', 'effect']).toContain(spec.execution);
  expect(REQUESTS.getContact.execution).toBe('reader');
  expect(REQUESTS.inspectContent.execution).toBe('reader');
  expect(REQUESTS.sourceSearch.execution).toBe('specialized-read');
  expect(REQUESTS.setRecordRead.execution).toBe('effect');
});
