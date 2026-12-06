// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FormField, type FieldControlAttributes } from './form-field';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const descriptions = (input: Element): string[] =>
  (input.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);

test('fields associate labels and present feedback without duplicate or stale descriptions', () => {
  const render = (error: string | null) =>
    act(() =>
      root.render(
        React.createElement(
          'div',
          null,
          React.createElement('p', { id: 'external' }, 'External description'),
          React.createElement(FormField, {
            controlId: 'name',
            label: 'Name',
            required: true,
            describedBy: 'external external',
            children: (attrs: FieldControlAttributes) => React.createElement('input', attrs),
          }),
          React.createElement(FormField, {
            controlId: 'identity',
            label: 'Identities',
            description: error ? undefined : 'Held identities',
            error,
            children: (attrs: FieldControlAttributes) => React.createElement('input', attrs),
          }),
        ),
      ),
    );
  render(null);
  const name = host.querySelector<HTMLInputElement>('#name')!;
  const identity = host.querySelector<HTMLInputElement>('#identity')!;
  expect(name.labels?.[0]?.textContent).toBe('Name');
  expect(name.getAttribute('aria-required')).toBe('true');
  expect(name.required).toBe(false);
  expect(descriptions(name).filter((id) => id === 'external')).toHaveLength(1);
  expect(descriptions(name).map((id) => document.getElementById(id)?.textContent)).toContain('Required');
  expect(descriptions(identity).map((id) => document.getElementById(id)?.textContent)).toEqual(['Held identities']);
  render('Invalid email');
  expect(host.querySelector('#identity')).toBe(identity);
  expect(identity.getAttribute('aria-invalid')).toBe('true');
  const errorId = descriptions(identity)[0]!;
  expect(document.getElementById(errorId)?.getAttribute('role')).toBe('alert');
  expect(document.getElementById(errorId)?.textContent).toBe('Invalid email');
  render(null);
  expect(identity.hasAttribute('aria-invalid')).toBe(false);
  expect(descriptions(identity)).not.toContain(errorId);
  const ids = [...host.querySelectorAll('[id]')].map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);
});

test('field feedback preserves the native textarea node, value, ref and supplied events', () => {
  const ref = React.createRef<HTMLTextAreaElement>();
  const change = vi.fn(),
    blur = vi.fn(),
    key = vi.fn(),
    composition = vi.fn();
  const render = (error?: string) =>
    act(() =>
      root.render(
        React.createElement(FormField, {
          controlId: 'notes',
          label: 'Notes',
          error,
          description: 'Long description '.repeat(100),
          children: (attrs: FieldControlAttributes) =>
            React.createElement('textarea', {
              ...attrs,
              ref,
              defaultValue: 'Retained draft',
              onInput: change,
              onBlur: blur,
              onKeyDown: key,
              onCompositionStart: composition,
              onCompositionEnd: composition,
            }),
        }),
      ),
    );
  render();
  const control = ref.current!;
  expect(control.hasAttribute('aria-invalid')).toBe(false);
  act(() => {
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    control.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    control.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    control.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
  });
  render('Long error '.repeat(100));
  expect(ref.current).toBe(control);
  expect(control.value).toBe('Retained draft');
  expect(change).toHaveBeenCalledTimes(1);
  expect(blur).toHaveBeenCalledTimes(1);
  expect(key).toHaveBeenCalledTimes(1);
  expect(composition).toHaveBeenCalledTimes(2);
});

test('fields without feedback omit descriptions and invalid state', () => {
  act(() =>
    root.render(
      React.createElement(FormField, {
        controlId: 'plain',
        label: 'Plain',
        children: (attrs: FieldControlAttributes) => React.createElement('input', attrs),
      }),
    ),
  );
  const control = host.querySelector('input')!;
  expect(control.hasAttribute('aria-describedby')).toBe(false);
  expect(control.hasAttribute('aria-invalid')).toBe(false);
  expect(control.hasAttribute('aria-required')).toBe(false);
});
