// @vitest-environment jsdom
/** Unread's Mark all read (consolidate-inbox-filters "Unread offers Mark all read for the current source choice"). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatReadJob } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
import { InboxMarkAllRead } from './InboxMarkAllRead';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let emit: (change: { sequence: number; kind: string; accountIds: string[]; readJob?: ChatReadJob }) => void = () => {};
let start: ReturnType<typeof vi.fn>, cancel: ReturnType<typeof vi.fn>;
const job = (over: Partial<ChatReadJob>): ChatReadJob => ({
  id: 'j1',
  state: 'running',
  total: 300,
  processed: 0,
  skipped: 0,
  error: null,
  ...over,
});
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  start = vi.fn(async () => job({}));
  cancel = vi.fn(async () => job({ state: 'cancelled', processed: 50 }));
  setBriefForTests({
    startInboxMarkAllRead: start,
    cancelInboxMarkAllRead: cancel,
    onInboxLocalChanged: (cb: typeof emit) => ((emit = cb), () => {}),
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const render = (disabled = false) =>
  act(async () =>
    root.render(
      React.createElement(InboxMarkAllRead, { choice: { kind: 'source', source: 'slack', accountId: 'S' }, disabled }),
    ),
  );
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)!;
const status = () => host.querySelector('[role="status"]')?.textContent;
const alert = () => host.querySelector('[role="alert"]')?.textContent;

it('starts for the current choice, reports progress and cancels', async () => {
  await render();
  await act(async () => button('Mark all read').click());
  expect(start).toHaveBeenCalledWith({ choice: { kind: 'source', source: 'slack', accountId: 'S' } });
  await act(async () =>
    emit({ sequence: 1, kind: 'inbox-mark-all-read', accountIds: ['S'], readJob: job({ processed: 100 }) }),
  );
  expect(status()).toBe('Marking read in Brief: 100 of 300.');
  // A second start is refused while one runs.
  expect(button('Mark all read').disabled).toBe(true);
  await act(async () => button('Cancel').click());
  expect(cancel).toHaveBeenCalledWith({ jobId: 'j1' });
  await act(async () =>
    emit({
      sequence: 2,
      kind: 'inbox-mark-all-read',
      accountIds: ['S'],
      readJob: job({ state: 'cancelled', processed: 50 }),
    }),
  );
  expect(status()).toBe('Stopped. 50 of 300 marked read in Brief.');
  expect(button('Cancel')).toBeUndefined();
});

it('reports what was not marked and offers a safe Retry', async () => {
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () =>
    emit({
      sequence: 1,
      kind: 'inbox-mark-all-read',
      accountIds: ['S'],
      readJob: job({ state: 'complete', processed: 300, skipped: 4 }),
    }),
  );
  expect(status()).toBe('Marked 296 read in Brief. 4 were not marked because they changed or were removed.');
  await act(async () =>
    emit({
      sequence: 2,
      kind: 'inbox-mark-all-read',
      accountIds: ['S'],
      readJob: job({ state: 'failed', processed: 50, error: 'chat-read-failed' }),
    }),
  );
  expect(alert()).toContain('Mark all read stopped after 50 of 300.');
  expect(alert()).toContain('250 were not marked read.');
  await act(async () => button('Retry').click());
  expect(start).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenLastCalledWith({ choice: { kind: 'source', source: 'slack', accountId: 'S' } });
});

it('a complete job with nothing skipped names only what was marked', async () => {
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () =>
    emit({
      sequence: 1,
      kind: 'inbox-mark-all-read',
      accountIds: ['S'],
      readJob: job({ state: 'complete', processed: 300 }),
    }),
  );
  expect(status()).toBe('Marked 300 read in Brief.');
  expect(alert()).toBeUndefined();
});

it('ignores another job’s events', async () => {
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () =>
    emit({ sequence: 1, kind: 'inbox-mark-all-read', accountIds: [], readJob: job({ id: 'other', processed: 9 }) }),
  );
  expect(status()).toBe('Marking read in Brief: 0 of 300.');
});

// Value: protects=a report that reaches the window before the start reply is not lost, so progress never sticks at
// the accepted snapshot; fails_when=only events after the reply are taken; why_new=main announces each report as it
// resolves the request, so the event can arrive first; seam=onInboxLocalChanged before startInboxMarkAllRead settles
it('keeps a report that arrives before the start reply', async () => {
  let accept: (value: ChatReadJob) => void = () => {};
  start.mockImplementationOnce(() => new Promise<ChatReadJob>((resolve) => (accept = resolve)));
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () =>
    emit({ sequence: 1, kind: 'inbox-mark-all-read', accountIds: ['S'], readJob: job({ processed: 120 }) }),
  );
  await act(async () => accept(job({})));
  expect(status()).toBe('Marking read in Brief: 120 of 300.');
});

// Value: protects=5.1's retryable refusal is reported truthfully (nothing marked) with a Retry that is a new
// invocation, never success; fails_when=the refusal reads as a generic failure or success; why_new=controller ruling
// on inbox-changed-retry; seam=startInboxMarkAllRead rejecting with the code
it('says nothing was marked when the Inbox changed during the snapshot, and Retry starts again', async () => {
  start.mockRejectedValueOnce(
    new Error("Error invoking remote method 'brief:startInboxMarkAllRead': Error: inbox-changed-retry"),
  );
  await render();
  await act(async () => button('Mark all read').click());
  expect(alert()).toContain('Inbox changed while Mark all read was preparing, so nothing was marked.');
  expect(status() ?? '').toBe('');
  await act(async () => button('Retry').click());
  expect(start).toHaveBeenCalledTimes(2);
  expect(alert()).toBeUndefined();
  expect(status()).toBe('Marking read in Brief: 0 of 300.');
});

it('any other refusal says it could not start and offers Retry', async () => {
  start.mockRejectedValueOnce(new Error('worker-gone'));
  await render();
  await act(async () => button('Mark all read').click());
  expect(alert()).toContain('Could not start Mark all read.');
  expect(button('Retry')).toBeDefined();
});

it('a refused cancel says so and keeps the job running', async () => {
  cancel.mockRejectedValueOnce(new Error('worker-gone'));
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () => button('Cancel').click());
  expect(alert()).toContain('Could not stop Mark all read.');
  expect(status()).toBe('Marking read in Brief: 0 of 300.');
});

// Value: protects=a cancel refused because the job no longer exists (swept, or removed with its account) ends the
// control's job, so Mark all read can be started again; fails_when=the control keeps showing the job as running with
// the trigger disabled until the user leaves Unread; why_new=final review B, parked 6.9; seam=cancelInboxMarkAllRead
it('a cancel refused because the job is gone ends it, and Mark all read can start again', async () => {
  cancel.mockRejectedValueOnce(
    new Error("Error invoking remote method 'brief:cancelInboxMarkAllRead': Error: inbox-read-job-missing"),
  );
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () => button('Cancel').click());
  expect(alert()).toContain('Mark all read is no longer running.');
  expect(status()).toBe('');
  expect(button('Cancel')).toBeUndefined();
  expect(button('Mark all read').disabled).toBe(false);
  await act(async () => button('Mark all read').click());
  expect(start).toHaveBeenCalledTimes(2);
  expect(alert()).toBeUndefined();
});

// Value: protects=after a paused or failed job (nothing resumes it) the user can try again; fails_when=a stopped job
// keeps the trigger disabled or offers no Retry; why_new=final-fix brief item 1 (check the button after paused/failed)
it.each(['paused', 'failed'] as const)('a %s job leaves Mark all read and Retry available', async (state) => {
  await render();
  await act(async () => button('Mark all read').click());
  await act(async () =>
    emit({ sequence: 1, kind: 'inbox-mark-all-read', accountIds: ['S'], readJob: job({ state, processed: 50 }) }),
  );
  expect(alert()).toContain('Mark all read stopped after 50 of 300.');
  expect(button('Mark all read').disabled).toBe(false);
  expect(button('Cancel')).toBeUndefined();
  await act(async () => button('Retry').click());
  expect(start).toHaveBeenCalledTimes(2);
});

it('offers no trigger while the Unread count is pending or zero', async () => {
  await render(true);
  expect(button('Mark all read')).toBeUndefined();
});

// Value: protects=Mark all read is an explicit read of the whole list, so its click lets go of held Unread rows
// (fix-unread-held-row-and-approval-card); fails_when=onStart is not called, or waits for the start's reply;
// why_new=BUG-004 e2e regression (outlook-mail, chat-navigation)
it('calls onStart when the user starts, before main answers', async () => {
  const onStart = vi.fn();
  start.mockImplementation(() => new Promise(() => undefined));
  await act(async () =>
    root.render(
      React.createElement(InboxMarkAllRead, {
        choice: { kind: 'source', source: 'slack', accountId: 'S' },
        disabled: false,
        onStart,
      }),
    ),
  );
  expect(onStart).not.toHaveBeenCalled();
  await act(async () => button('Mark all read').click());
  expect(onStart).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledTimes(1);
});
