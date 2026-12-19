// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from './brief.js';
import type { SlackSendAttempt, SlackSendChange } from '../../../shared/web/slackSend';
import { useSlackSend } from './useSlackSend';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const attempt: SlackSendAttempt = {
  id: '11111111-1111-4111-8111-111111111111',
  accountId: 'account',
  generation: 1,
  teamId: 'T1',
  selfId: 'U1',
  draftId: '22222222-2222-4222-8222-222222222222',
  draftRevision: 3,
  predecessorId: null,
  nativeConversationId: 'C1',
  parentId: null,
  body: 'Hello',
  composition: null,
  payload: 'Hello',
  payloadDigest: 'a'.repeat(64),
  clientMessageId: '33333333-3333-4333-8333-333333333333',
  state: 'waiting',
  error: null,
  retryAfter: null,
  receipt: null,
  published: false,
  createdAt: 1,
  updatedAt: 1,
};
let root: Root, host: HTMLElement, current: ReturnType<typeof useSlackSend>, listener: (event: SlackSendChange) => void;
const list = vi.fn(),
  action = vi.fn();
function Harness({ draftId, accountId }: { draftId: string | null; accountId: string | null }) {
  current = useSlackSend(draftId, accountId);
  return React.createElement('p', null, current.attempts.map((item) => item.state).join(','));
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  list.mockReset();
  action.mockReset();
  list.mockResolvedValue({ items: [attempt], nextCursor: null });
  action.mockResolvedValue(attempt);
  setBriefForTests({
    slackSendAttempts: list,
    slackSendAction: action,
    onSlackSendChanged: (fn: typeof listener) => {
      listener = fn;
      return () => {};
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
it('mounts and refreshes from durable reads without dispatching', async () => {
  await act(async () => root.render(React.createElement(Harness, { draftId: attempt.draftId, accountId: 'account' })));
  expect(list).toHaveBeenCalledWith({ accountId: 'account', draftId: attempt.draftId, limit: 50 });
  expect(action).not.toHaveBeenCalled();
  expect(host.textContent).toBe('waiting');
  list.mockResolvedValueOnce({ items: [{ ...attempt, state: 'acknowledged' }], nextCursor: null });
  await act(async () => listener({ accountId: 'account', attemptId: attempt.id, sequence: 2, state: 'acknowledged' }));
  expect(host.textContent).toBe('acknowledged');
  expect(action).not.toHaveBeenCalled();
});
it('deduplicates a concurrent explicit Send using one action UUID', async () => {
  await act(async () => root.render(React.createElement(Harness, { draftId: attempt.draftId, accountId: 'account' })));
  let finish: (value: SlackSendAttempt) => void = () => {};
  action.mockReturnValueOnce(
    new Promise<SlackSendAttempt>((resolve) => {
      finish = resolve;
    }),
  );
  let one: Promise<SlackSendAttempt>, two: Promise<SlackSendAttempt>;
  await act(async () => {
    one = current.send(3);
    two = current.send(3);
  });
  expect(action).toHaveBeenCalledTimes(1);
  expect(action.mock.calls[0]?.[0]).toMatchObject({ action: 'send', draftId: attempt.draftId, revision: 3 });
  expect(action.mock.calls[0]?.[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  await act(async () => finish(attempt));
  await Promise.all([one!, two!]);
});
it('can show account attempt history after the origin draft is discarded', async () => {
  await act(async () => root.render(React.createElement(Harness, { draftId: null, accountId: 'account' })));
  expect(list).toHaveBeenCalledWith({ accountId: 'account', limit: 50 });
  expect(host.textContent).toBe('waiting');
  expect(action).not.toHaveBeenCalled();
});
// Value: protects=a Slack retry that the live test send guard refused names the guard and its reason; fails_when=the
// raw IPC message shows; why_new=add-personal-test-profiles 7.4; seam=useSlackSend perform catch
it('names a live test guard refusal of a delivery action', async () => {
  await act(async () => root.render(React.createElement(Harness, { draftId: attempt.draftId, accountId: 'account' })));
  action.mockRejectedValueOnce(
    new Error("Error invoking remote method 'slackSendAction': Error: live-test-recipient-refused"),
  );
  await act(async () => {
    await current.retry(attempt.id).catch(() => undefined);
  });
  expect(current.error).toBe(
    'The live test guard refused this send: a recipient is not in the allowlist. Your text stays in Brief.',
  );
});
