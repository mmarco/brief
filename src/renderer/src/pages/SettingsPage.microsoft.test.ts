// @vitest-environment jsdom
/**
 * Settings with two Microsoft accounts (add-microsoft-outlook-mail): each
 * account's Disconnect names that account, reaches main with its id, and the
 * dialog's link opens Microsoft's sign-in list (browser-session-sources D11)
 * through brief().openExternal, never by navigating the window.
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

const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad:me@outlook.com';
const WORK = '11111111-1111-1111-1111-111111111111:me@contoso.com';
const outlook: ConnectorState = {
  id: 'outlook-mail',
  status: 'connected',
  accounts: [
    {
      id: 'o1',
      key: PERSONAL,
      label: 'me@outlook.com',
      count: 12,
      state: 'connected',
      microsoft: { accountType: 'personal', tenantDomain: null },
    },
    {
      id: 'o2',
      key: WORK,
      label: 'me@contoso.com',
      count: 3,
      state: 'connected',
      microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
    },
  ],
};

async function render() {
  const api = {
    getPreferences: vi.fn(async () => ({
      permissions: { full_disk_access: 'granted', automation: 'granted' },
    })),
    listConnectorStatus: vi.fn(async () => [outlook]),
    // The browser-session brands read the signed-in choices on mount (SignedInChooser).
    browserSignedInChoices: async () => [],
    disconnectConnector: vi.fn(async (id: string) => ({ id, status: 'connected' })),
    openExternal: vi.fn(async () => {}),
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
        { initialEntries: ['/settings/microsoft'] },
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
  const button = document.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  expect(button, testId).not.toBeNull();
  await act(async () => {
    button!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};

// Value: protects=the Disconnect dialog's Microsoft sign-in list link reaches main as an external open, for every
// account type (browser-session-sources D11); fails_when=the page passes no address or opens it any other way;
// why_new=add-microsoft-outlook-mail 9.3, browser path since add-browser-session-sources 17.12; seam=brief()
it.each([
  [PERSONAL, 'o1', 'me@outlook.com'],
  [WORK, 'o2', 'me@contoso.com'],
])('Disconnect for %s links Microsoft’s sign-in list through openExternal', async (key, id, label) => {
  const api = await render();
  await act(async () => {
    const trigger = host.querySelector<HTMLButtonElement>(`[data-testid="microsoft-account-${key}-menu"]`)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await click(`disconnect-microsoft-${key}`);
  expect(host.querySelector('h2#disconnect-title')!.textContent).toBe(`Disconnect Outlook Mail for ${label}?`);
  expect(host.querySelector<HTMLInputElement>('[data-testid="delete-imported-data"]')!.checked).toBe(false);
  expect(host.querySelector('[data-testid="disconnect-dialog-outlook-mail"]')!.textContent).toContain(
    'Microsoft can still list Brief’s Chrome session.',
  );
  await click('browser-provider-page');
  expect(api.openExternal).toHaveBeenCalledWith('https://mysignins.microsoft.com/');
  await click('confirm-disconnect');
  expect(api.disconnectConnector).toHaveBeenLastCalledWith('outlook-mail', { retention: 'keep', accountId: id });
});
