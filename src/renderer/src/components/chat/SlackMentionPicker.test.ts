// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief.js';
import { SlackMentionPicker } from './SlackMentionPicker';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLElement;
afterEach(() => {
  if (root) act(() => root.unmount());
  host.remove();
});
it('reads held account people and selects equal names by native ID with keyboard controls', async () => {
  const lookup = vi.fn().mockResolvedValue([
    { userId: 'U1', label: 'Alex', handle: 'alex.one' },
    { userId: 'U2', label: 'Alex', handle: 'alex.two' },
  ]);
  setBriefForTests({ slackMentionSuggestions: lookup });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const textarea = createRef<HTMLTextAreaElement>(),
    choose = vi.fn(),
    dismiss = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        'div',
        null,
        React.createElement('textarea', { ref: textarea }),
        React.createElement(SlackMentionPicker, {
          textarea,
          accountId: 'account',
          query: 'al',
          onChoose: choose,
          onDismiss: dismiss,
        }),
      ),
    ),
  );
  expect(lookup).toHaveBeenCalledWith({ accountId: 'account', query: 'al', limit: 20 });
  expect(host.textContent).toContain('alex.one');
  expect(host.textContent).toContain('alex.two');
  await act(async () =>
    textarea.current!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })),
  );
  await act(async () => textarea.current!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(choose).toHaveBeenCalledWith({ userId: 'U2', label: 'Alex', handle: 'alex.two' });
});
it('reports no held matches and dismisses without selection on Escape', async () => {
  setBriefForTests({ slackMentionSuggestions: vi.fn().mockResolvedValue([]) });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  const textarea = createRef<HTMLTextAreaElement>(),
    choose = vi.fn(),
    dismiss = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        'div',
        null,
        React.createElement('textarea', { ref: textarea }),
        React.createElement(SlackMentionPicker, {
          textarea,
          accountId: 'account',
          query: 'missing',
          onChoose: choose,
          onDismiss: dismiss,
        }),
      ),
    ),
  );
  expect(host.textContent).toContain('No held people match');
  await act(async () =>
    textarea.current!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(dismiss).toHaveBeenCalledTimes(1);
  expect(choose).not.toHaveBeenCalled();
});
