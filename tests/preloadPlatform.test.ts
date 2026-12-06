import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
}));
import { buildApi } from '../src/preload/index';
it('supplies OS facts before the first renderer call without a user agent or IPC round trip', () => {
  const ipc = { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() };
  expect(buildApi(ipc, 'win32').platform).toBe('win32');
  expect(buildApi(ipc, 'darwin').platform).toBe('darwin');
  expect(ipc.invoke).not.toHaveBeenCalled();
});
