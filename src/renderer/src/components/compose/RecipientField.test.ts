// @vitest-environment jsdom
import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { EmailRecipientSuggestion } from '../../../../shared/web/emailCompose';
import { setBriefForTests } from '../../lib/brief';
import { RecipientField } from './RecipientField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const changes = vi.fn();
const picks = vi.fn();
const suggest = vi.fn<(query: string, exclude: string[]) => Promise<EmailRecipientSuggestion[]>>();
const ana: EmailRecipientSuggestion = {
  address: 'ana@northwind.example',
  name: 'Ana Ruiz',
  contactId: 'k1',
  kind: 'person',
};
const ben: EmailRecipientSuggestion = { address: 'ben@y.example', name: null, contactId: null, kind: 'person' };

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  changes.mockReset();
  picks.mockReset();
  suggest.mockReset();
  suggest.mockResolvedValue([]);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
  vi.useRealTimers();
});

/** `suggest: null` leaves the prop out, so the field uses its default read. */
type Props = Omit<Partial<React.ComponentProps<typeof RecipientField>>, 'suggest'> & {
  suggest?: typeof suggest | null;
};
const mount = async (initial = '', props: Props = {}) => {
  const { suggest: chosen = suggest, ...rest } = props;
  function Probe() {
    const [value, setValue] = useState(initial);
    return React.createElement(RecipientField, {
      id: 'to',
      label: 'To',
      value,
      onChange: (next: string) => {
        changes(next);
        setValue(next);
      },
      exclude: [],
      onPickName: picks,
      ...rest,
      ...(chosen ? { suggest: chosen } : {}),
    });
  }
  await act(async () => root.render(React.createElement(Probe)));
};
const input = () => host.querySelector<HTMLInputElement>('input')!;
const type = async (value: string) =>
  act(async () => {
    input().focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
const key = async (value: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...init });
  await act(async () => input().dispatchEvent(event));
  return event;
};
const wait = async (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const chips = () => [...host.querySelectorAll('.recipient-field__chip-label')].map((chip) => chip.textContent);
const options = () => [...host.querySelectorAll('[role="option"]')];
const listbox = () => host.querySelector('[role="listbox"]');

it('renders a chip per entry with names', async () => {
  await mount('Ana Ruiz <ana@northwind.example>, ben@y.example, cy@z.example', {
    names: new Map([['cy@z.example', 'Cy Lee']]),
  });
  expect(chips()).toEqual(['Ana Ruiz', 'ben@y.example', 'Cy Lee']);
  expect(host.querySelector('label')?.getAttribute('for')).toBe('to');
  expect(input().id).toBe('to');
  expect(changes).not.toHaveBeenCalled();
});

it('commits on Enter, comma, semicolon, Tab and blur', async () => {
  await mount();
  await type('a@x.example');
  expect((await key('Enter')).defaultPrevented).toBe(true);
  expect(changes).toHaveBeenLastCalledWith('a@x.example');
  expect(input().value).toBe('');
  await type('b@x.example');
  expect((await key(',')).defaultPrevented).toBe(true);
  expect(changes).toHaveBeenLastCalledWith('a@x.example, b@x.example');
  await type('c@x.example');
  await key(';');
  expect(changes).toHaveBeenLastCalledWith('a@x.example, b@x.example, c@x.example');
  await type('d@x.example');
  expect((await key('Tab')).defaultPrevented).toBe(false);
  expect(changes).toHaveBeenLastCalledWith('a@x.example, b@x.example, c@x.example, d@x.example');
  await type('e@x.example');
  await act(async () => input().blur());
  expect(changes).toHaveBeenLastCalledWith('a@x.example, b@x.example, c@x.example, d@x.example, e@x.example');
  expect(chips()).toHaveLength(5);
  // A comma inside an open quote is part of the name, not a separator.
  await type('"Ruiz');
  expect((await key(',')).defaultPrevented).toBe(false);
});

it('pastes a list into several chips', async () => {
  await mount();
  await act(async () => input().focus());
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', {
    value: { getData: () => 'Ana Ruiz <ana@northwind.example>, ben@y.example; not-an-address' },
  });
  await act(async () => input().dispatchEvent(paste));
  expect(paste.defaultPrevented).toBe(true);
  expect(changes).toHaveBeenLastCalledWith('Ana Ruiz <ana@northwind.example>, ben@y.example, not-an-address');
  expect(chips()).toEqual(['Ana Ruiz', 'ben@y.example', 'not-an-address']);
  expect(host.querySelectorAll('.recipient-field__chip--invalid')).toHaveLength(1);
  expect(input().value).toBe('');
});

