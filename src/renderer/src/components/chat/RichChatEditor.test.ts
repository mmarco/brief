// @vitest-environment jsdom
import React, { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { RichChatEditor, type RichChatEditorHandle } from './RichChatEditor';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const host = document.createElement('div');
document.body.append(host);
const root = createRoot(host);
afterEach(() => act(() => root.render(null)));

it('shows native formatting while retaining the raw draft', () => {
  const handle = createRef<RichChatEditorHandle>();
  const changed = vi.fn();
  act(() =>
    root.render(
      React.createElement(RichChatEditor, {
        ref: handle,
        value: 'See *tonight*',
        dialect: 'whatsapp',
        onChange: changed,
        label: 'Message',
      }),
    ),
  );
  expect(host.querySelector('[contenteditable="true"] strong')?.textContent).toBe('tonight');
  expect(host.querySelector('[contenteditable="true"]')?.textContent).toBe('See tonight');
  expect(handle.current?.getRawSelection()).toEqual({ start: 12, end: 12 });
  expect(changed).not.toHaveBeenCalled();
});

it('takes pasted content as text and maps the selected visible word to native offsets', () => {
  const handle = createRef<RichChatEditorHandle>();
  const changed = vi.fn();
  act(() =>
    root.render(
      React.createElement(RichChatEditor, {
        ref: handle,
        value: 'See *tonight*',
        dialect: 'whatsapp',
        onChange: changed,
        label: 'Message',
      }),
    ),
  );
  act(() => handle.current!.setRawSelection(5, 12));
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  act(() => {
    editable.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
  });
  expect(changed).not.toHaveBeenCalled();
  expect(handle.current!.getRawSelection()).toEqual({ start: 5, end: 12 });
});

it('maps a visible edit inside bold text into the native draft', () => {
  const changed = vi.fn();
  act(() =>
    root.render(
      React.createElement(RichChatEditor, {
        value: 'See *tonight*',
        dialect: 'whatsapp',
        onChange: changed,
        label: 'Message',
      }),
    ),
  );
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  act(() => {
    editable.querySelector('strong')!.textContent = 'tonight!';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changed).toHaveBeenCalledWith('See *tonight!*', 13, false);
});

it('uses plain text from the clipboard and never inserts pasted HTML', () => {
  const changed = vi.fn();
  act(() =>
    root.render(
      React.createElement(RichChatEditor, { value: 'Hello', dialect: 'slack', onChange: changed, label: 'Message' }),
    ),
  );
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const paste = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(paste, 'clipboardData', { value: { getData: () => '<img src=x onerror=alert(1)> hi' } });
  act(() => {
    editable.dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(true);
  expect(changed).toHaveBeenCalledWith(
    'Hello<img src=x onerror=alert(1)> hi',
    'Hello<img src=x onerror=alert(1)> hi'.length,
    false,
  );
  expect(editable.querySelector('img')).toBeNull();
});

it('undoes a visible edit back to the original native draft', () => {
  const changed = vi.fn();
  const render = (value: string) =>
    act(() =>
      root.render(
        React.createElement(RichChatEditor, { value, dialect: 'slack', onChange: changed, label: 'Message' }),
      ),
    );
  render('*ship*');
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  act(() => {
    editable.querySelector('strong')!.textContent = 'ships';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changed).toHaveBeenLastCalledWith('*ships*', 6, false);
  render('*ships*');
  act(() => {
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, isComposing: true }));
  });
  expect(changed).toHaveBeenCalledTimes(1);
  act(() => {
    editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  });
  expect(changed).toHaveBeenLastCalledWith('*ship*', 6, false);
});

it('reconciles native insertion into an empty field without duplicate text', () => {
  const changed = vi.fn();
  const render = (value: string) =>
    act(() =>
      root.render(
        React.createElement(RichChatEditor, { value, dialect: 'slack', onChange: changed, label: 'Message' }),
      ),
    );
  render('');
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  act(() => {
    editable.textContent = 'Hello';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changed).toHaveBeenLastCalledWith('Hello', 5, false);
  render('Hello');
  expect(editable.textContent).toBe('Hello');
  expect(editable.childNodes).toHaveLength(1);
});

it('reconciles a native replacement across styled and plain nodes', () => {
  const changed = vi.fn();
  const blocked = vi.fn();
  const render = (value: string) =>
    act(() =>
      root.render(
        React.createElement(RichChatEditor, {
          value,
          dialect: 'slack',
          onChange: changed,
          onBlocked: blocked,
          label: 'Message',
        }),
      ),
    );
  render('*ship* now');
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  act(() => {
    editable.textContent = 'send';
    editable.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changed).not.toHaveBeenCalled();
  expect(blocked).toHaveBeenCalledOnce();
  render('*ship* now');
  expect(editable.textContent).toBe('ship now');
  expect(editable.querySelector('strong')?.textContent).toBe('ship');
});

it('inserts one line break for Enter and Shift Enter', () => {
  const changed = vi.fn();
  const render = (value: string) =>
    act(() =>
      root.render(
        React.createElement(RichChatEditor, { value, dialect: 'slack', onChange: changed, label: 'Message' }),
      ),
    );
  render('Hello');
  const editable = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const enter = (shiftKey: boolean) =>
    act(() => {
      editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true }));
    });
  enter(false);
  expect(changed).toHaveBeenLastCalledWith('Hello\n', 6, false);
  render('Hello\n');
  // Chromium needs a trailing line box to keep the caret on the new line.
  expect(editable.lastElementChild?.tagName).toBe('BR');
  expect(editable.textContent).toBe('Hello\n');
  enter(true);
  expect(changed).toHaveBeenLastCalledWith('Hello\n\n', 7, false);
});

it('shows a selected multi-line code block as one formatted span', () => {
  const changed = vi.fn();
  act(() =>
    root.render(
      React.createElement(RichChatEditor, {
        value: '```first\nsecond```',
        dialect: 'slack',
        onChange: changed,
        label: 'Message',
      }),
    ),
  );
  const editor = host.querySelector<HTMLElement>('[contenteditable="true"]')!;
  expect(editor.querySelector('code')?.textContent).toBe('first\nsecond');
  expect(editor.textContent).toBe('first\nsecond');
  expect(changed).not.toHaveBeenCalled();
});

it.each([
  ['world', 'Hello world', 'Hello world'],
  ['*hello* world', 'hello! world', '*hello!* world'],
  ['*hello* world', ' world', ' world'],
  ['*hello*', '', ''],
])('preserves untouched text and syntax while changing %s to %s', (value, visible, expected) => {
  const changed = vi.fn();
  act(() =>
    root.render(React.createElement(RichChatEditor, { value, dialect: 'slack', onChange: changed, label: 'Message' })),
  );
  const editable = host.querySelector<HTMLElement>('[contenteditable=true]')!;
  act(() => {
    editable.textContent = visible;
    editable.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(changed.mock.calls[0]?.[0]).toBe(expected);
});
