// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief.js';
import { StarSyncGrantDialog } from './StarSyncGrantDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
const allowStarSync = vi.fn();
const enableMailSending = vi.fn();
const onGranted = vi.fn();
const onClose = vi.fn();

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  for (const fn of [allowStarSync, enableMailSending, onGranted, onClose]) fn.mockReset();
  setBriefForTests({ allowStarSync, enableMailSending });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
  setBriefForTests(null);
});

async function mount() {
  await act(async () =>
    root.render(React.createElement(StarSyncGrantDialog, { recordId: 'rec-1', provider: 'Gmail', onGranted, onClose })),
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

// Value: protects=Allow asks only for star sync on the message's own account; fails_when=it runs the compose consent,
// another account's, or claims a grant Google withheld; why_new=complete-uat-ws03 4.4; seam=allowStarSync
it("Allow runs the account's incremental Google consent and leaves read/compose grants", async () => {
  allowStarSync.mockResolvedValue({ allowed: true });
  await mount();
  expect(dialog()?.textContent).toContain('Allow star sync');
  expect(dialog()?.textContent).toContain('Brief changes only the star of messages you star');
  expect(document.activeElement).toBe(button('Allow star sync'));
  await click('Allow star sync');
  // The star-sync consent for the message's account, never the compose one (read and compose are untouched).
  expect(allowStarSync).toHaveBeenCalledWith({ recordId: 'rec-1' });
  expect(enableMailSending).not.toHaveBeenCalled();
  expect(onGranted).toHaveBeenCalledTimes(1);
});

// Value: protects=a withheld, cancelled or busy consent is said and nothing is sent; fails_when=the star is retried
// without the grant or the dialog stays silent; why_new=complete-uat-ws03 4.4 (spec "Consent refused")
it('a withheld or busy consent says so and grants nothing; Cancel asks Google nothing', async () => {
  allowStarSync.mockResolvedValueOnce({ allowed: false });
  await mount();
  await click('Allow star sync');
  expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Star sync is not allowed for this account.');
  allowStarSync.mockResolvedValueOnce({ allowed: false, busy: true });
  await click('Allow star sync');
  expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe(
    'Another sign-in is in progress. Try again when it finishes.',
  );
  allowStarSync.mockRejectedValueOnce(new Error('inbox-unavailable'));
  await click('Allow star sync');
  expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe('Star sync is not allowed for this account.');
  expect(onGranted).not.toHaveBeenCalled();
  allowStarSync.mockClear();
  await click('Cancel');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(allowStarSync).not.toHaveBeenCalled();
});
