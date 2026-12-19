// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TeamsSourceRow } from './TeamsSourceRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
});

test('offers independent Connect, Pause and Keep for a work Teams row', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const connect = vi.fn(async () => {});
  const pause = vi.fn(async () => {});
  const disconnect = vi.fn(async () => {});
  const actions = {
    connectTeams: connect,
    pauseTeams: pause,
    disconnectTeams: disconnect,
    getTeamsImportSettings: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportWindow: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportChoice: async () => ({ windowDays: 365, selected: [] }),
  };
  await act(async () => {
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source: {
          accountKey: 'work',
          state: 'off',
          generation: 0,
          enabled: false,
          lastSuccessAt: null,
          errorCode: null,
          conversationCount: 1,
          messageCount: 0,
          selectedCount: 1,
          completeCount: 0,
          historyReady: true,
        },
        actions,
        disabled: false,
      }),
    );
  });
  const click = async (id: string) => {
    const button = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    expect(button).not.toBeNull();
    await act(async () => {
      button!.click();
    });
  };
  await click('connect-teams-work');
  expect(connect).toHaveBeenCalledWith('work');
  await act(async () => {
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source: {
          accountKey: 'work',
          state: 'importing',
          generation: 1,
          enabled: true,
          lastSuccessAt: null,
          errorCode: null,
          conversationCount: 1,
          messageCount: 2,
          selectedCount: 1,
          completeCount: 0,
          historyReady: true,
        },
        actions,
        disabled: false,
      }),
    );
  });
  await click('pause-teams-work');
  expect(pause).toHaveBeenCalledWith('work');
  await click('disconnect-teams-work');
  expect(host.querySelector('input[value=keep]')?.matches(':checked')).toBe(true);
  await click('delete-teams-work');
  expect(disconnect).not.toHaveBeenCalled();
  await click('keep-teams-work');
  await click('confirm-disconnect-teams-work');
  expect(disconnect).toHaveBeenCalledWith('work', 'keep');
});

test('Connect stays disabled without selection or verified read readiness', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const actions = {
    connectTeams: vi.fn(async () => {}),
    pauseTeams: vi.fn(async () => {}),
    disconnectTeams: vi.fn(async () => {}),
    getTeamsImportSettings: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportWindow: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportChoice: async () => ({ windowDays: 365, selected: [] }),
  };
  const state = {
    accountKey: 'work',
    state: 'off' as const,
    enabled: false,
    generation: 0,
    lastSuccessAt: null,
    errorCode: null,
    conversationCount: 1,
    messageCount: 0,
    selectedCount: 0,
    completeCount: 0,
    historyReady: true,
  };
  await act(async () => {
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source: state,
        actions,
        disabled: false,
      }),
    );
  });
  expect(host.querySelector<HTMLButtonElement>('[data-testid="connect-teams-work"]')?.disabled).toBe(true);
  await act(async () => {
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source: { ...state, selectedCount: 1, historyReady: false },
        actions,
        disabled: false,
      }),
    );
  });
  expect(host.querySelector<HTMLButtonElement>('[data-testid="connect-teams-work"]')?.disabled).toBe(true);
  expect(host.textContent).toContain('preserves unread status');
});

test('running Teams history shows saved coverage separately from activity', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        disabled: false,
        source: {
          accountKey: 'work',
          state: 'importing',
          generation: 1,
          enabled: true,
          lastSuccessAt: 100,
          errorCode: 'teams-import-stopped',
          conversationCount: 421,
          messageCount: 900,
          selectedCount: 421,
          completeCount: 143,
          historyReady: true,
        },
        actions: {
          connectTeams: async () => {},
          pauseTeams: async () => {},
          disconnectTeams: async () => {},
          getTeamsImportSettings: async () => ({ windowDays: 365, selected: [] }),
          setTeamsImportWindow: async () => ({ windowDays: 365, selected: [] }),
          setTeamsImportChoice: async () => ({ windowDays: 365, selected: [] }),
        },
      }),
    ),
  );
  expect(host.textContent).toContain('Importing');
  expect(host.textContent).toContain('143 of 421 conversations complete');
  expect(host.textContent).not.toContain('Import stopped');
});

test('partial Teams history shows the next check only when scheduled', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const actions = {
    connectTeams: async () => {},
    pauseTeams: async () => {},
    disconnectTeams: async () => {},
    getTeamsImportSettings: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportWindow: async () => ({ windowDays: 365, selected: [] }),
    setTeamsImportChoice: async () => ({ windowDays: 365, selected: [] }),
  };
  const source = {
    accountKey: 'work',
    state: 'interrupted' as const,
    generation: 1,
    enabled: true,
    lastSuccessAt: null,
    errorCode: 'teams-waiting',
    conversationCount: 2,
    messageCount: 8,
    selectedCount: 2,
    completeCount: 1,
    historyReady: true,
  };
  await act(async () =>
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source,
        actions,
        disabled: false,
      }),
    ),
  );
  expect(host.textContent).toContain('Partial history');
  expect(host.textContent).not.toContain('Next check');
  await act(async () =>
    root!.render(
      React.createElement(TeamsSourceRow, {
        accountKey: 'work',
        accountType: 'work',
        source: { ...source, nextCheckAt: Date.now() + 300000 },
        actions,
        disabled: false,
      }),
    ),
  );
  expect(host.textContent).toContain('Next check in 5 min');
});
