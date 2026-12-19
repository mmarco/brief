// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { SetupPage } from './SetupPage';
import { setBriefForTests } from '../lib/brief.js';
import { resumeStep, setupSteps, walkUnits } from '../lib/setupWalk.js';
import { DEFAULT_PREFERENCES, type ConnectorState, type SetupState } from '../../../shared/web/types.js';
import type { SourceKind } from '../../../shared/web/sourceDescriptors.js';
import {
  BROWSER_DRIVE_DISCLOSURE,
  browserConnectStateLine,
  browserSignInOutcomeText,
  type BrowserProvider,
  type BrowserSignInOutcome,
  type BrowserSignInProgress,
} from '../../../shared/web/browserSession.js';
import { connectBlockView } from '../components/settings/ConnectBlock.js';
import { BrowserSignInTakeoverScope } from '../components/settings/BrowserSignInTakeover.js';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../../shared/web/types.js';
import type { OllamaCatalog } from '../../../shared/web/ollama.js';
import { resetAskReadinessForTests } from '../lib/useAskReadiness.js';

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
  'openOllama',
  'getOllama',
  'downloadSourceEmbedding',
  'useInstalledSourceEmbedding',
  'saveAskKey',
  'getLlmapiModels',
  'getOpenRouterModels',
];

/** A bridge fake: every request is a recorded vi.fn; `on*` subscriptions return an unsubscribe and keep the callback. */
function fakeBrief(options: {
  setup: SetupState | null;
  statuses: ConnectorState[];
  fda?: 'granted' | 'denied';
  connect?: (id: string, opts: unknown) => { status: string; error?: string } | Promise<{ status: string }>;
  progress?: BrowserSignInProgress[];
  /** More answers by request name, over the defaults. */
  answers?: Record<string, (...args: never[]) => unknown>;
}) {
  let setup = options.setup;
  let statuses = options.statuses;
  let progress = options.progress ?? [];
  const listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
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
    browserSignInProgress: () => progress,
    browserSignedInChoices: () => [],
    ...options.answers,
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
          return (fns[key] ??= vi.fn((cb: (...args: unknown[]) => void) => {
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
    /** Main reports a sign-in phase: the read gives it, and the event sends it to the window. */
    async setProgress(next: BrowserSignInProgress[]) {
      progress = next;
      await act(async () => {
        for (const cb of listeners.onBrowserSignInProgress ?? []) cb(next);
      });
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
  withTakeover = false,
) {
  setBriefForTests(fake.api);
  element = document.createElement('div');
  document.body.append(element);
  root = createRoot(element);
  const routes = React.createElement(
    Routes,
    null,
    React.createElement(Route, { path: '/setup', element: React.createElement(SetupPage) }),
    React.createElement(Route, { path: '/inbox', element: React.createElement('p', null, 'Inbox page') }),
  );
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [entry] },
        withTakeover ? React.createElement(BrowserSignInTakeoverScope, null, routes) : routes,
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

it('takes over Setup before the first browser phase and returns to the source on Cancel', async () => {
  let finish: (status: { status: string }) => void = () => {};
  const fake = fakeBrief({
    setup: pending(['gmail', 'apple-mail']),
    statuses: SOURCES.map(off),
    connect: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    answers: { browserSignInCancel: () => true },
  });
  await render(fake, '/setup', true);
  const screen = testId('setup-page');
  await click(testId('setup-connect-google'));
  const mount = () => document.querySelector('[data-testid="browser-sign-in-takeover"]');
  expect(mount()?.textContent).toContain('Browser is loading…');
  expect(screen.closest('[inert]')).not.toBeNull();
  const requestId = fake.fn('connectConnector').mock.calls[0]?.[1]?.browserSignInRequestId;
  expect(typeof requestId).toBe('string');
  await fake.setProgress([{ ...signIn('google', 'gmail', 'open'), attemptId: 41, requestId }]);
  expect(mount()?.textContent).toContain('Sign in to Google in Chrome.');
  await click(mount()!.querySelector('button')!);
  expect(fake.fn('browserSignInCancel')).toHaveBeenCalledWith(41);
  await fake.setProgress([{ ...signIn('google', 'gmail', 'done', 'cancelled'), attemptId: 41, requestId }]);
  await act(async () => {
    finish({ status: 'not-connected' });
  });
  await settle();
  expect(mount()).toBeNull();
  expect(screen.closest('[inert]')).toBeNull();
  expect(testId('setup-walk-google').getAttribute('data-outcome')).toBe('current');
  expect(testId('setup-connect-google').textContent).toBe('Connect');
});
function testId(id: string): HTMLElement {
  const found = element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!found) throw new Error(`No element ${id} in: ${element.textContent}`);
  return found;
}
/** The sign-in progress of `provider` that main reports, with the result of `done`. */
const signIn = (
  provider: BrowserProvider,
  source: string,
  phase: BrowserSignInProgress['phase'],
  outcome?: BrowserSignInOutcome,
): BrowserSignInProgress => ({
  provider,
  source,
  mode: 'connect',
  accountKey: null,
  phase,
  results: outcome ? [{ accountKey: null, label: null, outcome }] : null,
});

// Value: protects=Setup records intent only (first-run-setup "Checklist only records intent"); fails_when=opening Setup or ticking a source connects, prompts, probes or downloads; why_new=self-contained-mac-install 6.2; seam=the page over the brief() bridge
it('mounting the page calls no connect, permission or download request', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off) });
  await render(fake);
  expect(element.textContent).toContain('Set up Brief');
  expect(element.querySelector('[data-testid="setup-source-gmail"]')).not.toBeNull();
  expect(element.querySelector<HTMLInputElement>('[data-testid="setup-check-microsoft-teams"]')?.disabled).toBe(true);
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
    setup: pending(['imessage', 'gmail']),
    statuses: SOURCES.map(off),
    fda: 'granted',
    connect: (id) => {
      if (id === 'imessage') {
        fake.setStatuses(
          SOURCES.map((s) => (s === 'imessage' ? { id: s, status: 'permission-denied' as const } : off(s))),
        );
        return { status: 'permission-denied' };
      }
      return { status: 'connected' };
    },
  });
  await render(fake);
  // Google comes first (add-browser-session-sources task 12.1), with its connect block.
  expect(element.querySelector('[data-testid="connect-block-google"]')).toBeTruthy();
  await click(testId('setup-skip-google'));
  // Messages reads this Mac: macOS refuses its store (declined here).
  await click(testId('setup-connect-imessage'));
  expect(fake.fn('connectConnector')).toHaveBeenCalledWith('imessage', { backfillDays: 180 });
  const messages = element.querySelector('[data-testid="setup-walk-imessage"]')!;
  expect(messages.textContent).toContain('Declined');
  expect(messages.textContent).toContain('System Settings');
  expect(element.querySelector('[data-testid="setup-walk-google"]')!.textContent).toContain('Skipped');
  // A skipped source keeps its connect block: Connect is still offered.
  expect(testId('setup-connect-google').textContent).toBe('Connect');
});

