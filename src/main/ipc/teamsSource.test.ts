import { expect, test, vi } from 'vitest';
import { createTeamsSourceIpc } from './teamsSource';
import { signInRequestContext } from '../browser-session/signInProgress';

test('Teams source IPC routes account actions independently', async () => {
  const state = {
    accountKey: 'work',
    state: 'off',
    enabled: false,
    generation: 0,
    lastSuccessAt: null,
    errorCode: null,
    conversationCount: 0,
    messageCount: 0,
    selectedCount: 0,
    completeCount: 0,
    historyReady: false,
  } as const;
  let activeRequest: string | undefined;
  const runtime = {
    states: vi.fn(() => [state]),
    connect: vi.fn(async () => {
      await Promise.resolve();
      activeRequest = signInRequestContext.getStore();
      return state;
    }),
    pause: vi.fn(async () => state),
    disconnect: vi.fn(async () => state),
  };
  const ipc = createTeamsSourceIpc(runtime);
  expect(ipc.getTeamsSourceStates({} as never)).toEqual([state]);
  const requestId = '00000000-0000-4000-8000-000000000001';
  await ipc.connectTeamsSource({} as never, 'work', requestId);
  await ipc.pauseTeamsSource({} as never, 'work');
  await ipc.disconnectTeamsSource({} as never, 'work', 'keep');
  expect(runtime.connect).toHaveBeenCalledWith('work');
  expect(activeRequest).toBe(requestId);
  expect(signInRequestContext.getStore()).toBeUndefined();
  expect(runtime.pause).toHaveBeenCalledWith('work');
  expect(runtime.disconnect).toHaveBeenCalledWith('work', 'keep');
});
