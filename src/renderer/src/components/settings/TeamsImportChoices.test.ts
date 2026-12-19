// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief';
import { TeamsImportChoices } from './TeamsImportChoices';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

it('does not show a prior account window while the next account loads', async () => {
  const pending = new Promise<{ windowDays: number; selected: string[] }>(() => {});
  const getTeamsImportSettings = vi.fn((key: string) =>
    key === 'work-a' ? Promise.resolve({ windowDays: 180, selected: [] }) : pending,
  );
  const actions = {
    getTeamsImportSettings,
    setTeamsImportWindow: vi.fn(async () => ({ windowDays: 365, selected: [] })),
    setTeamsImportChoice: vi.fn(async () => ({ windowDays: 365, selected: [] })),
  };
  setBriefForTests({
    readTeamsView: async () => ({ accounts: [], conversations: [], messages: [], more: false, older: false }),
  });
  await act(async () => root.render(React.createElement(TeamsImportChoices, { accountKey: 'work-a', actions })));
  await act(async () => host.querySelector('button')!.click());
  expect(host.querySelector('[data-testid=teams-choices-work-a]')).not.toBeNull();
  expect(document.querySelector('button[aria-pressed="true"]')?.textContent).toBe('6 mo');

  await act(async () => root.render(React.createElement(TeamsImportChoices, { accountKey: 'work-b', actions })));
  expect(document.querySelector('button[aria-pressed="true"]')).toBeNull();
  expect(getTeamsImportSettings).toHaveBeenCalledWith('work-b');
  expect(actions.setTeamsImportWindow).not.toHaveBeenCalled();
});
