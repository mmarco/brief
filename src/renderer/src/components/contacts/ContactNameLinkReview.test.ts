// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../../lib/brief';
import { ContactNameLinkReview } from './ContactNameLinkReview';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});
test('previews one identity and requires deliberate acceptance of the target policy', async () => {
  const identity = { kind: 'email' as const, value: 'observed@example.test' };
  const preview = {
    fromId: 'unknown',
    targetId: 'known',
    identity,
    expectedRevision: 'r1',
    fromName: 'observed@example.test',
    fromAttention: { level: 'never' as const, explicit: false, source: { kind: 'unknown' as const } },
    targetName: 'Alex Approved',
    targetAttention: { level: 'always' as const, explicit: true, source: { kind: 'contact' as const } },
    identityEvidence: [{ source: 'gmail', accountId: 'gmail-1', account: 'Personal Gmail', records: 2, cards: 0 }],
    identityEvidenceTruncated: false,
    explicitPolicyConflict: true,
  };
  const confirm = vi.fn(async () => ({ contactId: 'known', receiptId: 'receipt' }));
  const changed = vi.fn();
  setBriefForTests({
    listContactsPage: vi.fn(async () => ({
      items: [{ id: 'known', displayName: 'Alex Approved', avatarUri: null, lastInteractionAt: null, contentCount: 2 }],
      nextCursor: null,
    })),
    previewContactNameLink: vi.fn(async () => preview),
    confirmContactNameLink: confirm,
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(ContactNameLinkReview, {
        contactId: 'unknown',
        identity,
        onChanged: changed,
        onCancel: vi.fn(),
      }),
    ),
  );
  const input = host.querySelector('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alex');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const target = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Alex Approved')!;
  await act(async () => target.click());
  expect(host.textContent).toContain('Before: observed@example.test');
  expect(host.textContent).toContain('After: Alex Approved');
  expect(host.textContent).toContain('Personal Gmail');
  expect(host.textContent).toContain('2 records');
  expect(host.textContent).toContain('Never');
  expect(host.textContent).toContain('Always');
  const link = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Confirm link')!;
  expect(link.disabled).toBe(true);
  expect(confirm).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => link.click());
  expect(confirm).toHaveBeenCalledWith(preview, true);
  expect(changed).toHaveBeenCalledWith('known');
});

test('routes a shared identity to its existing holder controls', async () => {
  const identity = { kind: 'email' as const, value: 'shared@example.test' };
  const cancelled = vi.fn();
  setBriefForTests({
    listContactsPage: vi.fn(async () => ({
      items: [{ id: 'known', displayName: 'Alex Approved', avatarUri: null, lastInteractionAt: null, contentCount: 2 }],
      nextCursor: null,
    })),
    previewContactNameLink: vi.fn(async () => {
      throw new Error('shared-identity');
    }),
  });
  host = document.createElement('div');
  const row = document.createElement('div');
  row.dataset.testid = 'identity-email-shared@example.test';
  const control = document.createElement('button');
  control.textContent = 'Corrections';
  row.append(control);
  document.body.append(host);
  document.body.append(row);
  root = createRoot(host);
  await act(async () =>
    root.render(
      React.createElement(ContactNameLinkReview, {
        contactId: 'unknown',
        identity,
        onChanged: vi.fn(),
        onCancel: cancelled,
      }),
    ),
  );
  const input = host.querySelector('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Alex');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === 'Alex Approved')!.click(),
  );
  expect(host.textContent).toContain('shared with more than one contact');
  const manage = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === 'Manage holders in Identities',
  )!;
  expect(manage).toBeTruthy();
  await act(async () => manage.click());
  expect(cancelled).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(control);
  row.remove();
});
