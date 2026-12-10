// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { act, createElement } from 'react';
import type { WhatsappBatch } from '../../../../shared/web/whatsappSend';
import { WhatsappSendControls } from './WhatsappSendControls';
import { setBriefForTests } from '../../lib/brief.js';

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  root?.unmount();
  host?.remove();
  root = null;
  host = null;
});

it('shows immutable part order and only explicit remaining/check/retry controls', async () => {
  const actions = {
    check: vi.fn(),
    retry: vi.fn(),
    sendRemaining: vi.fn(),
    cancel: vi.fn(),
    repeatUncertain: vi.fn(),
    resolveGroup: vi.fn(),
  };
  const batch: WhatsappBatch = {
    id: 'batch',
    draftId: 'draft',
    revision: 3,
    accountId: 'account',
    targetJid: '123@s.whatsapp.net',
    operations: [
      {
        id: 'text',
        batchId: 'batch',
        partIndex: 0,
        kind: 'text',
        requestDigest: 'a'.repeat(64),
        state: 'sent',
        nativeMessageId: 'native',
        errorCode: null,
        synchronizationPending: false,
      },
      {
        id: 'file',
        batchId: 'batch',
        partIndex: 1,
        kind: 'file',
        requestDigest: 'b'.repeat(64),
        state: 'uncertain',
        nativeMessageId: null,
        errorCode: 'offline',
        synchronizationPending: false,
      },
      {
        id: 'later',
        batchId: 'batch',
        partIndex: 2,
        kind: 'file',
        requestDigest: 'c'.repeat(64),
        state: 'prepared',
        nativeMessageId: null,
        errorCode: null,
        synchronizationPending: false,
      },
    ],
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(WhatsappSendControls, { batches: [batch], busy: false, ...actions })),
  );
  expect(host.textContent).toContain('1. Text · Sent');
  expect(host.textContent).toContain('2. File · Delivery uncertain · Something went wrong');
  // Review S12: the part's error code never reaches the page.
  expect(host.textContent).not.toContain('offline');
  expect(host.querySelector('button[aria-label="Check file delivery"]')).not.toBeNull();
  expect(host.querySelector('button[aria-label="Send remaining parts"]')).not.toBeNull();
  expect((host.querySelector('button[aria-label="Send remaining parts"]') as HTMLButtonElement).disabled).toBe(true);
  expect(actions.check).not.toHaveBeenCalled();
  await act(async () => (host!.querySelector('button[aria-label="Check file delivery"]') as HTMLButtonElement).click());
  expect(actions.check).toHaveBeenCalledWith('file');
});

it('shows partial native group membership and keeps a user-selected group separate from Sent proof', async () => {
  const actions = {
    check: vi.fn(),
    retry: vi.fn(),
    sendRemaining: vi.fn(),
    cancel: vi.fn(),
    repeatUncertain: vi.fn(),
    resolveGroup: vi.fn(),
  };
  const batch: WhatsappBatch = {
    id: 'group-batch',
    draftId: 'draft',
    revision: 4,
    accountId: 'account',
    targetJid: null,
    operations: [
      {
        id: 'create',
        batchId: 'group-batch',
        partIndex: 0,
        kind: 'create-group',
        requestDigest: 'a'.repeat(64),
        state: 'sent',
        nativeMessageId: '456@g.us',
        errorCode: null,
        synchronizationPending: false,
        groupResult: {
          groupJid: '456@g.us',
          members: [
            { jid: '1@s.whatsapp.net', state: 'added', code: null },
            { jid: '2@s.whatsapp.net', state: 'failed', code: 'not-added' },
          ],
        },
      },
    ],
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(WhatsappSendControls, { batches: [batch], busy: false, ...actions })),
  );
  expect(host.textContent).toContain('1@s.whatsapp.net · Added');
  // Review S12: a code that is not in the table reads as the general text, never as the code.
  expect(host.textContent).toContain('2@s.whatsapp.net · Not added: something went wrong');
  expect(host.textContent).not.toContain('not-added');
  expect(actions.sendRemaining).not.toHaveBeenCalled();
  const chosen: WhatsappBatch = {
    ...batch,
    operations: [
      {
        ...batch.operations[0]!,
        state: 'uncertain',
        groupResult: null,
        userSelectedGroupJid: '789@g.us',
        nativeMessageId: null,
      },
    ],
  };
  await act(async () =>
    root!.render(createElement(WhatsappSendControls, { batches: [chosen], busy: false, ...actions })),
  );
  expect(host.textContent).toContain('User-selected group: 789@g.us. Creation delivery remains uncertain.');
  expect(host.textContent).not.toContain('1. Create group · Sent');
});

it('resolves uncertain group only from a selected held account group, without creating or sending', async () => {
  const catalog = vi.fn(async () => ({
    items: [
      {
        source: 'whatsapp',
        accountId: 'account',
        nativeConversationId: '789@g.us',
        kind: 'group',
        label: 'Family',
        unavailable: false,
        enabled: true,
      },
    ],
    nextCursor: null,
  }));
  setBriefForTests({ chatConversations: catalog });
  const actions = {
    check: vi.fn(),
    retry: vi.fn(),
    sendRemaining: vi.fn(),
    cancel: vi.fn(),
    repeatUncertain: vi.fn(),
    resolveGroup: vi.fn(),
  };
  const batch: WhatsappBatch = {
    id: 'group-batch',
    draftId: 'draft',
    revision: 4,
    accountId: 'account',
    targetJid: null,
    operations: [
      {
        id: 'create',
        batchId: 'group-batch',
        partIndex: 0,
        kind: 'create-group',
        requestDigest: 'a'.repeat(64),
        state: 'uncertain',
        nativeMessageId: null,
        errorCode: 'unknown',
        synchronizationPending: false,
      },
    ],
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(createElement(WhatsappSendControls, { batches: [batch], busy: false, ...actions })),
  );
  expect(host.querySelector('input[placeholder="123456@g.us"]')).toBeNull();
  expect(catalog).toHaveBeenCalledWith(
    expect.objectContaining({ scope: { sources: ['whatsapp'], accountIds: ['account'] }, kinds: ['group'], limit: 50 }),
  );
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Existing WhatsApp group"]')!;
  await act(async () => {
    select.value = '789@g.us';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () =>
    [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Use selected group')!.click(),
  );
  expect(actions.resolveGroup).toHaveBeenCalledTimes(1);
  expect(actions.resolveGroup).toHaveBeenCalledWith('create', '789@g.us', 4);
  expect(actions.sendRemaining).not.toHaveBeenCalled();
  expect(actions.repeatUncertain).not.toHaveBeenCalled();
});