// Value: protects=first-run-setup "Checked sources connect one at a time" (add-browser-session-sources 12.1, D12): the
// browser sign-ins come 1 at a time in the order Google, Microsoft, Slack, WhatsApp, Apple, and the 4 Apple sources share
// 1 Apple Account step; fails_when=the walk puts Apple first, or asks for an Apple sign-in once for each Apple source;
// seam=the walk's view model
it('orders the browser sign-ins Google, Microsoft, Slack, WhatsApp and Apple, with 1 Apple Account step', () => {
  const units = walkUnits(SOURCES as SourceKind[]);
  expect(units.map((unit) => unit.key)).toEqual([
    'google',
    'microsoft',
    'slack',
    'whatsapp',
    'apple',
    'imessage',
    'obsidian',
  ]);
  const apple = units.find((unit) => unit.key === 'apple')!;
  expect(apple.label).toBe('Apple Account');
  expect([...apple.sources].sort()).toEqual(['apple-calendar', 'apple-contacts', 'apple-mail', 'apple-notes']);
  // A subset of the Apple sources still shares the 1 Apple Account step, after WhatsApp.
  expect(walkUnits(['apple-mail', 'apple-notes', 'whatsapp']).map((unit) => [unit.key, unit.sources])).toEqual([
    ['whatsapp', ['whatsapp']],
    ['apple', ['apple-mail', 'apple-notes']],
  ]);
});

// Value: protects=first-run-setup "Full Disk Access is guided and detected" (add-browser-session-sources 12.1): only
// Messages needs Full Disk Access; fails_when=Setup asks for Full Disk Access for an iCloud sign-in, or drops it for
// Messages; seam=the walk's view model
it('asks for Full Disk Access only for Messages', () => {
  const statuses = SOURCES.map(off);
  expect(setupSteps(['apple-mail', 'apple-notes', 'apple-calendar', 'apple-contacts'], statuses)).not.toContain(
    'access',
  );
  expect(setupSteps(['apple-mail', 'imessage'], statuses)).toContain('access');
  expect(resumeStep(pending(['apple-mail', 'apple-notes']), false)).toBe('connect');
  expect(resumeStep(pending(['imessage']), false)).toBe('access');
});

