import { useSyncExternalStore } from 'react';

export type Appearance = 'light' | 'dark' | 'system';
const STORAGE_KEY = 'brief.appearance';
const CHANGE_EVENT = 'brief:appearance-change';
let sessionAppearance: Appearance = 'light';

function valid(value: string | null): value is Appearance {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readAppearance(): Appearance {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (valid(stored)) return stored;
  } catch {
    /* Keep the session choice when storage is unavailable. */
  }
  return sessionAppearance;
}

function subscribeAppearance(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function systemDark(): boolean {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

function subscribeSystem(onChange: () => void): () => void {
  const query = window.matchMedia?.('(prefers-color-scheme: dark)');
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribeAppearance, readAppearance, () => 'light');
}

export function useResolvedTheme(): 'light' | 'dark' {
  const appearance = useAppearance();
  const prefersDark = useSyncExternalStore(subscribeSystem, systemDark, () => false);
  return appearance === 'system' ? (prefersDark ? 'dark' : 'light') : appearance;
}

export function setAppearance(appearance: Appearance): void {
  sessionAppearance = appearance;
  try {
    window.localStorage.setItem(STORAGE_KEY, appearance);
  } catch {
    /* Session choice still works. */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}
