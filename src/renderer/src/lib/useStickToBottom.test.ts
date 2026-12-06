// @vitest-environment jsdom
/** The chat thread's scroll (search-ask-together): open at the newest turn, follow until the user scrolls up, at any width. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import React, { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { atBottom, scrollerOf, useStickToBottom } from './useStickToBottom.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
let el: HTMLDivElement;
let height = 1000;
const size = (node: HTMLElement, scrollHeight: () => number, clientHeight: number): void => {
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: scrollHeight });
  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => clientHeight });
};
function Thread({ chat, text }: { chat: string; text: string }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useStickToBottom(ref, chat, text);
  return React.createElement(
    'div',
    {
      style: { overflowY: 'auto' },
      ref: (node: HTMLDivElement | null) => {
        (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
        if (node) {
          el = node;
          size(node, () => height, 400);
        }
      },
    },
    text,
  );
}
const render = (chat: string, text: string) => act(() => root.render(React.createElement(Thread, { chat, text })));
const scroll = (node: HTMLElement, top: number) =>
  act(() => {
    node.scrollTop = top;
    node.dispatchEvent(new Event('scroll'));
  });
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  height = 1000;
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('useStickToBottom', () => {
  it('opens at the newest turn and follows new text while at the bottom', () => {
    render('c1', 'a');
    expect(el.scrollTop).toBe(1000);
    height = 1400;
    render('c1', 'ab');
    expect(el.scrollTop).toBe(1400);
  });

  it('stops following once the user scrolls up, and resumes at the bottom or on another chat', () => {
    render('c1', 'a');
    scroll(el, 100);
    height = 1400;
    render('c1', 'ab');
    expect(el.scrollTop).toBe(100);
    scroll(el, 1000);
    height = 1800;
    render('c1', 'abc');
    expect(el.scrollTop).toBe(1800);
    scroll(el, 0);
    render('c2', 'x');
    expect(el.scrollTop).toBe(1800);
  });

  it('counts 48 px from the bottom as the bottom', () => {
    expect(atBottom({ scrollTop: 552, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(atBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
  });

  // Value: protects=Ask follows the newest turn at compact widths, where the pane scrolls instead of the thread; fails_when=the hook scrolls only the thread element; why_new=the other cases give the thread its own scroll; seam=none
  it('follows through the scrolling pane when the thread itself does not scroll, stopping at the question box', () => {
    const pane = document.createElement('div');
    pane.style.overflowY = 'auto';
    const thread = document.createElement('div');
    const box = document.createElement('form');
    pane.append(thread, box);
    container.append(pane);
    size(pane, () => 3000, 800);
    // The question box ends 2000 px into the pane's content (the rail follows below it).
    box.getBoundingClientRect = () => ({
      bottom: 2000 - pane.scrollTop,
      top: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    pane.getBoundingClientRect = () => ({
      top: 0,
      bottom: 800,
      left: 0,
      right: 0,
      width: 0,
      height: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    expect(scrollerOf(thread)).toBe(pane);
    function Pane({ text }: { text: string }): null {
      const ref = useRef<HTMLElement>(thread);
      useStickToBottom(ref, 'c1', text);
      return null;
    }
    act(() => root.render(React.createElement(Pane, { text: 'a' })));
    expect(pane.scrollTop).toBe(1200);
    scroll(pane, 300);
    act(() => root.render(React.createElement(Pane, { text: 'ab' })));
    expect(pane.scrollTop).toBe(300);
  });
});
