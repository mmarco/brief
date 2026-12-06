// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { ImessageBatch } from '../../../../shared/web/imessageSend';
import { ImessageSendControls } from './ImessageSendControls';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const batch: ImessageBatch = {
  id: 'batch',
  accountId: 'account',
  draftId: 'draft',
  revision: 2,
  service: 'sms',
  target: { kind: 'direct', address: '+14155550100' },
  body: 'Hello',
  files: [],
  createdAt: 1,
  parts: [
    {
      id: 'part',
      batchId: 'batch',
      index: 0,
      kind: 'text',
      state: 'accepted',
      predecessorId: null,
      nativeGuid: null,
      nativeRowId: null,
      errorCode: null,
      file: null,
      createdAt: 1,
      updatedAt: 1,
    },
  ],
};

it('names Messages acceptance without claiming delivery', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: '+14155550100',
        batches: [batch],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  expect(host.textContent).toContain('Accepted by Messages');
  expect(host.textContent).not.toContain('Delivered');
  expect(host.textContent).toContain('SMS/MMS');
  act(() => root.unmount());
});

it('requires an explicit duplicate-risk confirmation before repeating an uncertain part', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const repeatUncertain = vi.fn();
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: '+14155550100',
        batches: [{ ...batch, parts: [{ ...batch.parts[0]!, state: 'uncertain' }] }],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain,
      }),
    ),
  );
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send again…')!.click());
  expect(repeatUncertain).not.toHaveBeenCalled();
  expect(host.textContent).toContain('duplicate');
  act(() =>
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send again despite duplicate risk')!.click(),
  );
  expect(repeatUncertain).toHaveBeenCalledWith('batch', 'part', 2);
  act(() => root.unmount());
});

it('opens Messages only for a held batch on explicit action and shows the handoff instruction', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const openMessages = vi.fn().mockResolvedValue('Check this conversation in Messages.');
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: '+14155550100',
        batches: [batch],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
        openMessages,
      }),
    ),
  );
  expect(openMessages).not.toHaveBeenCalled();
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Open Messages')!.click();
  });
  expect(openMessages).toHaveBeenCalledWith('account', 'batch');
  expect(host.textContent).toContain('Check this conversation in Messages.');
  act(() => root.unmount());
});

it('keeps historical uncertainty visible but offers actions only for its latest successor', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: '+14155550100',
        batches: [
          {
            ...batch,
            parts: [
              { ...batch.parts[0]!, state: 'uncertain', errorCode: 'private-helper-detail' },
              { ...batch.parts[0]!, id: 'successor', predecessorId: 'part', state: 'accepted', nativeGuid: null },
            ],
          },
        ],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  expect(host.textContent).toContain('Delivery uncertain');
  expect(host.textContent).not.toContain('private-helper-detail');
  expect(host.textContent).toContain('Check Messages before trying again');
  expect(host.textContent).toContain('No matching history message yet');
  expect([...host.querySelectorAll('button')].filter((button) => button.textContent === 'Check')).toHaveLength(1);
  expect([...host.querySelectorAll('button')].filter((button) => button.textContent === 'Send again…')).toHaveLength(0);
  act(() => root.unmount());
});

