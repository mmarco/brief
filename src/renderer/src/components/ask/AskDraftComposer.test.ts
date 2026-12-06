// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AskDraftComposer } from './AskDraftComposer';
import { setBriefForTests } from '../../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => document.body.replaceChildren());
it('suggestions prefill only and Continue carries a draft without invoking a domain command', async () => {
  const calls = vi.fn();
  setBriefForTests(new Proxy({}, { get: () => calls }));
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  let state: unknown;
  function Location(): React.ReactElement {
    const location = useLocation();
    state = location.state;
    return React.createElement('output', null, location.pathname);
  }
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(AskDraftComposer, { suggestions: ['What did we discuss?'] }),
          React.createElement(Location),
        ),
      ),
    );
    const button = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'What did we discuss?')!;
    act(() => button.click());
    expect(host.querySelector('textarea')?.value).toBe('What did we discuss?');
    expect(host.querySelector('output')?.textContent).toBe('/');
    expect(calls).not.toHaveBeenCalled();
    act(() => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('output')?.textContent).toBe('/ask');
    expect(state).toEqual({ draft: 'What did we discuss?' });
    expect(calls).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
  }
});
