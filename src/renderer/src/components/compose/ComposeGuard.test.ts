import { registerSettingsGuard } from '../../lib/settingsLeave';
// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import type { ComposeStatus } from '../../../../shared/web/emailCompose';
import { setBriefForTests } from '../../lib/brief';
import { registerLocalDraft, claimComposer, type ComposerHandle } from '../../lib/composeRegistry';
import { TOAST_EVENT } from '../../lib/openInSource';
import { ComposeGuard } from './ComposeGuard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('does not call an uncertain save or discard “Not sent”', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let listener: ((status: ComposeStatus) => void) | null = null;
  const notices: string[] = [];
  const onToast = (event: Event): void => {
    notices.push((event as CustomEvent<{ message: string }>).detail.message);
  };
  window.addEventListener(TOAST_EVENT, onToast);
  setBriefForTests({
    onComposeStatus: (next: (status: ComposeStatus) => void) => {
      listener = next;
      return () => {
        listener = null;
      };
    },
    onComposeQuit: () => () => undefined,
    onSourceDataChanged: () => () => undefined,
  });
  const router = createMemoryRouter([{ path: '/', element: React.createElement(ComposeGuard) }]);
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  const base = { composeId: 'c1', revision: 1, localSavedRevision: 1, providerSavedRevision: null, operationId: 'op' };
  await act(async () => {
    listener?.({ ...base, state: 'unknown', operation: 'save' });
    listener?.({ ...base, state: 'unknown', operation: 'discard' });
  });
  expect(notices).toEqual([]);
  await act(async () => listener?.({ ...base, state: 'unknown', operation: 'send' }));
  expect(notices).toEqual(['Not sent']);
  act(() => root.unmount());
  router.dispose();
  host.remove();
  window.removeEventListener(TOAST_EVENT, onToast);
  setBriefForTests(null);
});

it('a rejected local save keeps a sibling mail session open on direct navigation', async () => {
  // This route has no loaders. Node's Request cannot use a jsdom signal.
  vi.stubGlobal(
    'Request',
    class extends Request {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const { signal: _signal, ...options } = init ?? {};
        super(input, options);
      }
    },
  );
  const host = document.createElement('div');
  const root = createRoot(host);
  setBriefForTests({
    onComposeStatus: () => () => {},
    onComposeQuit: () => () => {},
    onSourceDataChanged: () => () => {},
  });
  const router = createMemoryRouter([{ path: '*', element: React.createElement(ComposeGuard) }]);
  const close = vi.fn(async () => 'closed' as const);
  const release = claimComposer('mail', {
    composeId: () => null,
    hasPendingWork: () => true,
    focus: () => {},
    close,
    abandon: vi.fn(),
  });
  const flush = vi
    .fn(async () => true)
    .mockRejectedValueOnce(new Error('disk'))
    .mockResolvedValueOnce(false);
  const remove = registerLocalDraft({ blocks: () => true, flush });
  try {
    await act(async () => root.render(React.createElement(RouterProvider, { router })));
    for (const path of ['/one', '/two']) {
      await act(async () => router.navigate(path));
      expect(router.state.location.pathname).toBe('/');
      expect(close).not.toHaveBeenCalled();
    }
    flush.mockResolvedValueOnce(false);
    await act(async () => router.navigate('/replacement', { replace: true }));
    expect(router.state.location.pathname).toBe('/');
    await act(async () => router.navigate('/three'));
    expect(router.state.location.pathname).toBe('/three');
    expect(close).toHaveBeenCalledOnce();
    remove();
    await act(async () => router.navigate('/four'));
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllGlobals();
    remove();
    if (release) release();
    act(() => root.unmount());
    router.dispose();
    setBriefForTests(null);
  }
});

it('quit keeps a composer with a pending send open and closes the others', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let quit: (() => void) | null = null;
  const answers: string[] = [];
  setBriefForTests({
    onComposeStatus: () => () => undefined,
    onComposeQuit: (next: () => void) => {
      quit = next;
      return () => {
        quit = null;
      };
    },
    composeQuitAnswer: async (value: string) => {
      answers.push(value);
    },
    onSourceDataChanged: () => () => undefined,
  });
  const composer = (composeId: string, sendPending: boolean) => {
    const close = vi.fn(async (): Promise<'closed' | 'unsaved'> => 'closed');
    const handle: ComposerHandle = {
      focus: () => {},
      composeId: () => composeId,
      close,
      abandon: vi.fn(),
      sendPending: () => sendPending,
    };
    return { handle, close };
  };
  const pending = composer('pending-1', true);
  const editing = composer('edit-1', false);
  const releases = [claimComposer('pending-key', pending.handle), claimComposer('edit-key', editing.handle)];
  const router = createMemoryRouter([{ path: '/', element: React.createElement(ComposeGuard) }]);
  await act(async () => root.render(React.createElement(RouterProvider, { router })));
  const releaseGuard = registerSettingsGuard(async () => false);
  await act(async () => quit?.());
  expect(answers).toEqual(['unsaved']);
  expect(editing.close).not.toHaveBeenCalled();
  releaseGuard();
  answers.length = 0;
  await act(async () => quit?.());
  expect(pending.close).not.toHaveBeenCalled();
  expect(pending.handle.abandon).not.toHaveBeenCalled();
  expect(editing.close).toHaveBeenCalledTimes(1);
  expect(answers).toEqual(['closed']);
  for (const release of releases) if (release) release();
  act(() => root.unmount());
  router.dispose();
  host.remove();
  setBriefForTests(null);
});
