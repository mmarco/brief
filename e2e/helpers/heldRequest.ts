/**
 * Holds every call of one IPC request in main until released (test-only).
 * The wrapper keeps the registry's handler, so validation and the real read
 * still run, only later. While held, nothing the window draws can have come
 * from that request's reply, which makes "drawn without waiting for a read"
 * provable without a wall-clock bound (speed-inbox-and-unread 4.1).
 */
import type { ElectronApplication } from '@playwright/test';

export interface HeldRequest {
  /** Calls the window made while held; none of them has been answered. */
  calls(): Promise<number>;
  /** Answers the held calls and puts the registry's handler back. */
  release(): Promise<void>;
}

interface HeldState {
  calls: number;
  release: () => void;
}
type Handlers = Map<string, (...args: unknown[]) => unknown>;

export async function holdRequest(app: Pick<ElectronApplication, 'evaluate'>, channel: string): Promise<HeldRequest> {
  await app.evaluate(({ ipcMain }, channel) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Handlers })._invokeHandlers;
    const original = handlers.get(channel);
    if (!original) throw new Error(`No handler is registered for ${channel}`);
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const state: HeldState = {
      calls: 0,
      release: () => {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, original as Parameters<typeof ipcMain.handle>[1]);
        open();
      },
    };
    const global = globalThis as unknown as { heldRequests?: Record<string, HeldState> };
    (global.heldRequests ??= {})[channel] = state;
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (...args) => {
      state.calls += 1;
      await gate;
      return original(...args);
    });
  }, channel);
  // app.evaluate sends only the function's source, so each body names the global itself.
  return {
    calls: () =>
      app.evaluate(
        (_electron, channel) =>
          (globalThis as unknown as { heldRequests: Record<string, HeldState> }).heldRequests[channel]!.calls,
        channel,
      ),
    release: () =>
      app.evaluate(
        (_electron, channel) =>
          (globalThis as unknown as { heldRequests: Record<string, HeldState> }).heldRequests[channel]!.release(),
        channel,
      ),
  };
}
