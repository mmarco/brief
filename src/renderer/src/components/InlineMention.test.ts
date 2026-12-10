// @vitest-environment jsdom
/**
 * useInlineMention — the inline Contact chip's value and keyboard rules in a
 * native field (inline-contact-mention-pill). jsdom has no layout, so chip
 * position and size are covered by e2e/search-ask-toggle.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../lib/brief.js';
import { mentionToken, type DraftContact } from '../lib/contactMention.js';
import { useInlineMention } from './InlineMention.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = mentionToken('Eduardo Milagre');
const eduardo = { id: 'c-eduardo', displayName: 'Eduardo Milagre' };
const ana = { id: 'c-ana', displayName: 'Ana Lopez' };

let container: HTMLDivElement;
let root: Root;
let changes: Array<[string, DraftContact | null]>;
let composing = false;

function Harness({
  initial,
  contact,
  chipLabel,
}: {
  initial: string;
  contact?: DraftContact;
  chipLabel?: string;
}): JSX.Element {
  const field = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial);
  const [selected, setSelected] = useState<DraftContact | null>(contact ?? null);
  const mention = useInlineMention({
    field,
    value,
    contact: selected,
    chipLabel,
    isComposing: () => composing,
    onChange: (next, picked) => {
      changes.push([next, picked]);
      setValue(next);
      setSelected(picked);
    },
  });
  return React.createElement(
    'div',
    { className: 'inline-mention' },
    React.createElement('input', {
      ref: field,
      'aria-label': 'Search',
      value: mention.display,
      onChange: mention.onChange,
      onSelect: mention.onSelect,
      onCopy: mention.onCopy,
      onCut: mention.onCut,
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (mention.onKeyDown(event)) return;
        mention.picker.onKeyDown(event);
      },
    }),
    mention.overlay,
    mention.picker.panel,
  );
}

const input = (): HTMLInputElement => container.querySelector('input')!;

function mount(initial: string, contact?: DraftContact, chipLabel?: string): void {
  act(() =>
    root.render(
      React.createElement(Harness, { initial, ...(contact ? { contact } : {}), ...(chipLabel ? { chipLabel } : {}) }),
    ),
  );
}

function type(text: string, caret = text.length): void {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().setSelectionRange(caret, caret);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function press(key: string): boolean {
  let allowed = true;
  act(() => {
    allowed = input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  return allowed;
}

function caret(at: number): void {
  // React's onSelect follows the document's selectionchange for the focused field.
  act(() => {
    input().focus();
    input().setSelectionRange(at, at);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

async function settle(ms = 0): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function pick(text: string, at: number): Promise<void> {
  type(text, at);
  await settle(150);
  press('Enter');
  await settle();
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  changes = [];
  composing = false;
  setBriefForTests({
    listContactsPage: vi.fn(async ({ query }: { query: string }) => ({
      items: [eduardo, ana].filter((c) => c.displayName.toLowerCase().startsWith(query.toLowerCase())),
    })),
    getContact: vi.fn(async () => null),
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const placed = { contactId: 'c-eduardo', label: 'Eduardo Milagre', offset: 19 };
const withChip = `what did I talk to ${TOKEN} about?`;

describe('useInlineMention', () => {
  it('keeps the picked Contact where @ was typed and puts the caret after the chip', async () => {
    mount('');
    await pick('what did I talk to @edu about?', 23);
    expect(changes.at(-1)).toEqual(['what did I talk to  about?', placed]);
    expect(input().value).toBe(withChip);
    expect(input().selectionStart).toBe(19 + TOKEN.length);
    expect(container.querySelector('[data-testid="contact-mention"]')?.textContent).toContain('@Eduardo Milagre');
    expect(container.querySelector('[data-contact-profile-trigger="c-eduardo"]')).not.toBeNull();
  });

  it('leaves an unavailable Contact chip without a profile target', () => {
    mount('what did I talk to  about?', placed, 'Contact unavailable');
    expect(container.querySelector('[data-testid="contact-mention"] > span')?.textContent).toBe('Contact unavailable');
    expect(container.querySelector('[data-contact-profile-trigger]')).toBeNull();
  });

  it('selects the chip on the first Backspace and removes it on the second', () => {
    mount('what did I talk to  about?', placed);
    caret(19 + TOKEN.length);
    expect(press('Backspace')).toBe(false);
    expect(changes).toEqual([]);
    expect([input().selectionStart, input().selectionEnd]).toEqual([19, 19 + TOKEN.length]);
    expect(container.querySelector('[data-testid="contact-mention"]')?.getAttribute('data-selected')).toBe('true');
    type(withChip.slice(0, 19) + withChip.slice(19 + TOKEN.length), 19);
    expect(changes.at(-1)).toEqual(['what did I talk to  about?', null]);
    expect(input().value).toBe('what did I talk to  about?');
  });

  it('moves the caret over the chip as one unit', () => {
    mount('what did I talk to  about?', placed);
    caret(19);
    expect(press('ArrowRight')).toBe(false);
    expect(input().selectionStart).toBe(19 + TOKEN.length);
    expect(press('ArrowLeft')).toBe(false);
    expect(input().selectionStart).toBe(19);
    caret(22);
    expect(input().selectionStart).toBe(19 + TOKEN.length);
  });

  it('keeps the chip on the same words when text before it changes', () => {
    mount('what did I talk to  about?', placed);
    type(withChip.slice(5), 0);
    expect(changes.at(-1)).toEqual(['did I talk to  about?', { ...placed, offset: 14 }]);
  });

  it('removes the Contact with the remove control and keeps 1 space where it was', () => {
    mount('what did I talk to  about?', placed);
    const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove @Eduardo Milagre"]')!;
    act(() => remove.click());
    expect(changes.at(-1)).toEqual(['what did I talk to about?', null]);
    expect(input().value).toBe('what did I talk to about?');
  });

  it('replaces the first Contact when a second one is picked', async () => {
    mount('what did I talk to  about?', placed);
    const text = `${withChip} and @an`;
    await pick(text, text.length);
    const [value, contact] = changes.at(-1)!;
    expect(value).toBe('what did I talk to  about? and ');
    expect(contact).toEqual({ contactId: 'c-ana', label: 'Ana Lopez', offset: 31 });
    expect(input().value).toBe(`what did I talk to  about? and ${mentionToken('Ana Lopez')}`);
  });

  it('leaves keys alone during an input-method composition', () => {
    mount('what did I talk to  about?', placed);
    caret(19 + TOKEN.length);
    composing = true;
    expect(press('Backspace')).toBe(true);
    expect(press('ArrowLeft')).toBe(true);
    expect(input().selectionStart).toBe(19 + TOKEN.length);
  });

  it('puts the caret where the chip was after a word delete takes part of it', async () => {
    mount('what did I talk to  about?', placed);
    caret(19 + TOKEN.length);
    type(withChip.slice(0, 19 + TOKEN.length - 1) + withChip.slice(19 + TOKEN.length), 19 + TOKEN.length - 1);
    await settle();
    expect(changes.at(-1)).toEqual(['what did I talk to  about?', null]);
    expect(input().selectionStart).toBe(19);
  });

  it('keeps the chip when @ is typed right before it', () => {
    mount('what did I talk to  about?', placed);
    caret(19);
    type(withChip.slice(0, 19) + '@' + withChip.slice(19), 20);
    expect(changes.at(-1)).toEqual(['what did I talk to @ about?', { ...placed, offset: 20 }]);
  });

  it('brings the chip back when undo restores its text', () => {
    mount('what did I talk to  about?', placed);
    caret(19 + TOKEN.length);
    press('Backspace');
    type('what did I talk to  about?', 19);
    expect(changes.at(-1)).toEqual(['what did I talk to  about?', null]);
    type(withChip, 19 + TOKEN.length);
    expect(changes.at(-1)).toEqual(['what did I talk to  about?', placed]);
    expect(container.querySelector('[data-testid="contact-mention"]')).not.toBeNull();
  });

  it('turns a pasted token without a Contact into plain text', () => {
    mount('');
    type(`ask ${TOKEN} now`);
    expect(changes.at(-1)).toEqual(['ask @Eduardo Milagre now', null]);
  });

  it('copies and cuts the chip as @ and the full name', () => {
    mount('what did I talk to  about?', placed);
    const clipboard = (kind: 'copy' | 'cut'): string => {
      let text = '';
      act(() => {
        input().focus();
        input().setSelectionRange(14, 19 + TOKEN.length);
        const event = new Event(kind, { bubbles: true, cancelable: true }) as Event & {
          clipboardData: { setData(type: string, value: string): void };
        };
        event.clipboardData = { setData: (_type, value) => (text = value) };
        input().dispatchEvent(event);
      });
      return text;
    };
    expect(clipboard('copy')).toBe('k to @Eduardo Milagre');
    expect(clipboard('cut')).toBe('k to @Eduardo Milagre');
    expect(changes.at(-1)).toEqual(['what did I tal about?', null]);
  });
});
