import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import {
  rememberInboxScrollAnchor,
  captureInboxLayoutAnchor,
  useInboxLayoutAnchor,
  ReaderLayoutContext,
} from './inboxReaderAnchor';

const box = (top: number, bottom: number) => ({ top, bottom, height: bottom - top }) as DOMRect;

it.each(['data-inbox-email', 'data-inbox-message'] as const)(
  'remembers the first intersecting owned %s row and its partial offset',
  (attribute) => {
    const scroller = document.createElement('div');
    scroller.className = 'inbox-history-list';
    scroller.innerHTML = `<div ${attribute}="above"></div><div ${attribute}="reading"></div><div ${attribute}="below"></div>`;
    scroller.getBoundingClientRect = () => box(100, 500);
    const rows = scroller.children;
    (rows[0] as HTMLElement).getBoundingClientRect = () => box(0, 100);
    (rows[1] as HTMLElement).getBoundingClientRect = () => box(88, 220);
    (rows[2] as HTMLElement).getBoundingClientRect = () => box(500, 700);
    const remember = vi.fn();
    rememberInboxScrollAnchor(scroller, attribute, remember);
    expect(remember).toHaveBeenCalledTimes(1);
    expect(remember).toHaveBeenCalledWith('reading', -12);
  },
);

it('does not transfer a nested discussion anchor into its outer history', () => {
  const scroller = document.createElement('div');
  scroller.className = 'inbox-history-list';
  scroller.innerHTML = '<div class="inbox-history-list"><div data-inbox-message="nested"></div></div>';
  scroller.getBoundingClientRect = () => box(100, 500);
  (scroller.querySelector('[data-inbox-message]') as HTMLElement).getBoundingClientRect = () => box(120, 200);
  const remember = vi.fn();
  rememberInboxScrollAnchor(scroller, 'data-inbox-message', remember);
  expect(remember).not.toHaveBeenCalled();
});

it('restores the same visible record offset after reflow instead of restoring old scrollTop', () => {
  const scroller = document.createElement('div');
  scroller.className = 'inbox-history-list';
  scroller.innerHTML = '<div data-inbox-email="reading"></div>';
  scroller.getBoundingClientRect = () => box(100, 500);
  let top = 88;
  const row = scroller.firstElementChild as HTMLElement;
  row.getBoundingClientRect = () => box(top, top + 300);
  const remember = vi.fn();
  const restore = captureInboxLayoutAnchor(scroller, 'data-inbox-email', remember);
  top = 148;
  scroller.scrollTop = 200;
  restore();
  expect(scroller.scrollTop).toBe(260);
  expect(remember).toHaveBeenLastCalledWith('reading', -12);
});

it('keeps the last visible anchor across an automatic breakpoint resize', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div');
  document.body.append(host);
  const scroller = document.createElement('div');
  scroller.className = 'inbox-history-list';
  host.append(scroller);
  scroller.innerHTML = '<div data-inbox-email="reading"></div>';
  scroller.getBoundingClientRect = () => ({ ...box(100, 500), width });
  let width = 400,
    top = 88,
    resize: (() => void) | undefined;
  Object.defineProperty(scroller, 'clientWidth', { get: () => width });
  (scroller.firstElementChild as HTMLElement).getBoundingClientRect = () =>
    box(top - scroller.scrollTop, top - scroller.scrollTop + 300);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const root = createRoot(document.createElement('div'));
  const stop = vi.fn(),
    remember = vi.fn();
  const layout = {
    dismissReply: null,
    adapters: new Set<() => () => void>(),
    preserve: (change: () => void) => change(),
  };
  function Adapter() {
    useInboxLayoutAnchor(scroller, 'data-inbox-email', remember, { current: stop });
    return null;
  }
  try {
    act(() =>
      root.render(React.createElement(ReaderLayoutContext.Provider, { value: layout }, React.createElement(Adapter))),
    );
    width = 800;
    top = 148;
    act(() => resize?.());
    expect(scroller.scrollTop).toBe(60);
    expect(stop).toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('asks the mounted history owner to place a semantic anchor that left its rendered window', () => {
  const scroller = document.createElement('div');
  scroller.className = 'inbox-history-list';
  scroller.innerHTML = '<div data-inbox-email="reading"></div>';
  scroller.getBoundingClientRect = () => box(100, 500);
  (scroller.firstElementChild as HTMLElement).getBoundingClientRect = () => box(88, 220);
  const locate = vi.fn();
  const restore = captureInboxLayoutAnchor(scroller, 'data-inbox-email', vi.fn(), locate);
  scroller.innerHTML = '';
  restore();
  expect(locate).toHaveBeenCalledWith('reading', -12);
});

it('does not stop initial target placement when only a scrollbar reduces clientWidth', () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const scroller = document.createElement('div');
  scroller.className = 'inbox-history-list';
  scroller.innerHTML = '<div data-inbox-email="reading"></div>';
  scroller.getBoundingClientRect = () => ({ ...box(100, 500), width: 400 });
  (scroller.firstElementChild as HTMLElement).getBoundingClientRect = () => box(88, 220);
  let width = 400,
    resize: (() => void) | undefined;
  Object.defineProperty(scroller, 'clientWidth', { get: () => width });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  const root = createRoot(document.createElement('div')),
    stop = vi.fn();
  const layout = {
    dismissReply: null,
    adapters: new Set<() => () => void>(),
    preserve: (change: () => void) => change(),
  };
  function Adapter() {
    useInboxLayoutAnchor(scroller, 'data-inbox-email', vi.fn(), { current: stop });
    return null;
  }
  try {
    act(() =>
      root.render(React.createElement(ReaderLayoutContext.Provider, { value: layout }, React.createElement(Adapter))),
    );
    width = 385;
    act(() => resize?.());
    expect(stop).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
