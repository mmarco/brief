/**
 * The Assistant dock's width (assistant-dock "The dock width is adjustable"). The user drags the dock's left border;
 * Brief keeps the width on this device, like the People list preference (navigationLayout.ts). The stored value is a
 * request: the CSS that draws the dock also caps it at 55 percent of the window, so a width saved in a large window
 * never hides the host page in a small one.
 */
import { useSyncExternalStore } from 'react';

export const DOCK_MIN_WIDTH = 300;
export const DOCK_DEFAULT_WIDTH = 336;
export const DOCK_MAX_WIDTH = 720;
/** The share of the window the dock may take; styles/assistant-dock.css uses the same share (55vw). */
const DOCK_MAX_SHARE = 0.55;
const KEY = 'brief.assistant.dockWidth';
const CHANGE_EVENT = 'brief:assistant-dock-width-change';
let session: number | null = null;

/** The widest dock a window of `windowWidth` CSS pixels allows; never below the minimum. */
export function dockWidthLimit(windowWidth: number): number {
  return Math.max(DOCK_MIN_WIDTH, Math.min(DOCK_MAX_WIDTH, Math.floor(windowWidth * DOCK_MAX_SHARE)));
}

/** A width inside the limits of the window, in whole CSS pixels; a value that is no number gives the default. */
export function clampDockWidth(width: number, windowWidth: number): number {
  if (!Number.isFinite(width)) return DOCK_DEFAULT_WIDTH;
  return Math.min(dockWidthLimit(windowWidth), Math.max(DOCK_MIN_WIDTH, Math.round(width)));
}

/** The chosen width, or the default. It is not capped by the current window: the drawn width is (see the CSS). */
export function readDockWidth(): number {
  if (session !== null) return session;
  try {
    const stored = window.localStorage.getItem(KEY);
    const width = stored === null || stored.trim() === '' ? Number.NaN : Number(stored);
    if (Number.isFinite(width) && width > 0)
      return Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, Math.round(width)));
  } catch {
    /* Use the default when storage is unavailable. */
  }
  return DOCK_DEFAULT_WIDTH;
}

/** Keep `width` for this window and, when storage allows, for the next launch. */
export function setDockWidth(width: number): void {
  session = Math.min(DOCK_MAX_WIDTH, Math.max(DOCK_MIN_WIDTH, Math.round(width)));
  try {
    window.localStorage.setItem(KEY, String(session));
  } catch {
    /* The window's choice still holds. */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

export function useDockWidth(): number {
  return useSyncExternalStore(subscribe, readDockWidth, () => DOCK_DEFAULT_WIDTH);
}

/** Tests only: forget this window's choice. */
export function resetDockWidthForTests(): void {
  session = null;
}