it('Backspace in an empty input removes the last chip', async () => {
  await mount('a@x.example, b@x.example');
  await type('c');
  await key('Backspace');
  expect(changes).not.toHaveBeenCalled();
  await type('');
  await key('Backspace');
  expect(changes).toHaveBeenLastCalledWith('a@x.example');
  expect(chips()).toEqual(['a@x.example']);
  expect(document.activeElement).toBe(input());
});

// A named chip's remove control also names the address, so a screen reader hears who it is.
it('remove control is named Remove <name> (<address>)', async () => {
  await mount('Ana Ruiz <ana@northwind.example>, ben@y.example');
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove Ana Ruiz (ana@northwind.example)"]')!;
  expect(remove.textContent).toBe('close');
  expect(host.querySelector('button[aria-label="Remove ben@y.example"]')).not.toBeNull();
  await act(async () => remove.click());
  expect(changes).toHaveBeenLastCalledWith('ben@y.example');
  expect(chips()).toEqual(['ben@y.example']);
  expect(document.activeElement).toBe(input());
});

it('commits pending text on Remove focus before removing exactly one existing chip', async () => {
  await mount('ana@northwind.example, ben@y.example');
  await type('cy@z.example');
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Remove ana@northwind.example"]')!.focus(),
  );
  expect(changes).toHaveBeenLastCalledWith('ana@northwind.example, ben@y.example, cy@z.example');
  changes.mockClear();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Remove ana@northwind.example"]')!.click(),
  );
  expect(changes.mock.calls).toEqual([['ben@y.example, cy@z.example']]);
  expect(chips()).toEqual(['ben@y.example', 'cy@z.example']);
  expect(input().value).toBe('');
  expect(document.activeElement).toBe(input());
});

for (const locked of [{ readOnly: true }, { loading: true }]) {
  it(`natively disables Remove while ${locked.readOnly ? 'readonly' : 'loading'}`, async () => {
    await mount('not-an-address', locked);
    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove not-an-address"]')!;
    expect(remove.disabled).toBe(true);
    expect(input().readOnly).toBe(true);
    await act(async () => remove.click());
    expect(changes).not.toHaveBeenCalled();
    expect(chips()).toEqual(['not-an-address']);
    expect(document.getElementById(remove.getAttribute('aria-describedby')!)?.textContent).toBe('Not an email address');
  });
}

it('ignores a duplicate address', async () => {
  await mount('Ana Ruiz <ana@northwind.example>');
  await type('ANA@northwind.example');
  await key('Enter');
  expect(changes).not.toHaveBeenCalled();
  expect(input().value).toBe('');
  await type('ben@y.example, Ben@Y.example');
  await key('Enter');
  expect(changes).toHaveBeenLastCalledWith('Ana Ruiz <ana@northwind.example>, ben@y.example');
});

it('invalid chip has an accessible reason', async () => {
  await mount('not-an-address, ben@y.example');
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove not-an-address"]')!;
  const reason = document.getElementById(remove.getAttribute('aria-describedby')!);
  expect(reason?.textContent).toBe('Not an email address');
  expect(reason?.closest('.recipient-field__chip')?.classList.contains('recipient-field__chip--invalid')).toBe(true);
  expect(host.querySelector('button[aria-label="Remove ben@y.example"]')?.hasAttribute('aria-describedby')).toBe(false);
});

