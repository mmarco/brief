// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief.js';
import { ComposeGrantDialog } from './ComposeGrantDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
const enableMailSending = vi.fn();
const onGranted = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  enableMailSending.mockReset();
  onGranted.mockReset();
  onClose.mockReset();
  setBriefForTests({ enableMailSending });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  setBriefForTests(null);
});

async function mount(over: { byUser?: boolean; onReturnFocus?: () => void } = {}) {
  await act(async () =>
    root.render(
      React.createElement(ComposeGrantDialog, {
        accountId: 'acc-a',
        address: 'me@gmail.com',
        onGranted,
        onClose,
        byUser: true,
        ...over,
      }),
    ),
  );
}
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === label);
async function click(label: string) {
  const target = button(label);
  if (!target) throw new Error(`No button ${label}`);
  await act(async () => target.click());
}

// Value: protects=the user knows which account needs Google's permission; fails_when=the dialog names no account or
// offers more than one primary action; why_new=add-gmail-compose 6.3; seam=ComposeGrantDialog
it('names the account and offers one primary Enable sending', async () => {
  await mount();
  expect(dialog()?.textContent).toContain('Sending from Brief needs permission for me@gmail.com.');
  expect(button('Enable sending')).toBeDefined();
  // One Primary button in the region: Enable sending; Cancel is secondary.
  const primaries = [...dialog()!.querySelectorAll('button.brief-ui-button')].filter(
    (b) => !b.classList.contains('brief-ui-button--secondary') && !b.classList.contains('brief-ui-button--ghost'),
  );
  expect(primaries.map((b) => b.textContent)).toEqual(['Enable sending']);
  expect(document.activeElement).toBe(button('Enable sending'));
});

// Value: protects=a grant continues to the composer; fails_when=Enable sending asks for another account or the
// composer never learns of the grant; why_new=add-gmail-compose 6.3; seam=enableGmailSending
it('Enable sending runs the consent for that account; a grant calls onGranted', async () => {
  enableMailSending.mockResolvedValue({ allowed: true });
  await mount();
  await click('Enable sending');
  expect(enableMailSending).toHaveBeenCalledWith('acc-a');
  expect(onGranted).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});

// Value: protects=a withheld or cancelled consent is said, and nothing continues; fails_when=the composer opens
// without the grant or the dialog stays silent; why_new=add-gmail-compose 6.3 (spec "Compose unticked")
it('a consent that withholds sending says so and grants nothing', async () => {
  enableMailSending.mockResolvedValue({ allowed: false });
  await mount();
  await click('Enable sending');
  expect(dialog()?.textContent).toContain('Sending is not allowed for me@gmail.com.');
  expect(onGranted).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  // The user may ask again.
  expect(button('Enable sending')?.disabled).toBe(false);
});

// Value: protects=R35 a busy Google sign-in is reported and can be retried; fails_when=the dialog says sending is
// refused when nothing was asked; why_new=add-gmail-compose 6.3 R35; seam=enableGmailSending busy
it('R35: another sign-in in progress is said, and Enable sending stays available', async () => {
  enableMailSending.mockResolvedValueOnce({ allowed: false, busy: true }).mockResolvedValueOnce({ allowed: true });
  await mount();
  await click('Enable sending');
  expect(dialog()?.textContent).toContain('Another sign-in is in progress. Try again when it finishes.');
  expect(dialog()?.textContent).not.toContain('Sending is not allowed');
  expect(button('Enable sending')?.disabled).toBe(false);
  await click('Enable sending');
  expect(enableMailSending).toHaveBeenCalledTimes(2);
  expect(onGranted).toHaveBeenCalledTimes(1);
});

// Value: protects=one consent at a time; fails_when=a second click starts a second consent; why_new=add-gmail-compose
// 6.3; seam=enableGmailSending in flight
it('holds Enable sending while the consent is open', async () => {
  let answer: (value: { allowed: boolean }) => void = () => {};
  enableMailSending.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  await mount();
  await click('Enable sending');
  expect(button('Enable sending')?.disabled).toBe(true);
  await act(async () => answer({ allowed: true }));
  expect(onGranted).toHaveBeenCalledTimes(1);
});

// Value: protects=Cancel asks Google nothing; fails_when=closing the dialog starts a consent or grants; why_new=
// add-gmail-compose 6.3; seam=onClose
it('Cancel and Escape close without any other call', async () => {
  await mount();
  await click('Cancel');
  expect(onClose).toHaveBeenCalledTimes(1);
  await act(async () =>
    dialog()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
  );
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(enableMailSending).not.toHaveBeenCalled();
  expect(onGranted).not.toHaveBeenCalled();
});

// Value: protects=a failed request is not mistaken for a grant; fails_when=an IPC failure opens the composer;
// why_new=add-gmail-compose 6.3; seam=enableGmailSending rejection
it('a failed request says sending is not allowed', async () => {
  enableMailSending.mockRejectedValue(new Error('helper-unavailable'));
  await mount();
  await click('Enable sending');
  expect(dialog()?.textContent).toContain('Sending is not allowed for me@gmail.com.');
  expect(onGranted).not.toHaveBeenCalled();
});

// Value: protects=R57a, a dialog that opened by itself (an autosave refused, a reopened composer) never puts focus on
// the button that starts Google's consent, so a keystroke meant for the message cannot start it; fails_when=Enable
// sending is focused without the user asking; why_new=final fix wave D3; seam=onOpenAutoFocus
it('D3: a dialog that opened by itself focuses Cancel, never Enable sending', async () => {
  await mount({ byUser: false });
  expect(document.activeElement).toBe(button('Cancel'));
});

// Value: protects=R57b, closing the dialog hands focus back to the composer; fails_when=focus is lost to the page
// after Cancel or a grant; why_new=final fix wave D3; seam=onCloseAutoFocus
it('D3: closing the dialog returns focus through onReturnFocus', async () => {
  const onReturnFocus = vi.fn();
  await mount({ onReturnFocus });
  await act(async () => root.render(React.createElement('p')));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(onReturnFocus).toHaveBeenCalledTimes(1);
});
