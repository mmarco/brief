// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IdentityPreview } from '../../../../shared/web/contactManagement';
import { setBriefForTests } from '../../lib/brief';
import { AttachIdentityForm } from './AttachIdentityForm';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const preview = (holders: IdentityPreview['holders'] = []): IdentityPreview => ({
  identity: { kind: 'email', value: 'ana@example.test' },
  error: null,
  holders,
  records: 12,
  sources: ['Gmail'],
});
let check: ReturnType<typeof vi.fn>, attach: ReturnType<typeof vi.fn>;
let onDone: ReturnType<typeof vi.fn>, onCancel: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  check = vi.fn(async () => preview());
  attach = vi.fn(async () => ({ contactId: 'ana' }));
  onDone = vi.fn();
  onCancel = vi.fn();
  setBriefForTests({ previewIdentity: check, attachIdentity: attach });
  await act(async () =>
    root.render(
      React.createElement(AttachIdentityForm, { contactId: 'ana', contactName: 'Ana Morgan', onDone, onCancel }),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});
const field = () => host.querySelector<HTMLInputElement>('[data-testid="attach-identity-value"]')!;
const button = (text: string) => [...host.querySelectorAll('button')].find((node) => node.textContent === text)!;
const type = (value: string) =>
  act(async () => {
    const input = field();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
const submit = () =>
  act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

it.each(['invalid-email', 'invalid-phone'] as const)(
  'associates %s feedback and removes its reference only when the controller clears it',
  async (error) => {
    if (error === 'invalid-phone') await act(async () => button('Phone').click());
    check.mockResolvedValueOnce({ ...preview(), identity: null, error });
    await type('invalid');
    const input = field();
    input.focus();
    input.setSelectionRange(1, 3);
    await submit();
    const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toContain(error === 'invalid-phone' ? 'valid phone number' : 'valid email address');
    expect(alert.id).toBeTruthy();
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(host.querySelector(`label[for="${input.id}"]`)?.textContent).toBe('Attach to Ana Morgan');
    expect(field()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3]);
    expect(input.value).toBe('invalid');
    await type('ana@example.test');
    // Editing alone does not clear the existing controller's error.
    expect(input.getAttribute('aria-describedby')).toBe(alert.id);
    await submit();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(field()).toBe(input);
    expect(attach).not.toHaveBeenCalled();
  },
);

it.each(['Move to Ana', 'Share with both'] as const)(
  'waits for %s and submits the exact preview holders once',
  async (choice) => {
    check.mockResolvedValue(preview([{ id: 'bob', name: 'Bob', nameKnown: true }]));
    await type('ana@example.test');
    await submit();
    expect(button('Attach').disabled).toBe(true);
    expect(attach).not.toHaveBeenCalled();
    await act(async () => button(choice).click());
    await submit();
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(
      'ana',
      'email',
      'ana@example.test',
      choice === 'Move to Ana' ? 'move' : 'share',
      ['bob'],
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  },
);

it('does not offer Attach for an identity this Contact already holds', async () => {
  check.mockResolvedValue(preview([{ id: 'ana', name: 'Ana Morgan', nameKnown: true }]));
  await type('ana@example.test');
  await submit();
  expect(host.textContent).toContain('Ana Morgan already holds it.');
  expect(host.querySelector('[data-testid="attach-identity-confirm"]')).toBeNull();
  expect(attach).not.toHaveBeenCalled();
});

it('associates a save refusal without clearing text or treating it as invalid syntax', async () => {
  attach.mockRejectedValueOnce(new Error('contact-held'));
  await type('ana@example.test');
  await submit();
  await submit();
  const alert = host.querySelector<HTMLElement>('[role="alert"]')!;
  expect(alert.textContent).toBe('contact-held');
  expect(alert.id).toBeTruthy();
  expect(field().getAttribute('aria-describedby')).toBe(alert.id);
  expect(field().hasAttribute('aria-invalid')).toBe(false);
  expect(field().value).toBe('ana@example.test');
  expect(attach).toHaveBeenCalledTimes(1);
  expect(onDone).not.toHaveBeenCalled();
  await act(async () => button('Cancel').click());
  expect(onCancel).toHaveBeenCalledTimes(1);
  expect(attach).toHaveBeenCalledTimes(1);
});

it('rechecks changed holders without replaying the refused attach', async () => {
  check.mockResolvedValueOnce(preview()).mockResolvedValueOnce(preview([{ id: 'bob', name: 'Bob', nameKnown: true }]));
  attach.mockRejectedValueOnce(new Error('holders-changed'));
  await type('ana@example.test');
  await submit();
  await submit();
  expect(check).toHaveBeenCalledTimes(2);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(button('Attach').disabled).toBe(true);
  expect(field().value).toBe('ana@example.test');
  expect(field().hasAttribute('aria-invalid')).toBe(false);
  expect(onDone).not.toHaveBeenCalled();
});
