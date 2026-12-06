// @vitest-environment jsdom
/** The app's one toast: a message, or a message with one action (prioritized-attention-by-turn 6.2). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TOAST_EVENT, type ToastDetail } from '../lib/openInSource';
import { ToastHost } from './ToastHost';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(React.createElement(ToastHost)));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const toast = (detail: ToastDetail) =>
  act(() => {
    window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail }));
  });
const shown = () => host.querySelector<HTMLElement>('[data-testid="toast"]');
const action = () => host.querySelector<HTMLButtonElement>('[data-testid="toast-action"]');

it('shows a message alone for 2 seconds, with no action', () => {
  toast({ message: 'Message sent' });
  expect(shown()?.textContent).toBe('Message sent');
  expect(shown()?.getAttribute('role')).toBe('status');
  expect(action()).toBeNull();
  act(() => {
    vi.advanceTimersByTime(1999);
  });
  expect(shown()).not.toBeNull();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(shown()).toBeNull();
});

it('shows a message with one action for 8 seconds by default, or for its own duration', () => {
  const run = vi.fn();
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run } });
  expect(shown()?.textContent).toContain('Moved to For your information');
  expect(action()?.textContent).toBe('Undo');
  act(() => {
    vi.advanceTimersByTime(7999);
  });
  expect(shown()).not.toBeNull();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(shown()).toBeNull();
  expect(run).not.toHaveBeenCalled();
  toast({ message: 'Anna set to Never', action: { label: 'Undo', run }, durationMs: 3000 });
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(shown()).toBeNull();
});

it('runs the action once and closes, also on a second click', () => {
  const run = vi.fn();
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run } });
  const button = action()!;
  act(() => button.click());
  act(() => button.click());
  expect(run).toHaveBeenCalledTimes(1);
  expect(shown()).toBeNull();
});

it('a new toast replaces the one shown, and its action runs only its own work', () => {
  const first = vi.fn(),
    second = vi.fn();
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run: first } });
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run: second } });
  act(() => action()!.click());
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalledTimes(1);
});

it('the action is a native button in the Tab order, and Escape closes the toast without running it', () => {
  const run = vi.fn();
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run } });
  const button = action()!;
  expect(button.tagName).toBe('BUTTON');
  expect(button.getAttribute('tabindex')).toBeNull();
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  act(() => {
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
  expect(shown()).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

// Value: protects=review I2: a keyboard or pointer user can reach Undo: the timer pauses while the toast is hovered or
// holds focus, and runs its full time again after; fails_when=the toast closes under the pointer or the focus;
// why_new=group 6 review I2
it('pauses while hovered or focused, and closes after its full time once left', () => {
  const run = vi.fn();
  toast({ message: 'Moved to For your information', action: { label: 'Undo', run } });
  act(() => {
    shown()!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
  });
  act(() => {
    vi.advanceTimersByTime(20_000);
  });
  expect(shown()).not.toBeNull();
  act(() => {
    shown()!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
  });
  act(() => {
    vi.advanceTimersByTime(7_999);
  });
  expect(shown()).not.toBeNull();
  act(() => action()!.focus());
  act(() => {
    vi.advanceTimersByTime(20_000);
  });
  expect(shown()).not.toBeNull();
  act(() => action()!.blur());
  act(() => {
    vi.advanceTimersByTime(8_000);
  });
  expect(shown()).toBeNull();
  expect(run).not.toHaveBeenCalled();
});
