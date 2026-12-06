// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';
import { SlackSendStatus } from './SlackSendStatus';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const uncertain: SlackSendAttempt = {
  id: 'attempt',
  accountId: 'account',
  generation: 1,
  teamId: 'T1',
  selfId: 'U1',
  draftId: 'draft',
  draftRevision: 2,
  predecessorId: null,
  nativeConversationId: 'C1',
  parentId: null,
  body: 'Exact saved text',
  composition: null,
  payload: 'Exact saved text',
  payloadDigest: 'a'.repeat(64),
  clientMessageId: 'client',
  state: 'uncertain',
  error: 'transport-unknown',
  retryAfter: null,
  receipt: null,
  published: false,
  createdAt: 1,
  updatedAt: 1,
};
let root: Root, host: HTMLElement;
afterEach(() => {
  if (root) act(() => root.unmount());
  host.remove();
});
it('requires an explicit duplicate-risk acknowledgement against the held snapshot', async () => {
  const resend = vi.fn(),
    check = vi.fn(),
    prepare = vi.fn(async () => ({
      body: 'Edited current text',
      revision: 3,
      nativeConversationId: 'C1',
      parentId: null,
      teamId: 'T1',
      editVersion: 2,
    }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(SlackSendStatus, {
        attempts: [uncertain],
        draftId: 'draft',
        draftRevision: 3,
        draftVersion: 2,
        busy: false,
        onRetry: vi.fn(),
        onCheck: check,
        onCancel: vi.fn(),
        onPrepareResend: prepare,
        onResend: resend,
      }),
    ),
  );
  expect(host.textContent).toContain('Delivery uncertain');
  expect(host.textContent).not.toContain('Exact saved text');
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send again')!.click());
  expect(host.textContent).toContain('Edited current text');
  expect(host.textContent).not.toContain('Exact saved text');
  expect(host.textContent).toContain('duplicate');
  expect(resend).not.toHaveBeenCalled();
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  await act(async () => {
    checkbox.click();
  });
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Confirm send again')!.click(),
  );
  expect(prepare).toHaveBeenCalledWith('attempt');
  expect(resend).toHaveBeenCalledWith('attempt', expect.objectContaining({ body: 'Edited current text', revision: 3 }));
});
it('lets an acknowledged but unpublished send sync its held message without resending', async () => {
  const check = vi.fn(),
    resend = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(SlackSendStatus, {
        attempts: [{ ...uncertain, state: 'acknowledged', error: null, published: false }],
        draftId: 'draft',
        draftRevision: 2,
        draftVersion: 0,
        busy: false,
        onRetry: vi.fn(),
        onCheck: check,
        onCancel: vi.fn(),
        onPrepareResend: async () => null,
        onResend: resend,
      }),
    ),
  );
  expect(host.textContent).toContain('Sent · Synchronizing history');
  const sync = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Sync sent message');
  expect(sync).toBeDefined();
  await act(async () => sync!.click());
  expect(check).toHaveBeenCalledWith('attempt');
  expect(resend).not.toHaveBeenCalled();
});

it('labels a published Slack acknowledgement Sent without claiming recipient delivery or a read', async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(SlackSendStatus, {
        attempts: [{ ...uncertain, state: 'acknowledged', error: null, published: true }],
        draftId: 'draft',
        draftRevision: 2,
        draftVersion: 0,
        busy: false,
        onRetry: vi.fn(),
        onCheck: vi.fn(),
        onCancel: vi.fn(),
        onPrepareResend: async () => null,
        onResend: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('[role="status"]')?.textContent).toBe('Sent');
  expect(host.textContent).not.toMatch(/deliver|receiv|\bread\b|\bseen\b|opened/i);
});
