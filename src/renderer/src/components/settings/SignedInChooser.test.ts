// @vitest-environment jsdom
/**
 * The choice of signed-in sessions (add-browser-session-sources D3): a Connect found several signed-in accounts that
 * are not connected and bound none. Settings lists them by label, and the user connects 1 or all, or closes the list.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BrowserSignedInChoice } from '../../../../shared/web/browserSession';
import { SignedInChooser, type SignedInChooserProps } from './SignedInChooser';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const choice: BrowserSignedInChoice = {
  provider: 'google',
  source: 'gmail',
  accounts: [
    { accountKey: 'ada@example.com', label: 'ada@example.com' },
    { accountKey: 'bo@example.com', label: 'bo@example.com' },
  ],
};
const render = (props: Partial<SignedInChooserProps>) =>
  act(() =>
    root.render(
      React.createElement(SignedInChooser, {
        choice: null,
        onConnect: () => undefined,
        onDismiss: () => undefined,
        ...props,
      }),
    ),
  );
const button = (testId: string) => host.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);

// Value: protects=the user chooses which signed-in sessions Brief connects (1 or all) from their labels, with labelled
// buttons and one line of text; fails_when=the list is missing, a button connects another account, or more text shows;
// why_new=first real app import 2026-12-06 (several-signed-in had no choice in Settings); seam=none
it('lists each signed-in account by its label with Connect, and offers Connect all and Not now', () => {
  const onConnect = vi.fn();
  const onDismiss = vi.fn();
  render({ choice, onConnect, onDismiss });
  expect([...host.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'ada@example.comConnect',
    'bo@example.comConnect',
  ]);
  expect(host.querySelectorAll('p')).toHaveLength(1);
  act(() => button('signed-in-choice-connect-bo@example.com')!.click());
  expect(onConnect).toHaveBeenLastCalledWith('gmail', ['bo@example.com']);
  act(() => button('signed-in-choice-connect-all-google')!.click());
  expect(onConnect).toHaveBeenLastCalledWith('gmail', ['ada@example.com', 'bo@example.com']);
  expect(button('signed-in-choice-connect-all-google')!.textContent).toBe('Connect all');
  act(() => button('signed-in-choice-dismiss-google')!.click());
  expect(onDismiss).toHaveBeenCalledWith('google');
});

it('shows nothing without a choice, and no Connect all for 1 account', () => {
  render({});
  expect(host.textContent).toBe('');
  render({ choice: { ...choice, accounts: [choice.accounts[0]!] } });
  expect(button('signed-in-choice-connect-all-google')).toBeNull();
  render({ choice, busy: true });
  expect(button('signed-in-choice-connect-ada@example.com')!.disabled).toBe(true);
});
