import { useSyncExternalStore } from 'react';
import { inboxReadBounds } from '../../../shared/web/inboxDateRange';

// A single clock for all readers. Resume and time zone changes can precede the midnight timer.
const listeners = new Set<() => void>();
let timer: number;
function snapshot(): number {
  return inboxReadBounds(Date.now()).before - 1;
}
function tick(): void {
  window.clearTimeout(timer);
  timer = window.setTimeout(tick, Math.max(1, Math.min(60_000, snapshot() + 1 - Date.now())));
  for (const notify of listeners) notify();
}
function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  if (listeners.size === 1) {
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    tick();
  }
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.clearTimeout(timer);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    }
  };
}
export function useReadDay(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
