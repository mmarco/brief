/**
 * Preload — exposes `window.brief`, built from the one declaration of the IPC
 * surface: its types from src/shared/web/ipc/contract.ts, its channels from
 * channels.ts (no zod here; main validates). The renderer never sees Node APIs;
 * everything that touches the database or the file system goes through a
 * declared request, which main validates before any work.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { EVENT_CHANNELS, REQUEST_CHANNELS, BACKGROUND_READ_REQUEST_NAMES } from '../shared/web/ipc/channels.js';
import type { BriefApi } from '../shared/web/ipc/contract.js';

export type { BriefApi };

export function buildApi(
  ipc: Pick<typeof ipcRenderer, 'invoke' | 'on' | 'removeListener'>,
  platform: string = process.platform,
): BriefApi {
  const api: Record<string, unknown> = { platform: platform === 'darwin' ? 'darwin' : 'win32' };
  api.backgroundReads = Object.fromEntries(
    BACKGROUND_READ_REQUEST_NAMES.map((name) => [
      name,
      (...args: unknown[]) => ipc.invoke(REQUEST_CHANNELS[name], { __briefRead: { lane: 'background', args } }),
    ]),
  );
  for (const [name, channel] of Object.entries(REQUEST_CHANNELS)) {
    api[name] = (...args: unknown[]): Promise<unknown> => ipc.invoke(channel, ...args);
  }
  for (const [name, channel] of Object.entries(EVENT_CHANNELS)) {
    api[name] = (cb: (payload: unknown) => void): (() => void) => {
      const listener = (_e: IpcRendererEvent, payload: unknown): void => cb(payload);
      ipc.on(channel, listener);
      return () => ipc.removeListener(channel, listener);
    };
  }
  return api as BriefApi;
}

contextBridge.exposeInMainWorld('brief', buildApi(ipcRenderer));
