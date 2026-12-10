// @vitest-environment jsdom
/**
 * The Slack Settings page end to end in the renderer (add-slack-source,
 * add-browser-session-sources): Add Slack workspace signs in in the browser
 * window; `done` opens the picker before any history is read; Sign in again
 * connects that workspace; Free up space deletes only after confirmation.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
vi.mock('../components/AiSettingsSection', () => ({ AiSettingsSection: () => null }));
vi.mock('../components/SourceEmbeddingSection', () => ({ SourceEmbeddingSection: () => null }));
import { SettingsPage } from './SettingsPage';
import type { ConnectorState } from '../../../shared/web/types';
import type { SlackSignInEvent } from '../../../shared/web/slack';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const slack = (accounts: NonNullable<ConnectorState['accounts']>): ConnectorState => ({
  id: 'slack',
  status: accounts.length ? 'connected' : 'not-connected',
  accounts,
});
const facts = {
  pausedUntil: null,
  needsSelection: false,
  windowDays: 365,
  reclaim: { files: 120, bytes: 350 * 1024 * 1024, suggest: true },
};

async function render(status: ConnectorState) {
  let emit: (e: SlackSignInEvent) => void = () => undefined;
  const api = {
    getPreferences: vi.fn(async () => ({
      permissions: { full_disk_access: 'granted', automation: 'unprompted' },
    })),
    listConnectorStatus: vi.fn(async () => [status]),
    // The browser-session brands read the signed-in choices on mount (SignedInChooser).
    browserSignedInChoices: async () => [],
    connectConnector: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    cancelConnect: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    getSlackPicker: vi.fn(async () => ({
      catalog: { state: 'ready', readAt: 1, failedAt: null },
      suggestions: { state: 'ready', readAt: 1 },
      windowDays: 365,
      rows: [],
    })),
    setSlackSelection: vi.fn(async () => ({ id: 'slack', status: 'connected' })),
    freeSlackFiles: vi.fn(async () => ({ files: 120, bytes: 350 * 1024 * 1024 })),
    onSlackSignIn: (cb: (e: SlackSignInEvent) => void) => {
      emit = cb;
      return () => undefined;
    },
  };
  const brief = new Proxy(api as Record<string, unknown>, {
    get: (target, name: string) =>
      target[name] ??
      (name.startsWith('on') ? () => () => {} : name.startsWith('list') ? async () => [] : async () => undefined),
  });
  setBriefForTests(brief);
  await act(async () => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/settings/slack'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/settings/:section', element: React.createElement(SettingsPage) }),
        ),
      ),
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return { api, emit: (e: SlackSignInEvent) => act(() => emit(e)) };
}
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (testId: string) => {
  expect(q(testId), testId).not.toBeNull();
  await act(async () => {
    q(testId)!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};

it('lists Slack in Settings, and Add Slack workspace signs in in the browser, then opens the picker on done', async () => {
  const { api, emit } = await render(slack([]));
  expect(q('settings-section-slack')?.textContent).toContain('Slack');
  await click('add-slack-workspace');
  expect(api.connectConnector).toHaveBeenLastCalledWith('slack', { backfillDays: 365 });
  emit({ state: 'opened' });
  expect(q('slack-picker')).toBeNull();
  // The picker opens before any history is read (spec: Successful sign-in).
  emit({ state: 'done', workspace: 'Acme', accountId: 'acc-1' });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(q('slack-picker')?.textContent).toContain('Choose conversations in Acme');
  expect(api.getSlackPicker).toHaveBeenCalledWith('acc-1');
});

it('Sign in again connects that workspace by its key', async () => {
  const { api } = await render(
    slack([
      {
        id: 'acc-1',
        key: 'slack:T1:U1',
        label: 'Acme',
        count: 3,
        state: 'reconnect-needed',
        message: 'Slack ended Brief’s session.',
        slack: facts,
      },
    ]),
  );
  await click('sign-in-slack-slack:T1:U1');
  expect(api.connectConnector).toHaveBeenLastCalledWith('slack', { accountKey: 'slack:T1:U1' });
});

it('Free up space asks first, then deletes the copies of that workspace only', async () => {
  const { api } = await render(
    slack([{ id: 'acc-1', key: 'slack:T1:U1', label: 'Acme', count: 3, state: 'connected', slack: facts }]),
  );
  await click('free-space-slack-slack:T1:U1');
  expect(q('slack-free-space-question')?.textContent).toContain('120 files (350 MB) from Acme');
  expect(api.freeSlackFiles).not.toHaveBeenCalled();
  await click('slack-free-space-confirm');
  expect(api.freeSlackFiles).toHaveBeenCalledWith('acc-1');
  expect(q('slack-notice')?.textContent).toContain('Deleted 120 file copies from Acme');
});

it('a sign-in that fails says why on the page', async () => {
  const { emit } = await render(slack([]));
  await click('add-slack-workspace');
  emit({ state: 'failed', error: 'cleanup-pending' });
  expect(host.textContent).toContain('earlier Disconnect or deletion has not finished');
});
