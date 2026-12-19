// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { setBriefForTests } from './brief';
import type { ChatDraft } from '../../../shared/web/chat';
import { useImessageDelivery } from './useImessageDelivery';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const draft: ChatDraft = {
  id: 'draft',
  source: 'imessage',
  accountId: 'account',
  nativeConversationId: null,
  parentId: null,
  recipients: [],
  body: 'Hello',
  revision: 2,
  createdAt: 1,
  updatedAt: 1,
  files: [],
};
const action = vi.fn();
const batches = vi.fn();
let changed: ((change: { accountId: string; batchId: string }) => void) | null;
let state: ReturnType<typeof useImessageDelivery>;
function Test({ value }: { value: ChatDraft | null }) {
  state = useImessageDelivery({ draft: value });
  return React.createElement('p', null, state.batches.length);
}
beforeEach(() => {
  changed = null;
  action.mockReset();
  batches.mockReset().mockResolvedValue({ items: [], nextCursor: null });
  setBriefForTests({
    imessageBatches: batches,
    imessageBatch: async () => null,
    imessageSendAction: action,
    onImessageSendChanged: (fn: typeof changed) => {
      changed = fn;
      return () => {};
    },
    backgroundReads: { imessageBatches: batches },
  });
});
it('loads saved batches on mount and never sends until an explicit action', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  expect(batches).toHaveBeenCalledWith({ accountId: 'account', draftId: 'draft', limit: 50 });
  expect(action).not.toHaveBeenCalled();
  act(() => root.unmount());
});
it('uses the exact saved revision on explicit send', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  action.mockResolvedValue(null);
  await act(async () => {
    await state.send(draft, 'imessage');
  });
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ action: 'accept', draftId: 'draft', revision: 2, expectedService: 'imessage' }),
  );
  act(() => root.unmount());
});
it('releases mutation busy after the action responds even while status refresh is pending', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  let finishRefresh: (value: { items: []; nextCursor: null }) => void = () => {};
  batches.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishRefresh = resolve;
      }),
  );
  action.mockResolvedValue(null);
  let sendResult: Promise<unknown> = Promise.resolve();
  await act(async () => {
    sendResult = state.send(draft, 'imessage');
    await Promise.resolve();
    await Promise.resolve();
  });
  const busyBeforeRefresh = state.busy;
  await act(async () => finishRefresh({ items: [], nextCursor: null }));
  await sendResult;
  expect(action).toHaveBeenCalledTimes(1);
  expect(busyBeforeRefresh).toBe(false);
  act(() => root.unmount());
});
it('does not carry a pending send lock into a replacement draft scope', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  let finishAction: (value: null) => void = () => {};
  action.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishAction = resolve;
      }),
  );
  let priorSend: Promise<unknown> = Promise.resolve();
  await act(async () => {
    priorSend = state.send(draft, 'imessage');
    await Promise.resolve();
  });
  expect(state.busy).toBe(true);
  const nextDraft = { ...draft, id: 'next-draft' };
  await act(async () => root.render(React.createElement(Test, { value: nextDraft })));
  const busyAfterReplacement = state.busy;
  await act(async () => finishAction(null));
  await priorSend;
  expect(busyAfterReplacement).toBe(false);
  expect(state.busy).toBe(false);
  act(() => root.unmount());
});
it('does not show raw IPC or helper errors in the saved delivery UI', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  action.mockRejectedValue(
    new Error("Error invoking remote method 'brief:imessageSendAction': Error: private-helper-detail"),
  );
  await act(async () => {
    await state.send(draft, 'imessage').catch(() => {});
  });
  expect(state.error).toContain('Check Messages');
  expect(state.error).not.toContain('brief:');
  expect(state.error).not.toContain('private-helper-detail');
  act(() => root.unmount());
});
it('only the confirmed repeat of uncertain work carries the duplicate-risk acknowledgement', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  action.mockResolvedValue(null);
  await act(async () => {
    await state.repeatUncertain('batch', 'part', 3);
    await state.retry('batch', 'part', 3);
  });
  expect(action).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ action: 'repeat-uncertain', partId: 'part', revision: 3, duplicateRiskApproved: true }),
  );
  expect(action.mock.calls[1]?.[0]).toMatchObject({ action: 'retry', partId: 'part' });
  expect(action.mock.calls[1]?.[0]).not.toHaveProperty('duplicateRiskApproved');
  act(() => root.unmount());
});
// Value: protects=a Messages action that the live test send guard refused names the guard and its reason, not an
// unconfirmed Messages action; why_new=add-personal-test-profiles 7.4; seam=useImessageDelivery perform catch
it('names a live test guard refusal of a delivery action', async () => {
  const host = document.createElement('div'),
    root = createRoot(host);
  await act(async () => root.render(React.createElement(Test, { value: draft })));
  action.mockRejectedValue(
    new Error("Error invoking remote method 'imessageSendAction': Error: live-test-recipient-refused"),
  );
  await act(async () => {
    await state.send(draft, 'imessage').catch(() => undefined);
  });
  expect(state.error).toBe(
    'The live test guard refused this send: a recipient is not in the allowlist. Your text stays in Brief.',
  );
  act(() => root.unmount());
});
