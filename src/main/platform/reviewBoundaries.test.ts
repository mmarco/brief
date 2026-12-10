import { expect, it, vi } from 'vitest';
import { open } from '../../db';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../../db/source/sourceAccounts';
import { listSourceSyncHealth } from '../../db/source/sourceSyncSchedule';
import { sourceSyncPort } from '../sourceSyncRuntime';
import { registered } from '../ipc/testing/registered';
import { isAllowedExternalUrl } from '../externalUrls';
import { createMainWindow } from '../window';

const electron = vi.hoisted(() => ({
  open: vi.fn(),
  handler: undefined as undefined | ((details: { url: string }) => { action: string }),
}));
vi.mock('electron', () => ({
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: (handler: typeof electron.handler) => {
        electron.handler = handler;
      },
      on: vi.fn(),
      session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
    };
    loadFile = vi.fn();
  },
  app: {},
  nativeTheme: {},
  shell: { openExternal: electron.open },
}));

it('omits held enabled Apple accounts from Windows due and attempt paths without recording failures', () => {
  const db = open(':memory:');
  try {
    const apple = ensureSourceAccount(db, 'apple-mail', 'held:apple');
    const gmail = ensureSourceAccount(db, 'gmail', 'held:gmail');
    const connection = setSourceEnabled(db, apple.id, true);
    setSourceEnabled(db, gmail.id, true);
    const run = vi.fn(async () => ({ state: 'completed' as const }));
    const adapter = { executionKey: (source: string, id: string) => source + ':' + id, run };
    const mac = sourceSyncPort(db, adapter, Math.random, 'darwin');
    const held = mac.due().find((row) => row.accountId === apple.id)!;
    const before = listSourceSyncHealth(db).find((row) => row.account_id === apple.id);
    const windows = sourceSyncPort(db, adapter, Math.random, 'win32');
    expect(windows.due().map((row) => row.accountId)).toEqual([gmail.id]);
    expect(windows.attempt(held, 100)).toBe(false);
    expect(listSourceSyncHealth(db).find((row) => row.account_id === apple.id)).toEqual(before);
    expect(getSourceConnection(db, apple.id)).toMatchObject({ enabled: 1, generation: connection.generation });
    expect(run).not.toHaveBeenCalled();
  } finally {
    db.close();
  }
});

// The applenotes: scheme of the removed local Notes reader is refused on every platform (externalUrls.test.ts).
const appleLinks = ['X-APPLE.SYSTEMPREFERENCES:privacy'];
it.each(appleLinks)('rejects normalized Apple link %s through IPC and the shared predicate', (url) => {
  const effect = vi.fn();
  expect(() => registered({ openExternal: effect }, 'win32')('openExternal', url)).toThrow(
    'source-platform-unsupported',
  );
  expect(effect).not.toHaveBeenCalled();
  expect(isAllowedExternalUrl(url, 'win32')).toBe(false);
  expect(isAllowedExternalUrl(url, 'darwin')).toBe(true);
});
it('denies renderer window opens for Apple links on Windows while preserving HTTPS and Mac links', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  electron.open.mockClear();
  createMainWindow(false, 'win32');
  for (const url of appleLinks) expect(electron.handler!({ url })).toEqual({ action: 'deny' });
  expect(electron.open).not.toHaveBeenCalled();
  electron.handler!({ url: 'https://example.test' });
  expect(electron.open).toHaveBeenCalledTimes(1);
  expect(electron.open).toHaveBeenCalledWith('https://example.test');
  electron.open.mockClear();
  createMainWindow(false, 'darwin');
  electron.handler!({ url: appleLinks[0]! });
  expect(electron.open).toHaveBeenCalledTimes(1);
  expect(electron.open).toHaveBeenCalledWith(appleLinks[0]);
  vi.restoreAllMocks();
});
