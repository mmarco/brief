// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { RecipientInput } from './RecipientInput';
import type { ChatRecipient, ChatSource } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root, host: HTMLDivElement;
const recipients = vi.fn(),
  contentSearch = vi.fn(),
  changes = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  recipients.mockReset();
  changes.mockReset();
  contentSearch.mockReset();
  setBriefForTests({ chatRecipients: recipients, search: contentSearch });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const row = (source: ChatSource, id = 'person'): ChatRecipient => ({
  source,
  accountId: source,
  nativeId: id,
  kind: source === 'slack' ? 'slack-user' : source === 'imessage' ? 'email' : 'phone',
  label: 'Anna',
  contactId: null,
});
async function mount(source: ChatSource, initial: ChatRecipient[] = [], disabled = false) {
  function Probe() {
    const [selected, setSelected] = useState<ChatRecipient[]>(initial);
    return React.createElement(RecipientInput, {
      source,
      accountId: source,
      recipients: selected,
      disabled,
      onChange: (next: ChatRecipient[]) => {
        changes(next);
        setSelected(next);
      },
    });
  }
  await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(Probe))));
}

it('removes one native identity, retains pending text and returns focus to the input', async () => {
  recipients.mockResolvedValue([]);
  const anna = row('slack');
  const ben = { ...row('slack', 'ben'), label: 'Ben' };
  await mount('slack', [anna, ben]);
  await type('pending handle');
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove Anna"]')!;
  await act(async () => {
    remove.focus();
    remove.click();
  });
  expect(changes.mock.calls).toEqual([[[ben]]]);
  expect(host.querySelector('input')!.value).toBe('pending handle');
  expect(document.activeElement).toBe(host.querySelector('input'));
  expect(host.querySelectorAll('.chat-recipient-chip')).toHaveLength(1);
});

it('natively disables recipient Remove and the chat input when disabled', async () => {
  await mount('slack', [row('slack')], true);
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove Anna"]')!;
  expect(remove.disabled).toBe(true);
  expect(host.querySelector('input')!.disabled).toBe(true);
  await act(async () => remove.click());
  expect(changes).not.toHaveBeenCalled();
  expect(host.querySelectorAll('.chat-recipient-chip')).toHaveLength(1);
});
it('offers the selected Contact profile on a recipient chip without wrapping its Remove button', async () => {
  await mount('slack', [{ ...row('slack'), contactId: 'ana' }]);
  const chip = host.querySelector('.chat-recipient-chip')!;
  expect(chip.querySelector('[data-contact-profile-trigger="ana"]')).not.toBeNull();
  expect(chip.querySelector('[data-contact-profile-trigger="ana"] button')).toBeNull();
  expect(chip.querySelector('button[aria-label="Remove Anna"]')).not.toBeNull();
});
async function type(value: string) {
  const input = host.querySelector('input')!;
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function key(value: string) {
  await act(async () =>
    host.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true })),
  );
}
for (const source of ['slack', 'whatsapp', 'imessage'] as const)
  it(`suggests only ${source} identities after 150 ms and selects/removes with click and keys without Content Search`, async () => {
    recipients.mockResolvedValue([row(source)]);
    await mount(source);
    await type('an');
    await act(async () => vi.advanceTimersByTimeAsync(149));
    expect(recipients).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(recipients).toHaveBeenLastCalledWith(source, source, 'an', []);
    expect(host.querySelector('[role="combobox"]')?.getAttribute('aria-expanded')).toBe('true');
    await key('ArrowDown');
    expect(host.querySelector('[role="option"]')?.getAttribute('aria-selected')).toBe('true');
    await key('Enter');
    expect(changes).toHaveBeenLastCalledWith([row(source)]);
    expect(host.querySelector('input')?.value).toBe('');
    await key('Backspace');
    expect(changes).toHaveBeenLastCalledWith([]);
    await type('ann');
    await act(async () => vi.advanceTimersByTimeAsync(150));
    await act(async () =>
      host.querySelector('[role="option"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true })),
    );
    expect(changes).toHaveBeenLastCalledWith([row(source)]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove Anna"]')!.click());
    expect(changes).toHaveBeenLastCalledWith([]);
    expect(contentSearch).not.toHaveBeenCalled();
  });
it('drops a stale flight, cancels IME lookups, excludes selected IDs, shows no results and closes on Escape', async () => {
  let resolve: (rows: ChatRecipient[]) => void = () => {};
  recipients
    .mockImplementationOnce(
      () =>
        new Promise<ChatRecipient[]>((r) => {
          resolve = r;
        }),
    )
    .mockResolvedValue([]);
  await mount('imessage');
  await type('old');
  await act(async () => vi.advanceTimersByTimeAsync(150));
  await type('new');
  await act(async () => vi.advanceTimersByTimeAsync(150));
  await act(async () => resolve([row('imessage', 'wrong')]));
  expect(host.textContent).not.toContain('Anna');
  expect(recipients).toHaveBeenLastCalledWith('imessage', 'imessage', 'new', []);
  expect(host.textContent).toContain('No known recipients match');
  await key('Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  await act(async () =>
    host.querySelector('input')!.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })),
  );
  await type('composition');
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(recipients).toHaveBeenCalledTimes(2);
  await act(async () =>
    host.querySelector('input')!.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })),
  );
  await act(async () => vi.advanceTimersByTimeAsync(150));
  expect(recipients).toHaveBeenLastCalledWith('imessage', 'imessage', 'composition', []);
});
