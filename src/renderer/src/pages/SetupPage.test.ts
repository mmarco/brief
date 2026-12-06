// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SetupPage } from './SetupPage';
import { setBriefForTests } from '../lib/brief.js';
import { DEFAULT_PREFERENCES, type ConnectorState, type SetupState } from '../../../shared/web/types.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, element: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  element?.remove();
  root = undefined;
  setBriefForTests(null);
});

const SOURCES = [
  'apple-mail',
  'imessage',
  'apple-notes',
  'apple-calendar',
  'apple-contacts',
  'gmail',
  'google-calendar',
  'google-contacts',
  'google-drive',
  'outlook-mail',
  'slack',
  'whatsapp',
  'obsidian',
];
const off = (id: string): ConnectorState => ({ id, status: 'not-connected' });

/** Requests that connect, prompt, probe or download: none may run unless the person pressed its button. */
const EFFECTS = [
  'connectConnector',
  'probeFda',
  'requestFdaRestart',
  'startFdaWatcher',
  'openExternal',
  'downloadLocalAskModel',
  'useFoundLocalAskModel',
  'startLocalAskModel',
  'downloadSourceEmbedding',
  'useInstalledSourceEmbedding',
  'saveAskKey',
  'slackSignInWithDevSession',
  'getLlmapiModels',
  'getOpenRouterModels',
];

/** A bridge fake: every request is a recorded vi.fn; `on*` subscriptions return an unsubscribe and keep the callback. */
function fakeBrief(options: {
  setup: SetupState | null;
  statuses: ConnectorState[];
  fda?: 'granted' | 'denied';
  connect?: (id: string, opts: unknown) => { status: string; error?: string };
}) {
  let setup = options.setup;
  let statuses = options.statuses;
  const listeners: Record<string, Array<() => void>> = {};
  const answers: Record<string, (...args: never[]) => unknown> = {
    platform: () => 'darwin',
    getSetup: () => setup,
    updateSetup: (patch: Partial<SetupState>) => {
      setup = {
        ...(setup ?? { status: 'pending', checked: [], importWindow: null, updatedAt: 0, startedFrom: 'first-run' }),
        ...patch,
        updatedAt: 1,
      };
      return setup;
    },
    getPreferences: () => ({
      ...DEFAULT_PREFERENCES,
      permissions: { ...DEFAULT_PREFERENCES.permissions, full_disk_access: options.fda ?? 'denied' },
    }),
    listConnectorStatus: () => statuses,
    getAppBundlePath: () => '/Applications/Brief.app',
    getWhatsappHistory: () => ({}),
    listSourceSyncStatus: () => [],
    getBootBanner: () => null,
    connectConnector: (id: string, opts: unknown) => options.connect?.(id, opts) ?? { status: 'connected' },
    probeFda: () => 'denied',
  };
  const calls: string[] = [];
  const fns: Record<string, ReturnType<typeof vi.fn>> = {};
  const api = new Proxy(
    {},
    {
      has: (_t, key) => key !== 'backgroundReads',
      get(_t, key) {
        if (typeof key !== 'string') return undefined;
        if (key === 'platform') return 'darwin';
        if (key === 'then') return undefined;
        if (key.startsWith('on'))
          return (fns[key] ??= vi.fn((cb: () => void) => {
            (listeners[key] ??= []).push(cb);
            return () => {};
          }));
        return (fns[key] ??= vi.fn(async (...args: never[]) => {
          calls.push(key);
          const answer = answers[key];
          return answer ? answer(...args) : undefined;
        }));
      },
    },
  );
  return {
    api,
    calls,
    fn: (name: string) => (api as Record<string, ReturnType<typeof vi.fn>>)[name]!,
    setStatuses(next: ConnectorState[]) {
      statuses = next;
    },
    async emit(event: string) {
      await act(async () => {
        for (const cb of listeners[event] ?? []) cb();
      });
    },
  };
}

