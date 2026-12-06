// @vitest-environment jsdom
/**
 * The Slack discussion view's header control (ChatConversationPage's thread pane): it reads `chatDiscussionState`,
 * whose `followed` is whether Threads shows the discussion, and offers Follow or Unfollow from it.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ThreadFollowButton } from './ThreadFollowButton';
import { setBriefForTests } from '../../lib/brief.js';

let root: Root, host: HTMLDivElement;
const discussion = { source: 'slack' as const, accountId: 'a', nativeConversationId: 'C1', parentId: '1.000001' };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const render = async (followed: boolean, onCommitted?: (followed: boolean) => void) =>
  act(async () =>
    root.render(
      React.createElement(ThreadFollowButton, { discussion, followed, onCommitted: onCommitted ?? undefined }),
    ),
  );
const control = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('button[aria-pressed]')!;

it('Slack discussion header offers Follow when not shown and Unfollow when shown', async () => {
  const setChatFollow = vi.fn().mockResolvedValue(undefined),
    committed = vi.fn();
  setBriefForTests({ setChatFollow } as never);
  await render(false, committed);
  expect(control().textContent).toBe('Follow');
  expect(control().getAttribute('aria-pressed')).toBe('false');
  await act(async () => control().click());
  expect(setChatFollow).toHaveBeenCalledWith(discussion, true);
  expect(committed).toHaveBeenCalledWith(true);
  await render(true, committed);
  expect(control().textContent).toBe('Unfollow');
  await act(async () => control().click());
  expect(setChatFollow).toHaveBeenLastCalledWith(discussion, false);
});

it('a failed follow keeps the previous state and offers Retry', async () => {
  const setChatFollow = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValueOnce(undefined),
    committed = vi.fn();
  setBriefForTests({ setChatFollow } as never);
  await render(false, committed);
  await act(async () => control().click());
  expect(control().textContent).toBe('Follow');
  expect(committed).not.toHaveBeenCalled();
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain('Could not follow this discussion.');
  await act(async () => alert.querySelector('button')!.click());
  expect(setChatFollow).toHaveBeenNthCalledWith(2, discussion, true);
  expect(committed).toHaveBeenCalledWith(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
