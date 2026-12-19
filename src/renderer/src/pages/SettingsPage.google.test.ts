// @vitest-environment jsdom
/**
 * Settings with two Google accounts (add-multiple-google-accounts,
 * settings-brand-accounts): the Google page offers Add Google account once,
 * and each account's actions reach main with that account: Connect by its
 * key, Cancel and Disconnect by its id. Disconnect is the account's own.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
// The model and search sections are not what this test is about.
vi.mock('../components/AiSettingsSection', () => ({ AiSettingsSection: () => null }));
vi.mock('../components/SourceEmbeddingSection', () => ({ SourceEmbeddingSection: () => null }));
import { SettingsPage } from './SettingsPage';
import type { ConnectorState } from '../../../shared/web/types';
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

const gmail: ConnectorState = {
  id: 'gmail',
  status: 'connected',
  accounts: [
    { id: 'g1', key: 'me@gmail.com', label: 'me@gmail.com', count: 10, state: 'connected' },
    { id: 'g2', key: 'me@work.com', label: 'me@work.com', count: 2, state: 'importing' },
  ],
};
const calendar: ConnectorState = {
  id: 'google-calendar',
  status: 'connected',
  accounts: [
    { id: 'c1', key: 'me@gmail.com', label: 'me@gmail.com', count: 5, state: 'connected' },
    { id: '', key: 'me@work.com', label: 'me@work.com', count: 0, state: 'available' },
  ],
};

async function render() {
  const api = {
    getPreferences: vi.fn(async () => ({
      permissions: {
        full_disk_access: 'granted',
        automation: 'not-determined',
      },
    })),
    listConnectorStatus: vi.fn(async () => [
      gmail,
      calendar,
      { id: 'google-contacts', status: 'not-connected', accounts: [] },
    ]),
    connectConnector: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    cancelConnect: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    disconnectConnector: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    browserSignedInChoices: vi.fn(async () => []),
  };
  // Every other request the page makes on mount answers with nothing, and events never fire.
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
        { initialEntries: ['/settings/google'] },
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
  return api;
}
const click = async (testId: string) => {
  const button = host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  expect(button, testId).not.toBeNull();
  await act(async () => {
    button!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};
/** Opens an account's actions menu from the keyboard and chooses one item; the menu renders in a portal on the body. */
const choose = async (menu: string, item: string) => {
  const trigger = host.querySelector<HTMLButtonElement>(`[data-testid="${menu}"]`);
  expect(trigger, menu).not.toBeNull();
  act(() => {
    trigger!.focus();
    trigger!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  const entry = document.querySelector<HTMLElement>(`[data-testid="${item}"]`);
  expect(entry, item).not.toBeNull();
  await act(async () => {
    entry!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};

it('Add Google account connects with the chosen window and no account', async () => {
  const api = await render();
  expect(host.querySelector('[data-testid="disconnect-gmail"]')).toBeNull();
  await click('add-google-account');
  expect(api.connectConnector).toHaveBeenLastCalledWith('gmail', { backfillDays: expect.any(Number) });
  // One Add: it asks Google for every service, Drive included, in one consent.
  expect(
    [...host.querySelectorAll('[data-testid^="add-google-account"]')].map((b) => b.getAttribute('data-testid')),
  ).toEqual(['add-google-account']);
});

it("each account's actions reach main with that account", async () => {
  const api = await render();
  await click('connect-google-calendar-me@work.com');
  expect(api.connectConnector).toHaveBeenLastCalledWith('google-calendar', { accountKey: 'me@work.com' });
  await click('cancel-gmail-me@work.com');
  expect(api.cancelConnect).toHaveBeenLastCalledWith('gmail', { accountId: 'g2' });
  await choose('google-account-me@work.com-menu', 'disconnect-google-me@work.com');
  expect(host.querySelector('h2#disconnect-title')!.textContent).toBe(
    'Disconnect Gmail, Google Calendar, Google Contacts and Google Drive for me@work.com?',
  );
  await click('confirm-disconnect');
  expect(api.disconnectConnector).toHaveBeenLastCalledWith('gmail', { retention: 'keep', accountId: 'g2' });
});

// Value: protects=one Primary per region on a brand page (docs/DESIGN.md "Buttons", polish-manuscript-red-screens); fails_when=an account's Connect is drawn filled ink again; why_new=no test read the button weights; seam=none
it("the brand's add action is the page's one Primary; an app's Connect is Secondary", async () => {
  await render();
  const page = host.querySelector('[data-testid="settings-brand-google"]')!;
  const primary = [
    ...page.querySelectorAll<HTMLButtonElement>(
      'button.brief-ui-button:not(.brief-ui-button--secondary, .brief-ui-button--ghost, .settings-ghost)',
    ),
  ];
  expect(primary.map((b) => b.getAttribute('data-testid'))).toEqual(['add-google-account']);
  expect(
    host
      .querySelector('[data-testid="connect-google-calendar-me@work.com"]')!
      .classList.contains('brief-ui-button--secondary'),
  ).toBe(true);
  // Apple and Google keep a letter tile; a single-app brand shows its logo.
  expect(host.querySelector('[data-testid="settings-section-google"] .settings-tile')?.textContent).toBe('G');
  expect(host.querySelector('[data-testid="settings-section-slack"] .settings-tile .brief-source-logo')).not.toBeNull();
});
