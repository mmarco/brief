/** New windows start with the icon rail. Reloads keep the width for this window. Only the People list preference persists on this device. */
import { useSyncExternalStore } from 'react';

export interface NavigationLayout {
  collapsed: boolean;
  peopleOpen: boolean;
}

type Key = keyof NavigationLayout;
const RAIL_KEY = 'brief.navigation.collapsed';
const PEOPLE_KEY = 'brief.navigation.peopleOpen';
const DEFAULTS: NavigationLayout = { collapsed: true, peopleOpen: true };
const CHANGE_EVENT = 'brief:navigation-layout-change';
let session: Partial<NavigationLayout> = {};

function read(key: Key): boolean {
  const chosen = session[key];
  if (chosen !== undefined) return chosen;
  try {
    const stored =
      key === 'collapsed' ? window.sessionStorage.getItem(RAIL_KEY) : window.localStorage.getItem(PEOPLE_KEY);
    if (stored === 'true') return true;
    if (stored === 'false') return false;
  } catch {
    /* Use the default when storage is unavailable. */
  }
  return DEFAULTS[key];
}

function write(key: Key, value: boolean): void {
  session = { ...session, [key]: value };
  try {
    if (key === 'peopleOpen') window.localStorage.setItem(PEOPLE_KEY, String(value));
    else window.sessionStorage.setItem(RAIL_KEY, String(value));
  } catch {
    /* The window's choice still holds. */
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => window.removeEventListener(CHANGE_EVENT, onChange);
}

export function useNavigationLayout(): NavigationLayout {
  const collapsed = useSyncExternalStore(
    subscribe,
    () => read('collapsed'),
    () => DEFAULTS.collapsed,
  );
  const peopleOpen = useSyncExternalStore(
    subscribe,
    () => read('peopleOpen'),
    () => DEFAULTS.peopleOpen,
  );
  return { collapsed, peopleOpen };
}

export function setNavigationCollapsed(collapsed: boolean): void {
  write('collapsed', collapsed);
}

export function setPeopleOpen(open: boolean): void {
  write('peopleOpen', open);
}

/** Tests only: forget this window's choices. */
export function resetNavigationLayoutForTests(reload = false): void {
  session = {};
  if (!reload) window.sessionStorage.removeItem(RAIL_KEY);
}
