// @vitest-environment jsdom
/**
 * The Slack Settings page end to end in the renderer (add-slack-source):
 * Add Slack workspace shows the disclosure and starts nothing until the user
 * continues; `done` opens the picker before any history is read; Sign in
 * again names the workspace; Free up space deletes only after confirmation.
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
  signsOut: true,
};

async function render(status: ConnectorState) {
  let emit: (e: SlackSignInEvent) => void = () => undefined;
  const api = {
    getPreferences: vi.fn(async () => ({
      permissions: { contacts: 'granted', calendars: 'granted', full_disk_access: 'granted', automation: 'unprompted' },
    })),
    listConnectorStatus: vi.fn(async () => [status]),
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

it('lists Slack in Settings, and Add Slack workspace signs in only after the disclosure, then opens the picker', async () => {
  const { api, emit } = await render(slack([]));
  expect(q('settings-section-slack')?.textContent).toContain('Slack');
  await click('add-slack-workspace');
  expect(q('slack-disclosure')).not.toBeNull();
  expect(api.connectConnector).not.toHaveBeenCalled();
  await click('slack-sign-in-start');
  expect(api.connectConnector).toHaveBeenLastCalledWith('slack', {
    backfillDays: 365,
    signInId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
  });
  // Main echoes the dialog's id on every event of this sign-in.
  const signInId = (api.connectConnector.mock.calls.at(-1) as unknown as [string, { signInId: string }])[1].signInId;
  emit({ signInId, state: 'opened' });
  emit({ signInId, state: 'done', workspace: 'Acme', accountId: 'acc-1' });
  // The picker opens when the user chooses it (show-import-progress D7).
  expect(q('slack-picker')).toBeNull();
  await click('slack-sign-in-choose');
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(q('slack-sign-in-dialog')).toBeNull();
  expect(q('slack-picker')?.textContent).toContain('Choose conversations in Acme');
  expect(api.getSlackPicker).toHaveBeenCalledWith('acc-1');
});

it('Sign in again connects that workspace by its key, and Cancel stops the sign-in', async () => {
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
  expect(host.textContent).toContain('Sign in to Acme again');
  await click('slack-sign-in-start');
  expect(api.connectConnector).toHaveBeenLastCalledWith('slack', {
    accountKey: 'slack:T1:U1',
    signInId: expect.any(String),
  });
  await click('slack-sign-in-cancel');
  expect(api.cancelConnect).toHaveBeenLastCalledWith('slack', undefined);
  expect(q('slack-sign-in-dialog')).toBeNull();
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

it('a sign-in main refuses at once shows in the dialog, not as a dialog stuck opening', async () => {
  const { api } = await render(slack([]));
  api.connectConnector.mockRejectedValueOnce(
    new Error('disconnect-pending: Retry the unfinished disconnection in Settings first'),
  );
  await click('add-slack-workspace');
  await click('slack-sign-in-start');
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(q('slack-sign-in-error')?.textContent).toContain('earlier Disconnect or deletion has not finished');
});

// Value: protects=Settings hands the Disconnect dialog the workspace's own session origin, so a pasted session's confirmation says the browser stays signed in (D121); fails_when=SettingsPage stops passing the account row's signsOut; why_new=the Slack Disconnect copy ignored the session's origin; seam=none
it('Disconnect of a workspace signed in with a pasted session says the browser stays signed in; a window session is signed out', async () => {
  await render(
    slack([
      {
        id: 'acc-1',
        key: 'slack:T1:U1',
        label: 'Acme',
        count: 3,
        state: 'connected',
        slack: { ...facts, signsOut: false },
      },
      {
        id: 'acc-2',
        key: 'slack:T2:U2',
        label: 'Community',
        count: 3,
        state: 'connected',
        slack: { ...facts, signsOut: true },
      },
    ]),
  );
  await click('disconnect-slack-slack:T1:U1');
  expect(q('disconnect-dialog-slack')?.textContent).toContain('your browser stays signed in to Slack');
  expect(q('disconnect-dialog-slack')?.textContent).not.toContain('asks Slack to sign');
  await click('disconnect-backdrop');
  await click('disconnect-slack-slack:T2:U2');
  expect(q('disconnect-dialog-slack')?.textContent).toContain('asks Slack to sign its own session out of Community');
});