// Value: protects=browser-session-sources "The user signs in manually in a visible window" and first-run-setup scenario
// "Google step": the connect block, with the Drive disclosure, shows before the sign-in window opens, and nothing opens
// unasked; fails_when=the step opens a window on its own, hides the Drive disclosure, or shows the OAuth test-user step
// on the browser path; seam=the walk over the connector status
it('shows the connect block with the Drive disclosure before the Google sign-in, and opens nothing unasked', async () => {
  const fake = fakeBrief({ setup: pending(['gmail', 'outlook-mail']), statuses: SOURCES.map(off) });
  await render(fake);
  const google = element.querySelector('[data-testid="setup-walk-google"]')!;
  const block = google.querySelector('[data-testid="connect-block-google"]')!;
  expect(block.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
    browserConnectStateLine('google', 'idle'),
  );
  expect(block.querySelector('[data-testid="connect-block-drive"]')!.textContent).toBe(BROWSER_DRIVE_DISCLOSURE);
  expect(google.textContent).not.toContain('test user');
  expect(testId('setup-connect-google').textContent).toBe('Connect');
  // The next step shows its connect block only when it is the current step.
  expect(element.querySelector('[data-testid="connect-block-microsoft"]')).toBeNull();
  for (const name of EFFECTS) expect(fake.calls).not.toContain(name);
});

// Value: protects=first-run-setup "Setup shows the same sign-in phases as Settings"; fails_when=Setup states a phase
// or a result in other words than the connect block of Settings, moves on before the result, or gives no Try again
// and no way on after a sign-in that connected nothing; why_new=clarify-source-connection-settings task 6.1;
// seam=the page over the brief() bridge and the sign-in progress event
it('shows the phases and the result of a sign-in as Settings does, and goes on only after the result', async () => {
  let finish: ((state: { status: string }) => void) | undefined;
  const fake = fakeBrief({
    setup: pending(['gmail', 'outlook-mail']),
    statuses: SOURCES.map(off),
    connect: () => new Promise((resolve) => (finish = resolve)),
  });
  await render(fake);
  const google = (): Element => testId('setup-walk-google');
  const state = (): string => google().querySelector('[data-testid="connect-block-state"]')!.textContent ?? '';
  await click(testId('setup-connect-google'));
  expect(fake.fn('connectConnector')).toHaveBeenCalledWith('gmail', { backfillDays: 180 });
  for (const phase of ['opening', 'open', 'checking'] as const) {
    const progress = signIn('google', 'gmail', phase);
    await fake.setProgress([progress]);
    expect(state()).toBe(connectBlockView('google', progress).line);
    expect(google().getAttribute('data-outcome')).toBe('current');
    // Cancel while Chrome opens or is open; no action while Brief checks.
    expect(element.querySelector('[data-testid="setup-cancel-google"]')?.textContent).toBe(
      phase === 'checking' ? undefined : 'Cancel',
    );
  }
  // The window closed with nobody signed in: the block states the result, then the walk goes on.
  await fake.setProgress([signIn('google', 'gmail', 'done', 'nobody-signed-in')]);
  await act(async () => finish?.({ status: 'not-connected' }));
  await settle();
  expect(state()).toBe(browserSignInOutcomeText('nobody-signed-in', 'google'));
  expect(google().getAttribute('data-outcome')).toBe('incomplete');
  expect(testId('setup-walk-microsoft').getAttribute('data-outcome')).toBe('current');
  // "Try again" starts the sign-in again.
  expect(testId('setup-connect-google').textContent).toBe('Try again');
  await click(testId('setup-connect-google'));
  expect(fake.fn('connectConnector')).toHaveBeenCalledTimes(2);
});

it('a cancelled sign-in keeps the source as the current step with Connect', async () => {
  let progress: BrowserSignInProgress[] = [];
  const fake = fakeBrief({
    setup: pending(['gmail', 'outlook-mail']),
    statuses: SOURCES.map(off),
    connect: () => {
      progress = [signIn('google', 'gmail', 'done', 'cancelled')];
      return { status: 'not-connected' };
    },
  });
  await render(fake);
  await click(testId('setup-connect-google'));
  await fake.setProgress(progress);
  expect(testId('setup-walk-google').getAttribute('data-outcome')).toBe('current');
  expect(testId('setup-connect-google').textContent).toBe('Connect');
});

