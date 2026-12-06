// @vitest-environment jsdom
import React, { act, type MutableRefObject } from 'react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { VirtuosoHandle } from 'react-virtuoso';
import { HIGHLIGHT_MS, PIN_LIMIT_MS, USER_SCROLL_EVENTS, isUserScrollIntent, useTargetPin } from './useTargetPin';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root, scroller: HTMLDivElement;
const resizes: Array<() => void> = [];
const mutations: Array<() => void> = [];
const scrollToIndex = vi.fn();
const list = { current: { scrollToIndex } as unknown as VirtuosoHandle };
let highlighted: string | null = null;

function Harness(props: {
  restored?: boolean;
  stopRef?: MutableRefObject<(() => void) | null>;
  targetId?: string | null;
  topGap?: number;
}): null {
  highlighted = useTargetPin({
    list,
    scroller,
    index: 3,
    targetId: props.targetId === undefined ? 'm3' : props.targetId,
    restored: props.restored ?? false,
    ...(props.stopRef ? { stopRef: props.stopRef } : {}),
    ...(props.topGap ? { topGap: props.topGap } : {}),
  }).highlighted;
  return null;
}
const render = (props: Parameters<typeof Harness>[0] = {}) =>
  act(() => root.render(React.createElement(Harness, props)));
// One animation frame, then the settle window that follows each programmatic pin.
const frame = () => act(() => vi.advanceTimersByTime(20));
const settle = () => act(() => vi.advanceTimersByTime(300));
const resize = () => act(() => resizes.forEach((fire) => fire()));
const pinned = { index: 3, align: 'start', behavior: 'auto' };

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date'],
  });
  resizes.length = 0;
  mutations.length = 0;
  scrollToIndex.mockReset();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizes.push(callback);
      }
      observe() {}
      disconnect() {
        resizes.length = 0;
      }
    },
  );
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor(callback: () => void) {
        mutations.push(callback);
      }
      observe() {}
      disconnect() {
        mutations.length = 0;
      }
    },
  );
  host = document.createElement('div');
  scroller = document.createElement('div');
  host.append(scroller);
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Value: protects=a fresh opening keeps its target at the top while media and bodies change height
// (inbox-conversations "Opening context anchors an exact qualifying message"); fails_when=the target is
// positioned once at mount and a later resize leaves it out of view; why_new=improve-inbox-reply-composers 6.1;
// seam=fake VirtuosoHandle and stubbed ResizeObserver/MutationObserver
// Value: protects=room above an opened Inbox chat message for its floating toolbar (float-inbox-message-toolbar);
// fails_when=the pin puts the target flush with the top edge, where the history cuts the raised toolbar in half;
// seam=useTargetPin with a fake Virtuoso handle.
it('pins the target a gap below the top edge when asked', async () => {
  await render({ topGap: 20 });
  await frame();
  expect(scrollToIndex).toHaveBeenCalledWith({ index: 3, align: 'start', offset: -20, behavior: 'auto' });
});

it('re-pins after the scroller resizes', async () => {
  await render();
  await frame();
  expect(scrollToIndex).toHaveBeenCalledWith(pinned);
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).toHaveBeenCalledTimes(1);
  expect(scrollToIndex).toHaveBeenCalledWith(pinned);
  scrollToIndex.mockClear();
  await act(() => mutations.forEach((fire) => fire()));
  await frame();
  expect(scrollToIndex).toHaveBeenCalledWith(pinned);
});

it.each([
  ['wheel', () => new Event('wheel')],
  ['touchstart', () => new Event('touchstart')],
  ['touchmove', () => new Event('touchmove')],
  ['pointerdown', () => new Event('pointerdown')],
  ['PageDown', () => new KeyboardEvent('keydown', { key: 'PageDown' })],
  ['ArrowUp', () => new KeyboardEvent('keydown', { key: 'ArrowUp' })],
  ['End', () => new KeyboardEvent('keydown', { key: 'End' })],
  ['Space', () => new KeyboardEvent('keydown', { key: ' ' })],
  ['Tab', () => new KeyboardEvent('keydown', { key: 'Tab' })],
])('stops on wheel, touch, pointerdown and navigation keys: %s', async (_, event) => {
  await render();
  await frame();
  // A key that does not scroll keeps the pin.
  await act(() => scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' })));
  await resize();
  await frame();
  expect(scrollToIndex).toHaveBeenCalledTimes(2);
  await act(() => scroller.dispatchEvent(event()));
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).not.toHaveBeenCalled();
});

