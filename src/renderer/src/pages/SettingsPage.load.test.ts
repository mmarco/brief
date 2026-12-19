// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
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
const rows: ConnectorState[] = [
  {
    id: 'whatsapp',
    status: 'connected',
    accounts: [{ id: 'w', key: 'whatsapp:+14155552699', label: 'number', count: 1, state: 'connected' }],
  },
];
function setup(list = vi.fn(async () => rows)) {
  // Every subscriber hears a change, as the preload's event does: Settings and its signed-in chooser both listen.
  const listeners = new Set<() => void>();
  const api = {
    getPreferences: vi.fn(async () => ({ permissions: { full_disk_access: 'granted' } })),
    listConnectorStatus: list,
    browserUpgradeNotice: vi.fn(async () => ({ appleSources: [] as string[], signInAgain: 0 })),
    browserRepairCandidates: vi.fn(async () => ({
      count: 1,
      candidates: [
        {
          account: { provider: 'google', accountKey: 'ada@example.com' },
          label: 'ada@example.com',
          state: 'sign-in-again',
        },
      ],
    })),
    onBrowserRepairCandidatesChanged: vi.fn(() => () => {}),
    onBrowserRepairProgress: vi.fn(() => () => {}),
    // The browser-session brands read the signed-in choices on mount (SignedInChooser).
    browserSignedInChoices: async () => [],
    getWhatsappHistory: vi.fn(async () => ({ w: { chats: 2, reached: 1, exhausted: 0, pending: 1, unanswered: 0 } })),
    inspectionSummaries: vi.fn(async () => []),
    onConnectorStatusChanged: (cb: () => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
  setBriefForTests(
    new Proxy(api as Record<string, unknown>, {
      get: (t, n: string) =>
        t[n] ?? (n.startsWith('on') ? () => () => {} : n.startsWith('list') ? async () => [] : async () => undefined),
    }),
  );
  return { api, notify: () => listeners.forEach((listener) => listener()) };
}
// The WhatsApp page: it shows the connector status and the focused history read.
const page = () =>
  React.createElement(
    MemoryRouter,
    { initialEntries: ['/settings/whatsapp'] },
    React.createElement(
      Routes,
      null,
      React.createElement(Route, { path: '/settings/:section', element: React.createElement(SettingsPage) }),
    ),
  );
const render = async () => {
  await act(async () => root.render(page()));
};
const brandShown = () => host.querySelector('[data-testid="settings-brand-whatsapp"]') !== null;
it('renders preferences while connector status is still pending', async () => {
  setup(vi.fn(() => new Promise<ConnectorState[]>(() => {})));
  await render();
  expect(brandShown()).toBe(true);
  expect(host.textContent).toContain('Loading connector status');
});
it('reads only focused WhatsApp history', async () => {
  const { api } = setup();
  await render();
  expect(api.inspectionSummaries).not.toHaveBeenCalled();
  expect(api.getWhatsappHistory).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('1 of 2 chats complete');
});
function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
it('coalesces a notification burst into one read and one follow-up', async () => {
  const first = pending<ConnectorState[]>(),
    second = pending<ConnectorState[]>();
  const list = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { notify } = setup(list);
  await render();
  await act(async () => {
    for (let i = 0; i < 20; i++) notify();
  });
  expect(list).toHaveBeenCalledOnce();
  await act(async () => first.resolve([]));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => second.resolve([]));
  expect(list).toHaveBeenCalledTimes(2);
});
it('recovers from initial failure and does not read history for no accounts', async () => {
  const list = vi.fn().mockRejectedValueOnce(Error('worker-exited')).mockResolvedValueOnce([]);
  const { api } = setup(list);
  await render();
  expect(host.textContent).toContain('Connector status unavailable');
  expect(brandShown()).toBe(true);
  const retry = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Retry status')!;
  await act(async () => retry.click());
  expect(host.textContent).not.toContain('Connector status unavailable');
  expect(api.getWhatsappHistory).not.toHaveBeenCalled();
});
it('keeps stale history explicit after a failure and removes it when the account disappears', async () => {
  const { api, notify } = setup();
  await render();
  api.getWhatsappHistory.mockRejectedValueOnce(Error('timeout'));
  await act(async () => notify());
  expect(host.textContent).toContain('any shown coverage is stale');
  expect(host.textContent).toContain('1 of 2 chats complete');
  api.listConnectorStatus.mockResolvedValueOnce([]);
  await act(async () => notify());
  expect(host.textContent).not.toContain('1 of 2 chats complete');
});
it('fences replies from an unmounted page', async () => {
  const first = pending<ConnectorState[]>();
  const { api } = setup(vi.fn(() => first.promise));
  await render();
  await act(async () => root.render(React.createElement('div', null, 'other page')));
  await act(async () => first.resolve(rows));
  expect(host.textContent).toBe('other page');
  expect(api.getWhatsappHistory).not.toHaveBeenCalled();
  setup(vi.fn(async () => []));
  await render();
  expect(host.textContent).not.toContain('1 of 2 chats complete');
});
it('shows focused history loading without delaying preferences or current connector rows', async () => {
  const wait = pending<{
    w: { chats: number; reached: number; exhausted: number; pending: number; unanswered: number };
  }>();
  const { api } = setup();
  api.getWhatsappHistory.mockReturnValueOnce(wait.promise);
  await render();
  expect(host.textContent).toContain('Loading WhatsApp history');
  expect(brandShown()).toBe(true);
  expect(host.textContent).not.toContain('0 of 0');
  await act(async () => wait.resolve({ w: { chats: 1, reached: 1, exhausted: 0, pending: 0, unanswered: 0 } }));
  expect(host.textContent).not.toContain('Loading WhatsApp history');
});

it('opens People on an upgraded profile with analysis off and its own prompt, apart from Ask instructions', async () => {
  const { api } = setup();
  const settings = {
    enabled: false,
    instructions: 'Shipped grouping prompt',
    instructionsRevision: 0,
    consentedRoute: null,
    generation: 0,
    defaultInstructions: 'Shipped grouping prompt',
    backend: 'anthropic',
    modelId: 'claude-x',
    routeFingerprint: 'anthropic:claude-x',
  };
  const people = {
    getGroupSuggestionSettings: vi.fn(async () => settings),
    saveGroupSuggestionSettings: vi.fn(async (save: { instructions?: string }) => ({ ...settings, ...save })),
    getContactGroupSuggestionStatus: vi.fn(async () => ({
      enabled: false,
      readiness: 'off',
      run: 'idle',
      failure: null,
      paused: false,
      lastRunAt: null,
      nextRunAt: null,
      coverage: null,
      backend: 'anthropic',
      modelId: 'claude-x',
    })),
    setLlmSettings: vi.fn(),
    retryContactGroupSuggestions: vi.fn(),
  };
  Object.assign(api, people);
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/settings/people'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/settings/:section', element: React.createElement(SettingsPage) }),
        ),
      ),
    ),
  );
  for (let i = 0; i < 3; i++) await act(async () => {});
  const toggle = host.querySelector<HTMLInputElement>('[data-testid="people-suggestions-enabled"]')!;
  expect(toggle.checked).toBe(false);
  expect(host.querySelector<HTMLTextAreaElement>('[data-testid="people-instructions"]')!.value).toBe(
    'Shipped grouping prompt',
  );
  expect(people.setLlmSettings).not.toHaveBeenCalled();
  expect(people.retryContactGroupSuggestions).not.toHaveBeenCalled();
  expect(people.saveGroupSuggestionSettings).not.toHaveBeenCalled();
});
it('keeps the dismissible upgrade notice without subscribing to group repair in Settings', async () => {
  const { api } = setup();
  api.browserUpgradeNotice.mockResolvedValue({ appleSources: [], signInAgain: 1 });
  await render();
  const notice = host.querySelector('[data-testid="browser-upgrade-notice"]');
  expect(notice?.textContent).toContain('1 account needs you to sign in again');
  expect(host.querySelectorAll('[data-testid="repair-sign-ins"]')).toHaveLength(0);
  expect(api.browserRepairCandidates).not.toHaveBeenCalled();
  expect(api.onBrowserRepairCandidatesChanged).not.toHaveBeenCalled();
  expect(api.onBrowserRepairProgress).not.toHaveBeenCalled();
  act(() => notice?.querySelector('button')?.click());
  expect(host.querySelector('[data-testid="browser-upgrade-notice"]')).toBeNull();
});