async function render(
  fake: ReturnType<typeof fakeBrief>,
  entry: string | { pathname: string; state: unknown } = '/setup',
) {
  setBriefForTests(fake.api);
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/setup', element: React.createElement(SetupPage) }),
          React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox page') }),
        ),
      ),
    );
  });
  await settle();
}
async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => {});
}
function button(name: string | RegExp): HTMLButtonElement {
  const found = Array.from(element.querySelectorAll('button')).find((b) =>
    typeof name === 'string' ? b.textContent?.trim() === name : name.test(b.textContent ?? ''),
  );
  if (!found) throw new Error(`No button ${String(name)} in: ${element.textContent}`);
  return found;
}
async function click(target: HTMLElement) {
  await act(async () => {
    target.click();
  });
  await settle();
}
const pending = (checked: string[], importWindow: 90 | 180 | 365 | 730 | null = 180): SetupState => ({
  status: 'pending',
  checked: checked as SetupState['checked'],
  importWindow,
  updatedAt: 1,
  startedFrom: 'first-run',
});

// Value: protects=Setup records intent only (first-run-setup "Checklist only records intent"); fails_when=opening Setup or ticking a source connects, prompts, probes or downloads; why_new=self-contained-mac-install 6.2; seam=the page over the brief() bridge
it('mounting the page calls no connect, permission or download request', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off) });
  await render(fake);
  expect(element.textContent).toContain('Set up Brief');
  expect(element.querySelector('[data-testid="setup-source-gmail"]')).not.toBeNull();
  for (const name of EFFECTS) expect(fake.calls).not.toContain(name);
  expect(fake.calls).not.toContain('updateSetup');
});

it('checking a source calls only updateSetup', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off) });
  await render(fake);
  const before = fake.calls.length;
  const box = element.querySelector<HTMLInputElement>('[data-testid="setup-check-gmail"]')!;
  expect(box.checked).toBe(false);
  await click(box);
  expect(fake.calls.slice(before).filter((name) => name !== 'listConnectorStatus')).toEqual(['updateSetup']);
  expect(fake.fn('updateSetup')).toHaveBeenCalledWith({ checked: ['gmail'] });
  expect(element.querySelector<HTMLInputElement>('[data-testid="setup-check-gmail"]')!.checked).toBe(true);
});

// Value: protects=first-run-setup "Upgraded profile … Inbox opens as before"; fails_when=a Setup opened from Settings ›
// Run setup is recorded as a first-run Setup, which then reopens at every launch; seam=the page's saves over brief()
it('a Setup opened from Settings records that it started there', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off) });
  await render(fake, { pathname: '/setup', state: { from: 'settings' } });
  await click(element.querySelector<HTMLInputElement>('[data-testid="setup-check-gmail"]')!);
  expect(fake.fn('updateSetup')).toHaveBeenCalledWith({ checked: ['gmail'], startedFrom: 'settings' });
  const next = element.querySelector<HTMLButtonElement>('[data-testid="setup-continue"]')!;
  expect(next.disabled).toBe(true);
  await click(element.querySelector<HTMLButtonElement>('[data-testid="setup-window-365"]')!);
  expect(fake.fn('updateSetup')).toHaveBeenCalledWith({ importWindow: 365, startedFrom: 'settings' });
  await click(next);
  expect(element.querySelector('[data-testid="setup-page"]')?.getAttribute('data-step')).toBe('connect');
  await click(button('Back'));
  expect(element.querySelector('[data-testid="setup-page"]')?.getAttribute('data-step')).toBe('sources');
  for (const name of EFFECTS) expect(fake.calls).not.toContain(name);
});

it('shows a connected source as connected and does not offer it to check', async () => {
  const fake = fakeBrief({
    setup: null,
    statuses: SOURCES.map((id) => (id === 'apple-notes' ? { id, status: 'connected' as const } : off(id))),
  });
  await render(fake);
  expect(element.querySelector('[data-testid="setup-check-apple-notes"]')).toBeNull();
  expect(element.querySelector('[data-testid="setup-source-apple-notes"]')!.textContent).toContain('Connected');
});