it('focuses the duplicate warning and Escape returns focus to the trigger', () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: '+14155550100',
        batches: [{ ...batch, parts: [{ ...batch.parts[0]!, state: 'uncertain' }] }],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  const trigger = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Send again…')!;
  act(() => trigger.click());
  const dialog = host.querySelector('[role="alertdialog"]')!;
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(document.activeElement?.textContent).toBe('Send again despite duplicate risk');
  act(() => {
    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  act(() => root.unmount());
  host.remove();
});

const denialCopy = (app: string): string =>
  `Messages didn't allow Brief to send. Allow ${app} under System Settings › Privacy & Security › Automation › Messages, then choose Send remaining.`;
const AUTOMATION_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation';
const group: ImessageBatch = {
  ...batch,
  service: 'imessage',
  target: { kind: 'conversation', guid: 'iMessage;+;chat-family', rowId: 7, isGroup: true },
};

it('automation denial shows the recovery and no duplicate-risk action', () => {
  const openExternal = vi.fn().mockResolvedValue(undefined);
  // No getAppBundlePath in this fake: the copy falls back to "Brief".
  setBriefForTests({ openExternal });
  const host = document.createElement('div');
  const root = createRoot(host);
  const sendRemaining = vi.fn();
  const retry = vi.fn();
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: 'Family',
        batches: [
          {
            ...group,
            parts: [
              { ...batch.parts[0]!, state: 'failed-before-dispatch', errorCode: 'imessage-automation-denied' },
              {
                ...batch.parts[0]!,
                id: 'photo',
                index: 1,
                kind: 'file',
                state: 'prepared',
                file: { id: 'f', filename: 'photo.jpg', bytes: 1, sha256: 'a'.repeat(64) },
              },
            ],
          },
        ],
        busy: false,
        check: vi.fn(),
        retry,
        sendRemaining,
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  const buttons = (): string[] => [...host.querySelectorAll('button')].map((button) => button.textContent ?? '');
  expect(host.textContent).toContain('1. Text · Not sent');
  expect(host.textContent).toContain('2. photo.jpg · Waiting');
  expect(host.textContent).toContain(denialCopy('Brief'));
  expect(host.textContent).not.toContain('Review this part before trying again');
  expect(host.textContent).not.toContain('Check Messages before trying again');
  expect(buttons()).not.toContain('Send again…');
  expect(buttons()).not.toContain('Retry');
  expect(buttons()).not.toContain('Check');
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Open System Settings')!.click());
  expect(openExternal).toHaveBeenCalledWith(AUTOMATION_SETTINGS);
  expect(sendRemaining).not.toHaveBeenCalled();
  act(() => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Send remaining')!.click());
  expect(sendRemaining).toHaveBeenCalledWith('batch', 2);
  expect(retry).not.toHaveBeenCalled();
  act(() => root.unmount());
});

it('status names the conversation, not its GUID', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: 'Family',
        batches: [group],
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('.chat-send-status__batch p')?.textContent).toBe('To Family');
  expect(host.textContent).not.toContain('iMessage;+;chat-family');
  expect(host.textContent).toContain('iMessage · saved send');
  act(() => root.unmount());
});

const denied: ImessageBatch = {
  ...group,
  parts: [{ ...batch.parts[0]!, state: 'failed-before-dispatch', errorCode: 'imessage-automation-denied' }],
};
async function renderDenied(
  batches: ImessageBatch[] = [denied],
): Promise<{ host: HTMLDivElement; unmount: () => void }> {
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(ImessageSendControls, {
        destinationLabel: 'Family',
        batches,
        busy: false,
        check: vi.fn(),
        retry: vi.fn(),
        sendRemaining: vi.fn(),
        cancel: vi.fn(),
        repeatUncertain: vi.fn(),
      }),
    ),
  );
  return { host, unmount: () => act(() => root.unmount()) };
}

it('denial copy names the running app from its bundle path', async () => {
  const getAppBundlePath = vi.fn().mockResolvedValue('/Users/me/Library/Application Support/Brief-Dev/Brief-Dev.app');
  setBriefForTests({ openExternal: vi.fn(), getAppBundlePath });
  const { host, unmount } = await renderDenied();
  expect(getAppBundlePath).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain(denialCopy('Brief-Dev'));
  unmount();
});

it('denial copy falls back to Brief when the bundle path is unavailable', async () => {
  setBriefForTests({ openExternal: vi.fn(), getAppBundlePath: vi.fn().mockRejectedValue(new Error('unsupported')) });
  const { host, unmount } = await renderDenied();
  expect(host.textContent).toContain(denialCopy('Brief'));
  unmount();
});

it('a failed System Settings open is reported', async () => {
  const openExternal = vi.fn().mockRejectedValue(new Error('open failed'));
  setBriefForTests({ openExternal, getAppBundlePath: vi.fn().mockResolvedValue('/Applications/Brief.app') });
  const { host, unmount } = await renderDenied();
  expect(host.querySelector('[role="status"]')).toBeNull();
  await act(async () => {
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Open System Settings')!.click();
  });
  expect(openExternal).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="status"]')?.textContent).toBe(
    'Could not open System Settings. Open it from the Apple menu.',
  );
  unmount();
});

it('a superseded denial keeps its reason without a second recovery', async () => {
  setBriefForTests({ openExternal: vi.fn(), getAppBundlePath: vi.fn().mockResolvedValue('/Applications/Brief.app') });
  const { host, unmount } = await renderDenied([
    {
      ...denied,
      parts: [
        denied.parts[0]!,
        { ...denied.parts[0]!, id: 'successor', predecessorId: 'part', state: 'accepted', errorCode: null },
      ],
    },
  ]);
  expect(host.textContent).toContain("1. Text · Not sent · Messages didn't allow Brief to send.");
  expect([...host.querySelectorAll('button')].filter((b) => b.textContent === 'Open System Settings')).toHaveLength(0);
  unmount();
});
