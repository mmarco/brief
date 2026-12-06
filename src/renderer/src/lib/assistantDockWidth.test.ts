// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DOCK_DEFAULT_WIDTH,
  DOCK_MAX_WIDTH,
  DOCK_MIN_WIDTH,
  clampDockWidth,
  dockWidthLimit,
  readDockWidth,
  resetDockWidthForTests,
  setDockWidth,
} from './assistantDockWidth';

const KEY = 'brief.assistant.dockWidth';
/** This jsdom run has no localStorage of its own; `failing` models a window whose storage is denied. */
let stored: Map<string, string>;
let failing: boolean;
const storage = {
  getItem: (key: string): string | null => stored.get(key) ?? null,
  setItem: (key: string, value: string): void => {
    if (failing) throw new Error('denied');
    stored.set(key, value);
  },
};
beforeEach(() => {
  stored = new Map();
  failing = false;
  Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  resetDockWidthForTests();
});
afterEach(() => vi.restoreAllMocks());

// Value: protects=the dock stays between 300 and 720 CSS pixels and at most 55 percent of the window (assistant-dock
// "The dock width is adjustable"); fails_when=a drag can hide the host page or shrink the dock below its controls;
// why_new=refine-dock-citations-and-inbox-controls 4.1
it('clamps a width to the limits of the window', () => {
  expect([DOCK_MIN_WIDTH, DOCK_DEFAULT_WIDTH, DOCK_MAX_WIDTH]).toEqual([300, 336, 720]);
  expect(clampDockWidth(100, 1440)).toBe(300);
  expect(clampDockWidth(456, 1440)).toBe(456);
  expect(clampDockWidth(456.6, 1440)).toBe(457);
  expect(clampDockWidth(2000, 1440)).toBe(720);
  // 55 percent of a 1000px window is below 720.
  expect(dockWidthLimit(1000)).toBe(550);
  expect(clampDockWidth(700, 1000)).toBe(550);
  // A very narrow window never puts the limit below the minimum.
  expect(dockWidthLimit(400)).toBe(300);
  expect(clampDockWidth(Number.NaN, 1440)).toBe(336);
});

it('opens at 336 until a width is chosen, then keeps the choice on this device', () => {
  expect(readDockWidth()).toBe(336);
  setDockWidth(480);
  expect(readDockWidth()).toBe(480);
  expect(window.localStorage.getItem(KEY)).toBe('480');
  // A new window reads the saved width.
  resetDockWidthForTests();
  expect(readDockWidth()).toBe(480);
});

it('ignores a saved value that is not a width', () => {
  for (const stored of ['wide', '', '-5', 'Infinity']) {
    window.localStorage.setItem(KEY, stored);
    resetDockWidthForTests();
    expect(readDockWidth()).toBe(336);
  }
  window.localStorage.setItem(KEY, '5000');
  resetDockWidthForTests();
  expect(readDockWidth()).toBe(720);
});

it('holds the width for the open window when it cannot be saved', () => {
  failing = true;
  setDockWidth(400);
  expect(readDockWidth()).toBe(400);
  expect(stored.has(KEY)).toBe(false);
});

it('tells its subscribers about a new width', () => {
  const heard = vi.fn();
  window.addEventListener('brief:assistant-dock-width-change', heard);
  setDockWidth(360);
  window.removeEventListener('brief:assistant-dock-width-change', heard);
  expect(heard).toHaveBeenCalledTimes(1);
});