// Value: protects=a scroll-bar drag (no wheel, no key) during loading leaves the reading position where the user
// put it; fails_when=only wheel/touch/keys stop the pin, or the pin's own scrolls stop it; why_new=review focus 2;
// seam=scrollTop compared with the last programmatic position
it('stops pinning on a scroll it did not cause', async () => {
  let top = 0;
  Object.defineProperty(scroller, 'scrollTop', { configurable: true, get: () => top });
  scrollToIndex.mockImplementation(() => {
    top = 120;
  });
  await render();
  await frame();
  // The pin's own scroll, and a layout-driven scroll right after it, keep the pin.
  await act(() => scroller.dispatchEvent(new Event('scroll')));
  top = 160;
  await act(() => scroller.dispatchEvent(new Event('scroll')));
  await settle();
  await resize();
  await frame();
  expect(scrollToIndex).toHaveBeenCalledTimes(2);
  await settle();
  top = 480;
  await act(() => scroller.dispatchEvent(new Event('scroll')));
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).not.toHaveBeenCalled();
  expect(top).toBe(480);
});

it('stops after 5 seconds', async () => {
  await render();
  await frame();
  await act(() => vi.advanceTimersByTime(PIN_LIMIT_MS - 100));
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTime(100));
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).not.toHaveBeenCalled();
});

// Value: protects=the reader reply box stops the pin on its first edit (tasks 7 and 9 call stopRef.current());
// fails_when=stopRef is not set while pinning or does not stop it; why_new=improve-inbox-reply-composers 6.1;
// seam=stopRef
it('stopRef stops the pin', async () => {
  const stopRef: MutableRefObject<(() => void) | null> = { current: null };
  await render({ stopRef });
  await frame();
  expect(stopRef.current).toBeTypeOf('function');
  await act(() => stopRef.current!());
  expect(stopRef.current).toBeNull();
  scrollToIndex.mockClear();
  await resize();
  await frame();
  expect(scrollToIndex).not.toHaveBeenCalled();
});

// Value: protects=Back, Forward and cached sessions keep their saved position instead of the target;
// fails_when=a restored opening is pinned or highlighted; why_new=improve-inbox-reply-composers 6.1; seam=restored
it('does nothing for a restored opening', async () => {
  await render({ restored: true });
  await frame();
  await resize();
  await frame();
  expect(scrollToIndex).not.toHaveBeenCalled();
  expect(highlighted).toBeNull();
});

it('highlights the target for 2 seconds', async () => {
  await render();
  expect(highlighted).toBe('m3');
  await act(() => vi.advanceTimersByTime(HIGHLIGHT_MS - 1));
  expect(highlighted).toBe('m3');
  await act(() => vi.advanceTimersByTime(1));
  expect(highlighted).toBeNull();
  await render({ targetId: null });
  expect(highlighted).toBeNull();
});

// Value: protects=the restore loop and the pin stop on the same user input (review of task 6);
// fails_when=one loop keeps a stop list of its own; why_new=improve-inbox-reply-composers 7 review items;
// seam=exported event list and key filter
it('exports one user-input list and navigation-key filter', () => {
  expect([...USER_SCROLL_EVENTS]).toEqual(['wheel', 'touchstart', 'touchmove', 'pointerdown', 'keydown']);
  expect(isUserScrollIntent(new Event('wheel'))).toBe(true);
  expect(isUserScrollIntent(new KeyboardEvent('keydown', { key: 'PageDown' }))).toBe(true);
  expect(isUserScrollIntent(new KeyboardEvent('keydown', { key: 'Tab' }))).toBe(true);
  expect(isUserScrollIntent(new KeyboardEvent('keydown', { key: 'a' }))).toBe(false);
  expect(isUserScrollIntent(new KeyboardEvent('keydown', { key: 'Shift' }))).toBe(false);
});

// Value: protects=the highlight is fully gone, fade included, by HIGHLIGHT_MS, appears and disappears without
// animation under reduced motion, and no other row animates its background (inbox-conversations: "fades within 2
// seconds"); fails_when=the fade starts when the class is removed at 2 s, or every row carries a transition;
// why_new=review of task 6; seam=the reader stylesheet text
it('the highlight fades out within HIGHLIGHT_MS, on the flash only', () => {
  const css = readFileSync(join(__dirname, '../styles/inbox.css'), 'utf8');
  expect(css).not.toMatch(/:is\(\.inbox-chat-record, \.inbox-email[^{]*\{[^}]*transition/);
  const motion = css.slice(css.indexOf('@media (prefers-reduced-motion: no-preference)'));
  expect(motion).toMatch(
    new RegExp(`\\.reader-target--flash[^{]*\\{[^}]*animation:\\s*reader-target-flash ${HIGHLIGHT_MS}ms`),
  );
  const keyframes = css.slice(css.indexOf('@keyframes reader-target-flash'));
  expect(keyframes).toMatch(
    /^@keyframes reader-target-flash\s*\{[^]*?100%\s*\{\s*background-color:\s*var\(--brief-surface\)/,
  );
});
