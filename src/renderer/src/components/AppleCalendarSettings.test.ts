// @vitest-environment jsdom
/**
 * What Settings says about Apple Calendar's accounts, and what its Disconnect
 * dialog promises. Each calendar account is its own connection, so the copy
 * must never imply that disconnecting one stops the others or touches Calendar.
 */
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DisconnectDialog, SAVED_CHAT_NOTICE, disconnectDialogCopy } from './DisconnectDialog';
import { CALENDAR_ACCOUNT_STATE } from '../pages/SettingsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

it('names every account state a calendar account can be in', () => {
  const states: Array<keyof typeof CALENDAR_ACCOUNT_STATE> = [
    'connected',
    'importing',
    'interrupted',
    'available',
    'disconnected-retained',
    'cleanup-pending',
    'permission-denied',
  ];
  for (const state of states) {
    const text = CALENDAR_ACCOUNT_STATE[state];
    expect(text, state).toBeTruthy();
    // No state may read as an empty calendar: that is the failure mode this
    // source is built to avoid (calendar-data.md, Findings).
    expect(text, state).not.toMatch(/0 events|no events/i);
  }
  expect(CALENDAR_ACCOUNT_STATE['disconnected-retained']).toMatch(/kept/i);
  expect(CALENDAR_ACCOUNT_STATE['permission-denied']).toMatch(/access/i);
});

it('says the other accounts keep importing and Brief does not sign out of iCloud (browser-session-sources D11)', () => {
  const copy = disconnectDialogCopy('apple-calendar', 'Apple Calendar', 'disconnect', 'Work');
  expect(copy.title).toContain('Work');
  expect(copy.stop).toMatch(/other accounts keep importing/i);
  expect(copy.stop).toMatch(/Brief does not sign you out of iCloud/);
  expect(copy.stop).not.toMatch(/access stays granted/i);
  expect(copy.removes).toMatch(/this account's imported events/i);
  // Deleting one account never claims to remove everything.
  expect(copy.removes).not.toMatch(/all events|every event/i);
});

it('opens with deletion off and shows the saved-chat notice before any deletion', () => {
  const onConfirm = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(DisconnectDialog, {
        source: 'apple-calendar',
        label: 'Apple Calendar',
        account: 'iCloud',
        mode: 'disconnect',
        pending: false,
        onConfirm,
        onCancel: () => {},
      }),
    ),
  );
  const toggle = container.querySelector<HTMLInputElement>('[data-testid="delete-imported-data"]')!;
  expect(toggle.checked).toBe(false);
  expect(container.textContent).not.toContain(SAVED_CHAT_NOTICE);
  act(() => toggle.click());
  expect(container.textContent).toContain(SAVED_CHAT_NOTICE);
  const confirm = Array.from(container.querySelectorAll('button')).find((b) => /delete/i.test(b.textContent ?? ''))!;
  act(() => confirm.click());
  expect(onConfirm).toHaveBeenLastCalledWith('delete');
});
