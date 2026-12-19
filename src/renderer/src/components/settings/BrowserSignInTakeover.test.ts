// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { BrowserProvider, BrowserSignInProgress } from '../../../../shared/web/browserSession';
import { setBriefForTests } from '../../lib/brief';
import { useBrowserSignInTakeover } from '../../lib/browserSignInTakeoverContext';
import { BrowserSignInTakeoverScope } from './BrowserSignInTakeover';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const phase = (
  provider: BrowserProvider,
  phaseName: BrowserSignInProgress['phase'],
  attemptId = 1,
  mode: BrowserSignInProgress['mode'] = 'connect',
): BrowserSignInProgress => ({
  provider,
  source: 'gmail',
  mode,
  phase: phaseName,
  attemptId,
  accountKey: null,
  results: null,
});

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  setBriefForTests(null);
});

async function mount() {
  let notify: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
  const cancel = vi.fn(async () => true);
  setBriefForTests({
    browserSignInProgress: async () => [],
    onBrowserSignInProgress: (listener: typeof notify) => {
      notify = listener;
      return () => {};
    },
    browserSignInCancel: cancel,
  });
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let scope: ReturnType<typeof useBrowserSignInTakeover> = null;
  function Screen() {
    scope = useBrowserSignInTakeover();
    return createElement('button', { id: 'connect' }, 'Connect');
  }
  await act(async () => root.render(createElement(BrowserSignInTakeoverScope, null, createElement(Screen))));
  cleanup = () => {
    act(() => root.unmount());
    host.remove();
  };
  return {
    trigger: host.querySelector<HTMLButtonElement>('#connect')!,
    start: (work: (id: string) => Promise<unknown>) => scope?.run({ mode: 'account', provider: 'google' }, work),
    emit: (...list: BrowserSignInProgress[]) => act(async () => notify?.(list)),
    cancel,
  };
}

const dialog = () => document.querySelector('[role="dialog"]');

it('blocks the shell before main replies and queues Cancel for the same attempt only', async () => {
  const { trigger, start, emit, cancel } = await mount();
  let finish: () => void = () => {};
  let requestId = '';
  trigger.focus();
  await act(async () => {
    void start(
      (id) =>
        new Promise<void>((resolve) => {
          requestId = id;
          finish = resolve;
        }),
    );
  });
  expect(dialog()?.textContent).toContain('Browser is loading…');
  expect(trigger.closest('[inert]')).not.toBeNull();
  expect(dialog()?.contains(document.activeElement)).toBe(true);
  const shortcut = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
  document.activeElement?.dispatchEvent(shortcut);
  expect(shortcut.defaultPrevented).toBe(true);
  const duplicate = vi.fn(async () => {});
  await start(duplicate);
  expect(duplicate).not.toHaveBeenCalled();
  await act(async () => dialog()?.querySelector('button')?.click());
  expect(cancel).not.toHaveBeenCalled();
  await emit({ ...phase('google', 'opening', 1), requestId: 'another-window' });
  expect(cancel).not.toHaveBeenCalled();
  await emit({ ...phase('google', 'done', 1), requestId: 'another-window' });
  expect(cancel).not.toHaveBeenCalled();
  expect(dialog()?.textContent).toContain('Browser is loading…');
  await emit({ ...phase('google', 'opening', 3), requestId });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledWith(3);
  await emit({ ...phase('google', 'done', 3), requestId });
  expect(dialog()?.textContent).toContain('Checking your sign-in…');
  expect(trigger.closest('[inert]')).not.toBeNull();
  await act(async () => {
    finish();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(dialog()).toBeNull();
  expect(trigger.closest('[inert]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it.each([
  ['google', 'Sign in to Google in Chrome.'],
  ['microsoft', 'Sign in to Microsoft in Chrome.'],
  ['slack', 'Sign in to Slack in Chrome.'],
  ['whatsapp', 'Scan the QR code in Chrome with WhatsApp on your phone.'],
  ['apple', 'Sign in to your Apple Account in Chrome.'],
] as const)('shows the instruction for %s while Chrome is open', async (provider, instruction) => {
  const { emit } = await mount();
  await emit(phase(provider, 'open'));
  expect(dialog()?.textContent).toContain('Finish signing in');
  expect(dialog()?.textContent).toContain(`${instruction} Then close the Chrome window to return to Brief.`);
  await emit(phase(provider, 'checking'));
  expect(dialog()?.textContent).toContain('Checking your sign-in…');
  expect(dialog()?.querySelector('button')).toBeNull();
  await emit(phase(provider, 'done'));
  expect(dialog()).toBeNull();
});

it('groups repair phases and ignores a hidden signed-in identity choice', async () => {
  const { emit } = await mount();
  await emit(phase('google', 'checking', 1, 'choose'));
  expect(dialog()).toBeNull();
  await emit({ ...phase('google', 'open', 2, 'repair'), repairAccountCount: 2 });
  await emit(
    { ...phase('google', 'open', 2, 'repair'), repairAccountCount: 2 },
    { ...phase('slack', 'open', 2, 'repair'), repairAccountCount: 2 },
  );
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain('Sign in to the accounts you want to repair in Chrome.');
});

it('releases the shell when main refuses or rejects the request before any progress', async () => {
  const { start } = await mount();
  await act(async () => {
    await start(async () => ({ kind: 'unavailable' }));
  });
  expect(dialog()).toBeNull();
  await act(async () => {
    await expect(
      start(async () => {
        throw new Error('IPC failed');
      }),
    ).rejects.toThrow('IPC failed');
  });
  expect(dialog()).toBeNull();
});

it('releases after its request settles if the final progress event was lost', async () => {
  const { start, emit } = await mount();
  let requestId = '';
  let finish: () => void = () => {};
  await act(async () => {
    void start(
      (id) =>
        new Promise<void>((resolve) => {
          requestId = id;
          finish = resolve;
        }),
    );
  });
  const checking = { ...phase('google', 'checking', 1), requestId };
  await emit(checking);
  expect(dialog()?.textContent).toContain('Checking your sign-in…');
  await act(async () => {
    finish();
  });
  expect(dialog()).toBeNull();
  await emit(checking);
  expect(dialog()).toBeNull();
  await act(async () => {
    await start(async () => ({ kind: 'busy' }));
  });
  expect(dialog()).toBeNull();
  await emit(phase('slack', 'open', 2));
  expect(dialog()?.textContent).toContain('Sign in to Slack in Chrome.');
});