it('a declined step still advances the walk', async () => {
  const fake = fakeBrief({
    setup: pending(['apple-calendar', 'gmail']),
    statuses: SOURCES.map(off),
    connect: (id) => {
      if (id === 'apple-calendar') {
        fake.setStatuses(
          SOURCES.map((s) => (s === 'apple-calendar' ? { id: s, status: 'permission-denied' as const } : off(s))),
        );
        return { status: 'permission-denied' };
      }
      return { status: 'connected' };
    },
  });
  await render(fake);
  await click(button('Connect'));
  // Calendars: Settings' own explainer comes first, then the macOS prompt (declined here).
  await click(element.querySelector<HTMLButtonElement>('.explainer-modal__primary')!);
  expect(fake.fn('connectConnector')).toHaveBeenCalledWith('apple-calendar');
  const calendar = element.querySelector('[data-testid="setup-walk-apple-calendar"]')!;
  expect(calendar.textContent).toContain('Declined');
  expect(calendar.textContent).toContain('System Settings');
  expect(element.querySelector('[data-testid="setup-walk-google"]')!.textContent).toContain(
    "Add this Google address as a test user of Brief's Google Cloud app first.",
  );
  expect(button('Add Google account')).toBeTruthy();
});

it('passes the import window to every connect that takes one', async () => {
  let fake: ReturnType<typeof fakeBrief>;
  const connected = new Set<string>();
  fake = fakeBrief({
    setup: pending(['apple-mail', 'gmail', 'outlook-mail']),
    statuses: SOURCES.map(off),
    fda: 'granted',
    connect: (id) => {
      connected.add(id);
      fake.setStatuses(SOURCES.map((s) => (connected.has(s) ? { id: s, status: 'connected' as const } : off(s))));
      return { status: 'connected' };
    },
  });
  await render(fake);
  await click(button('Connect'));
  await click(button('Add Google account'));
  await click(button('Add Microsoft account'));
  const connect = fake.fn('connectConnector');
  expect(connect).toHaveBeenCalledWith('apple-mail', { backfillDays: 180 });
  expect(connect).toHaveBeenCalledWith('gmail', { backfillDays: 180 });
  expect(connect).toHaveBeenCalledWith('outlook-mail', { backfillDays: 180 });
});

it('an account connected through Settings while Setup is open shows connected and drops out of the walk', async () => {
  const fake = fakeBrief({ setup: pending(['gmail', 'whatsapp']), statuses: SOURCES.map(off) });
  await render(fake);
  expect(element.querySelector('[data-testid="setup-walk-google"]')!.textContent).toContain('Add Google account');
  fake.setStatuses(
    SOURCES.map((id) =>
      id === 'gmail'
        ? {
            id,
            status: 'connected' as const,
            accounts: [
              { id: 'a', key: 'me@example.com', label: 'me@example.com', count: 0, state: 'importing' as const },
            ],
          }
        : off(id),
    ),
  );
  await fake.emit('onConnectorStatusChanged');
  await settle();
  const google = element.querySelector('[data-testid="setup-walk-google"]')!;
  expect(google.textContent).toContain('Connected');
  expect(google.querySelector('button')).toBeNull();
  expect(element.querySelector('[data-testid="setup-walk-whatsapp"]')!.querySelector('button')).not.toBeNull();
});

// Value: protects=Full Disk Access is detected on return without a restart, and Relaunch is offered only after the person says they switched it on and two checks still fail (first-run-setup "Full Disk Access is guided and detected"); fails_when=Setup claims access the probe did not observe, or never re-checks; why_new=self-contained-mac-install 6.2; seam=window focus and brief:probeFda
it('re-checks Full Disk Access on focus and offers Relaunch after two misses following "I switched it on"', async () => {
  const fake = fakeBrief({ setup: pending(['apple-notes'], null), statuses: SOURCES.map(off) });
  await render(fake);
  // A relaunched Setup resumes at the first step still to do: here, Full Disk Access.
  expect(element.textContent).toContain('Full Disk Access');
  expect(fake.calls).not.toContain('probeFda');
  await click(button('I switched it on'));
  expect(fake.fn('probeFda')).toHaveBeenCalledTimes(1);
  expect(element.textContent).not.toContain('Relaunch Brief');
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await settle();
  expect(fake.fn('probeFda')).toHaveBeenCalledTimes(2);
  expect(button('Relaunch Brief')).toBeTruthy();
  expect(element.textContent).toContain('Still needed');
});

it('Skip setup records the choice and opens the Inbox', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off) });
  await render(fake);
  await click(button('Skip setup'));
  expect(fake.fn('updateSetup')).toHaveBeenCalledWith({ status: 'skipped' });
  expect(element.textContent).toContain('Inbox page');
});
