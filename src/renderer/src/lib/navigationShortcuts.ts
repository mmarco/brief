import type { PlatformId } from '../../../shared/web/platformCapabilities';
/** The in-window history keys. Inner controls receive the bubbling event first. */
export function navigationShortcutDelta(event: KeyboardEvent, platform: PlatformId = 'darwin'): -1 | 1 | null {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    (platform === 'darwin' ? !event.metaKey || event.altKey : !event.altKey || event.metaKey) ||
    event.shiftKey ||
    event.ctrlKey
  )
    return null;

  const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : null;
  if (delta === null) return null;

  const target = event.target;
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  if (element?.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return null;

  if (hasKeyboardOverlay(event)) return null;

  return delta;
}

export function hasKeyboardOverlay(event: KeyboardEvent): boolean {
  const target = event.target;
  const element = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
  const document = element?.ownerDocument ?? (target instanceof Document ? target : globalThis.document);
  return Boolean(
    document.querySelector(
      '[role="dialog"]:not([hidden]):not([aria-hidden="true"]), ' +
        '[role="alertdialog"]:not([hidden]):not([aria-hidden="true"]), ' +
        '[role="menu"]:not([hidden]):not([aria-hidden="true"]), ' +
        '[data-brief-sheet="open"]:not([hidden]), .yarl__portal:not([hidden])',
    ),
  );
}
export function isSearchShortcut(event: KeyboardEvent, platform: PlatformId): boolean {
  return (
    !event.defaultPrevented &&
    !event.repeat &&
    !event.isComposing &&
    !event.altKey &&
    !event.shiftKey &&
    (platform === 'darwin' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    event.key.toLowerCase() === 'k' &&
    !hasKeyboardOverlay(event)
  );
}