it('does not commit while composing', async () => {
  await mount();
  await act(async () => input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await type('ana@x.example');
  expect((await key('Enter', { isComposing: true })).defaultPrevented).toBe(false);
  await key(',', { isComposing: true });
  await wait(500);
  expect(changes).not.toHaveBeenCalled();
  expect(suggest).not.toHaveBeenCalled();
  await act(async () => input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await key('Enter');
  expect(changes).toHaveBeenLastCalledWith('ana@x.example');
});

// Value: protects=a blur that ends an IME composition commits the finished text, and a composition whose end never
// comes does not leave the field ignoring keys (task 2 review); fails_when=the composing flag sticks after blur, or a
// blur inside an unfinished composition commits half a word; why_new=task 2 review; seam=composition events
it('a blur ends a stuck composition and commits only text no composition holds', async () => {
  await mount();
  await act(async () => input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await type('ana@x.example');
  await act(async () => input().blur());
  expect(changes).not.toHaveBeenCalled();
  // No compositionend came: the blur reset the flag, so the field answers keys again.
  await act(async () => input().focus());
  await key('Enter');
  expect(changes).toHaveBeenLastCalledWith('ana@x.example');
  // A composition that ends right before the blur commits its text.
  await act(async () => {
    input().focus();
    input().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), 'ben@y.example');
    input().dispatchEvent(new Event('input', { bubbles: true }));
    input().dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    input().blur();
  });
  expect(changes).toHaveBeenLastCalledWith('ana@x.example, ben@y.example');
});

// Value: protects=Cmd/Ctrl+Enter reaches the composer's Send, which commits the text itself (ruling 5); fails_when=the
// field swallows the shortcut as a commit; why_new=task 4 ruling 5; seam=commitRef and onPendingChange
it('leaves Cmd+Enter to the composer and commits pending text through commitRef', async () => {
  const commitRef: { current: (() => void) | null } = { current: null };
  const pending = vi.fn();
  await mount('a@x.example', { commitRef, onPendingChange: pending });
  await type('b@x.example');
  expect(pending).toHaveBeenLastCalledWith('b@x.example');
  expect((await key('Enter', { metaKey: true })).defaultPrevented).toBe(false);
  expect((await key('Enter', { ctrlKey: true })).defaultPrevented).toBe(false);
  expect(changes).not.toHaveBeenCalled();
  await act(async () => commitRef.current!());
  expect(changes).toHaveBeenLastCalledWith('a@x.example, b@x.example');
  expect(input().value).toBe('');
  expect(pending).toHaveBeenLastCalledWith('');
  // Nothing pending: a commit changes nothing.
  await act(async () => commitRef.current!());
  expect(changes).toHaveBeenCalledTimes(1);
});

it('a loading field is read-only and busy', async () => {
  await mount('', { loading: true, name: 'to' });
  expect(input().readOnly).toBe(true);
  expect(input().name).toBe('to');
  expect(host.querySelector('.recipient-field')?.getAttribute('aria-busy')).toBe('true');
  expect(input().placeholder).toBe('Loading recipients…');
});

it('lists suggestions after two characters, excluding addresses already used', async () => {
  suggest.mockResolvedValue([ana, ben]);
  const long = `${'l'.repeat(320)}@x.example`;
  const many = Array.from({ length: 250 }, (_, i) => `p${i}@x.example`);
  await mount('Ben <Ben@Y.example>, not-an-address', {
    exclude: ['Cc <CC@z.example>', ` ${long} `, ...many],
  });
  await type('a');
  await wait(500);
  expect(suggest).not.toHaveBeenCalled();
  expect(listbox()).toBeNull();
  await type('an');
  await wait(119);
  expect(suggest).not.toHaveBeenCalled();
  await wait(1);
  expect(suggest).toHaveBeenCalledTimes(1);
  const [query, exclude] = suggest.mock.calls[0]!;
  expect(query).toBe('an');
  expect(exclude).toHaveLength(200);
  expect(exclude.slice(0, 3)).toEqual(['ben@y.example', 'cc@z.example', 'p0@x.example']);
  expect(exclude).not.toContain(long);
  // ben is already in the field, so only Ana is offered.
  expect(options().map((option) => option.textContent)).toEqual(['Ana Ruiz · ana@northwind.example']);
  expect(input().getAttribute('role')).toBe('combobox');
  expect(input().getAttribute('aria-expanded')).toBe('true');
  expect(input().getAttribute('aria-controls')).toBe(listbox()?.id);
  // A press on the list's padding or scrollbar keeps focus in the input, so the query is not committed.
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  await act(async () => listbox()!.dispatchEvent(down));
  expect(down.defaultPrevented).toBe(true);
});

it('defaults to the local suggestion read', async () => {
  const emailRecipientSuggestions = vi.fn(async () => [ana]);
  setBriefForTests({ emailRecipientSuggestions });
  await mount('', { suggest: null });
  await type('an');
  await wait(120);
  expect(emailRecipientSuggestions).toHaveBeenCalledWith({ query: 'an', exclude: [] });
  expect(options()).toHaveLength(1);
});

it.each([
  ['acquired reply', 'ana@northwind.example', false],
  ['restored draft', 'Ana Ruiz <ana@northwind.example>', true],
] as const)('resolves a %s recipient chip by its exact address', async (_case, value, readOnly) => {
  const resolveContact = vi.fn(async () => ana);
  await mount(value, { readOnly, resolveContact });
  expect(resolveContact).toHaveBeenCalledWith('ana@northwind.example');
  expect(host.querySelector('[data-contact-profile-trigger="k1"]')).not.toBeNull();
});

it('arrow keys and Enter choose a suggestion', async () => {
  suggest.mockResolvedValue([ana, ben]);
  await mount();
  await type('an');
  await wait(120);
  await key('ArrowDown');
  expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
  expect(input().getAttribute('aria-activedescendant')).toBe(options()[0]?.id);
  await key('ArrowDown');
  expect(options()[1]?.getAttribute('aria-selected')).toBe('true');
  await key('ArrowDown');
  expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
  await key('ArrowUp');
  await key('ArrowUp');
  expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
  expect((await key('Enter')).defaultPrevented).toBe(true);
  expect(changes).toHaveBeenLastCalledWith('Ana Ruiz <ana@northwind.example>');
  expect(picks).toHaveBeenLastCalledWith('ana@northwind.example', 'Ana Ruiz');
  expect(chips()).toEqual(['Ana Ruiz']);
  expect(host.querySelector('[data-contact-profile-trigger="k1"]')?.textContent).toBe('Ana Ruiz');
  expect(input().value).toBe('');
  expect(listbox()).toBeNull();
  // Pointer choice: a suggestion without a name adds the bare address and no name.
  suggest.mockResolvedValue([ben]);
  await type('be');
  await wait(120);
  const option = options()[0]!;
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  await act(async () => option.dispatchEvent(down));
  expect(down.defaultPrevented).toBe(true);
  await act(async () => option.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  expect(changes).toHaveBeenLastCalledWith('Ana Ruiz <ana@northwind.example>, ben@y.example');
  expect(picks).toHaveBeenCalledTimes(1);
});

it('Escape closes the list', async () => {
  suggest.mockResolvedValue([ana]);
  const outer = vi.fn();
  document.body.addEventListener('keydown', outer);
  await mount();
  await type('an');
  await wait(120);
  expect(listbox()).not.toBeNull();
  await key('Escape');
  expect(listbox()).toBeNull();
  expect(input().getAttribute('aria-expanded')).toBe('false');
  expect(input().value).toBe('an');
  expect(outer).not.toHaveBeenCalled();
  // With no list open, Escape reaches the composer.
  await key('Escape');
  expect(outer).toHaveBeenCalledTimes(1);
  expect(changes).not.toHaveBeenCalled();
  document.body.removeEventListener('keydown', outer);
});

it('drops stale suggestion answers', async () => {
  let first!: (rows: EmailRecipientSuggestion[]) => void;
  suggest
    .mockImplementationOnce(() => new Promise((resolve) => (first = resolve)))
    .mockImplementationOnce(async () => [ben]);
  await mount();
  await type('an');
  await wait(120);
  await type('ana');
  await wait(120);
  expect(suggest).toHaveBeenLastCalledWith('ana', []);
  expect(options().map((option) => option.textContent)).toEqual(['ben@y.example']);
  await act(async () => first([ana]));
  expect(options().map((option) => option.textContent)).toEqual(['ben@y.example']);
});

it('a failed suggestion read leaves typing working', async () => {
  suggest.mockRejectedValue(new Error('reader down'));
  await mount();
  await type('an');
  await wait(120);
  expect(listbox()).toBeNull();
  expect(input().getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await type('ana@x.example');
  await wait(120);
  await key('Enter');
  expect(changes).toHaveBeenLastCalledWith('ana@x.example');
  expect(chips()).toEqual(['ana@x.example']);
});

// Value: protects=Cmd/Ctrl+Enter (Send) with a highlighted suggestion sends to that suggestion, not to the typed
// partial address that ADDRESS accepts (final review 2); fails_when=commitRef commits the raw query while an option
// is highlighted; why_new=final review; seam=commitRef
it('commitRef chooses the highlighted suggestion', async () => {
  suggest.mockResolvedValue([ben]);
  const commitRef: { current: (() => void) | null } = { current: null };
  await mount('', { commitRef });
  await type('ben@y.ex');
  await wait(120);
  await key('ArrowDown');
  expect(options()[0]?.getAttribute('aria-selected')).toBe('true');
  await act(async () => commitRef.current!());
  expect(changes).toHaveBeenLastCalledWith('ben@y.example');
  expect(chips()).toEqual(['ben@y.example']);
  expect(input().value).toBe('');
  // An open list with nothing highlighted keeps the typed text.
  await type('cy@z.example');
  await wait(120);
  await act(async () => commitRef.current!());
  expect(changes).toHaveBeenLastCalledWith('ben@y.example, cy@z.example');
});

// Value: protects=a screen reader hears that a committed entry is not an address (final review 6); fails_when=an
// invalid entry becomes a chip silently; why_new=final review, the old role="alert" line is gone; seam=polite status
it('announces a committed invalid entry politely', async () => {
  await mount('loaded-invalid');
  const status = () => host.querySelector('[role="status"]');
  expect(status()?.getAttribute('aria-live')).toBe('polite');
  // Entries the field was given are not announced.
  expect(status()?.textContent).toBe('');
  await type('not-an-address');
  await key('Enter');
  expect(status()?.textContent).toBe('Not an email address: not-an-address');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await type('ana@x.example');
  await key('Enter');
  expect(status()?.textContent).toBe('');
});