// Value: protects=first-run-setup scenario "One declined" and "Apple sources without Messages" (add-browser-session-sources
// 12.1, 12.2): the Apple Account signs in from 1 step with no Full Disk Access step, and a window closed before the
// sign-in completes shows Retry while the walk goes on; fails_when=the Apple step waits for Full Disk Access, or a
// closed window stops the walk; seam=the page over the brief() bridge
it('signs in the Apple Account without Full Disk Access, and a closed window shows Try again and moves on', async () => {
  const fake = fakeBrief({
    setup: pending(['apple-mail', 'apple-notes', 'obsidian']),
    statuses: SOURCES.map(off),
    connect: () => {
      // Main reports the result before Connect returns.
      void fake.setProgress([signIn('apple', 'apple-mail', 'done', 'nobody-signed-in')]);
      return { status: 'not-connected' };
    },
  });
  await render(fake);
  expect(element.querySelector('[data-testid="setup-page"]')?.getAttribute('data-step')).toBe('connect');
  const apple = (): Element => element.querySelector('[data-testid="setup-walk-apple"]')!;
  expect(apple().getAttribute('data-outcome')).toBe('current');
  expect(apple().querySelector('[data-testid="connect-block-apple"]')).not.toBeNull();
  await click(testId('setup-connect-apple'));
  expect(fake.fn('connectConnector')).toHaveBeenCalledWith('apple-mail', { backfillDays: 180 });
  expect(fake.calls).not.toContain('probeFda');
  expect(element.querySelector('[data-testid="fda-request-modal"]')).toBeNull();
  expect(apple().textContent).toContain('Sign-in not completed');
  expect(apple().textContent).toContain(browserSignInOutcomeText('nobody-signed-in', 'apple'));
  expect(testId('setup-connect-apple').textContent).toBe('Try again');
  expect(element.querySelector('[data-testid="setup-walk-obsidian"]')!.getAttribute('data-outcome')).toBe('current');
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
  await click(testId('setup-connect-google'));
  await click(testId('setup-connect-microsoft'));
  await click(testId('setup-connect-apple'));
  const connect = fake.fn('connectConnector');
  expect(connect).toHaveBeenCalledWith('apple-mail', { backfillDays: 180 });
  expect(connect).toHaveBeenCalledWith('gmail', { backfillDays: 180 });
  expect(connect).toHaveBeenCalledWith('outlook-mail', { backfillDays: 180 });
});

it('an account connected through Settings while Setup is open shows connected and drops out of the walk', async () => {
  const fake = fakeBrief({ setup: pending(['gmail', 'whatsapp']), statuses: SOURCES.map(off) });
  await render(fake);
  expect(element.querySelector('[data-testid="setup-walk-google"]')!.textContent).toContain('Connect a Google account');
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
  const fake = fakeBrief({ setup: pending(['imessage']), statuses: SOURCES.map(off) });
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

it('offers Teams choices for a signed-in work account without connecting it or changing mail', async () => {
  const fake = fakeBrief({
    setup: null,
    statuses: [
      {
        id: 'outlook-mail',
        status: 'connected',
        accounts: [
          {
            id: 'm',
            key: 'work',
            label: 'alex@example.org',
            count: 2,
            state: 'connected',
            microsoft: { accountType: 'work', tenantDomain: 'example.org' },
          },
        ],
      },
    ],
  });
  await render(fake);
  expect(element.querySelector('[data-testid="teams-choose-work"]')).not.toBeNull();
  expect(element.querySelector<HTMLButtonElement>('[data-testid="connect-teams-work"]')?.disabled).toBe(true);
  expect(fake.calls).not.toContain('connectTeamsSource');
  expect(fake.calls).not.toContain('connectConnector');
});

/** The answers for Setup's Ask step: the saved vendor, every key missing, and the user's Ollama. */
const askAnswers = (
  backend: LlmSettings['ask']['backend'],
  ollama: OllamaCatalog = { state: 'not-running', version: null, installed: 0, ask: [], matching: [] },
  appInstalled = true,
): Record<string, (...args: never[]) => unknown> => ({
  getLlmSettings: () => ({ ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend } }),
  getAskBackendReadiness: () => ({
    anthropic: false,
    llmapi: false,
    openrouter: false,
    openai: false,
    keyStatus: { openrouter: 'missing', anthropic: 'missing', openai: 'missing', llmapi: 'missing' },
  }),
  getOllamaCatalog: () => ollama,
  ollamaAppInstalled: () => appInstalled,
  // The Search step after Ask: its model state is not read here.
  getSourceEmbeddings: () => {
    throw new Error('not read in this test');
  },
});

/** From a Setup with no sources, Continue twice reaches the Ask step. */
async function openAskStep(fake: ReturnType<typeof fakeBrief>): Promise<void> {
  resetAskReadinessForTests();
  await render(fake);
  await click(testId('setup-continue'));
  await click(testId('setup-continue'));
  expect(testId('setup-page').getAttribute('data-step')).toBe('ask');
}

// Value: protects=first-run-setup "Setup covers Ask and models": the Ask step offers Settings' vendor row in its order
// with OpenRouter as the default and only the selected vendor's key field, and nothing is saved or read from a cloud
// vendor before the person acts; the cloud vendor line names background matching (final review finding 3);
// fails_when=Setup shows another order, another default, Settings' model or matching sections, saves a key on its own,
// or hides that matching also sends messages to the vendor; seam=SetupPage over the brief() bridge
it('setup shows the vendor row with openrouter selected', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off), answers: askAnswers('openrouter') });
  await openAskStep(fake);
  expect([...testId('ai-ask-backend').querySelectorAll('button')].map((b) => b.textContent)).toEqual([
    'OpenRouter',
    'Claude',
    'OpenAI',
    'Ollama · this Mac',
    'LLM API',
  ]);
  expect(testId('ai-ask-backend-openrouter').getAttribute('aria-pressed')).toBe('true');
  expect(element.textContent).toContain('AI vendor');
  expect(testId('ai-ask-backend-hint').textContent).toMatch(/^Everything below uses OpenRouter/);
  // Setup can turn background matching on without Settings' matching disclosure, so the vendor line names it.
  expect(testId('ai-ask-backend-hint').textContent).toMatch(
    / Inbox priority matching also sends new messages there in the background once you add a priority\.$/,
  );
  expect(element.querySelectorAll('[data-testid="ai-ask-key"]').length).toBe(1);
  expect(element.querySelector('[data-testid="ai-ask-section"]')).toBeNull();
  expect(element.querySelector('[data-testid="ai-priority-matching-switch"]')).toBeNull();
  expect(element.querySelector('[data-testid="ai-ollama-status"]')).toBeNull();
  expect(element.textContent).not.toContain('Not available');
  expect(testId('setup-continue').hasAttribute('disabled')).toBe(false);
  for (const name of [...EFFECTS, 'getOllamaCatalog', 'getDecisionModels', 'setLlmSettings'])
    expect(fake.calls).not.toContain(name);
});

