// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ReceiverParties } from './ReceiverParties';
import type { PartyRow } from './DetailParts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let narrow = false;
const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');

function mount(rows: Array<[string, string]>): void {
  act(() => root.render(React.createElement(ReceiverParties, { rows })));
}

beforeEach(() => {
  narrow = false;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get() {
      if (!(this as HTMLElement).classList.contains('content-inspector__receiver-value')) return 0;
      return narrow && ((this as HTMLElement).textContent?.length ?? 0) > 20 ? 48 : 32;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get() {
      return 32;
    },
  });
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  if (scrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeight);
  if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
});

it('keeps sender separate and groups receiver roles with every value in source order', () => {
  mount([
    ['From', 'Sender'],
    ['To', 'Ana'],
    ['To', 'Bob'],
    ['Cc', 'Ana'],
    ['Bcc', 'Dee'],
    ['To', 'Cee'],
  ]);
  const rows = Array.from(container.querySelectorAll('.content-inspector__participants > div'));
  expect(rows.map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])).toEqual([
    ['From', 'Sender'],
    ['To', 'Ana, Bob, Cee'],
    ['Cc', 'Ana'],
    ['Bcc', 'Dee'],
  ]);
  expect(container.querySelectorAll('button')).toHaveLength(0);
});

it('clamps overflowing values to two lines and expands them by an accessible button after resize', () => {
  narrow = true;
  mount([
    ['To', 'Ana <ana@example.test>'],
    ['To', 'Bob <bob@example.test>'],
  ]);
  const value = container.querySelector<HTMLElement>('.content-inspector__receiver-value')!;
  const button = container.querySelector<HTMLButtonElement>('button')!;
  expect(value.textContent).toBe('Ana <ana@example.test>, Bob <bob@example.test>');
  expect(value.classList.contains('content-inspector__receiver-value--clamped')).toBe(true);
  expect(button.getAttribute('aria-controls')).toBe(value.id);
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.tabIndex).toBe(0);
  act(() => {
    button.focus();
    button.click();
  });
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(value.classList.contains('content-inspector__receiver-value--clamped')).toBe(false);
  act(() => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(value.classList.contains('content-inspector__receiver-value--clamped')).toBe(true);
  narrow = false;
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
  expect(container.querySelector('button')).toBeNull();
});

// Value: protects=a Contact link clipped by the two-line clamp never takes keyboard focus unseen; fails_when=focus no longer opens the list; why_new=only string receivers were tested; seam=none
it('opens a clamped list when focus reaches one of its Contact links', () => {
  narrow = true;
  const rows: PartyRow[] = [
    ['To', { text: 'ana@example.test', contact: { id: 'c1', name: 'Ana Costa', verified: true } }],
    ['To', { text: 'bob@example.test', contact: { id: 'c2', name: 'Bob Lima', verified: true } }],
    ['To', { text: 'cee@example.test', contact: { id: 'c3', name: 'Cee Moreau', verified: true } }],
  ];
  act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(ReceiverParties, { rows }))));
  const value = container.querySelector<HTMLElement>('.content-inspector__receiver-value')!;
  expect(value.textContent).toBe('Ana Costa, Bob Lima, Cee Moreau');
  expect(value.classList.contains('content-inspector__receiver-value--clamped')).toBe(true);
  act(() => value.querySelectorAll('a')[2]!.focus());
  expect(value.classList.contains('content-inspector__receiver-value--clamped')).toBe(false);
  expect(container.querySelector('button')?.getAttribute('aria-expanded')).toBe('true');
});

it('omits a receiver row and its control when the source provides none', () => {
  mount([['From', 'Sender']]);
  expect(container.querySelectorAll('dt')).toHaveLength(1);
  expect(container.querySelector('button')).toBeNull();
});

it('updates a replaced receiver list and drops an expanded control when the new list fits', () => {
  narrow = true;
  mount([
    ['To', 'Ana <ana@example.test>'],
    ['To', 'Bob <bob@example.test>'],
  ]);
  const button = container.querySelector<HTMLButtonElement>('button')!;
  act(() => button.click());
  expect(button.getAttribute('aria-expanded')).toBe('true');

  mount([['To', 'New recipient']]);
  expect(container.querySelector('.content-inspector__receiver-value')?.textContent).toBe('New recipient');
  expect(container.querySelector('button')).toBeNull();
  expect(container.querySelector('.content-inspector__receiver-value--clamped')).not.toBeNull();
});

it('measures and expands To and Cc independently', () => {
  narrow = true;
  mount([
    ['To', 'Ana <ana@example.test>'],
    ['To', 'Bob <bob@example.test>'],
    ['Cc', 'Cee <cee@example.test>'],
    ['Cc', 'Dee <dee@example.test>'],
  ]);
  const to = container.querySelector<HTMLButtonElement>('[aria-label="Show more To recipients"]')!;
  const cc = container.querySelector<HTMLButtonElement>('[aria-label="Show more Cc recipients"]')!;
  expect(to).not.toBeNull();
  expect(cc).not.toBeNull();
  act(() => to.click());
  expect(to.getAttribute('aria-expanded')).toBe('true');
  expect(cc.getAttribute('aria-expanded')).toBe('false');
  expect(container.querySelectorAll('.content-inspector__receiver-value--clamped')).toHaveLength(1);
});
