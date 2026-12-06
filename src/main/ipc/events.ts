/**
 * The only way main sends an event to the window (ipc-boundary spec). Every
 * event is declared in src/shared/web/ipc/contract.ts; a send to a window
 * torn down mid-send is logged and never fails the caller's work.
 */
import { BrowserWindow } from 'electron';
import { EVENTS, type EventName, type EventPayload } from '../../shared/web/ipc/contract';

interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}
export type SendEvent = <K extends EventName>(
  name: K,
  ...payload: EventPayload<K> extends void ? [] : [EventPayload<K>]
) => void;

export function createEventSender(windows: () => readonly WindowLike[]): SendEvent {
  return (name, ...payload) => {
    const channel = EVENTS[name].channel;
    for (const win of windows()) {
      if (win.isDestroyed()) continue;
      try {
        win.webContents.send(channel, ...payload);
      } catch (err) {
        console.warn(`[ipc] could not send ${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
}

/** Every open Brief window. */
export const sendToWindows: SendEvent = createEventSender(() => BrowserWindow.getAllWindows());