// Value: protects=first-run-setup "Ollama not running in Setup": Setup shows Ollama's status with Open Ollama (or Get
// Ollama) and Check again, starts nothing by itself, and the person can continue without it; fails_when=Setup hides the
// status, starts or downloads anything, or blocks Continue; seam=SetupPage over the brief() bridge
it('setup ollama not running offers Open or Get Ollama and continue', async () => {
  const fake = fakeBrief({ setup: null, statuses: SOURCES.map(off), answers: askAnswers('ollama') });
  await openAskStep(fake);
  expect(testId('ai-ask-backend-ollama').getAttribute('aria-pressed')).toBe('true');
  expect(testId('ai-ask-backend-hint').textContent).not.toContain('Inbox priority matching');
  expect(testId('ai-ollama-status-text').textContent).toBe('Not running on this Mac');
  expect(testId('ai-ollama-open').textContent).toBe('Open Ollama');
  expect(testId('ai-ollama-check').textContent).toBe('Check again');
  expect(element.querySelector('[data-testid="ai-ollama-get"]')).toBeNull();
  expect(element.querySelector('[data-testid="ai-ask-key"]')).toBeNull();
  expect(element.querySelector('[data-testid="ai-ask-ollama-model"]')).toBeNull();
  for (const name of EFFECTS) expect(fake.calls).not.toContain(name);
  await click(testId('ai-ollama-check'));
  expect(fake.fn('getOllamaCatalog')).toHaveBeenLastCalledWith(true);
  await click(testId('ai-ollama-open'));
  expect(fake.fn('openOllama')).toHaveBeenCalledOnce();
  await click(testId('setup-continue'));
  expect(testId('setup-page').getAttribute('data-step')).toBe('search');
  expect(fake.calls).not.toContain('getOllama');
  act(() => root?.unmount());
  element.remove();
  root = undefined;

  const notInstalled = fakeBrief({
    setup: null,
    statuses: SOURCES.map(off),
    answers: askAnswers('ollama', undefined, false),
  });
  await openAskStep(notInstalled);
  expect(element.querySelector('[data-testid="ai-ollama-open"]')).toBeNull();
  await click(testId('ai-ollama-get'));
  expect(notInstalled.fn('getOllama')).toHaveBeenCalledOnce();
  expect(notInstalled.calls).not.toContain('openOllama');
});
