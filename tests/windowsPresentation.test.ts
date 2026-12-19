// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { brandViews, settingsSection } from '../src/renderer/src/lib/settingsBrands';
import { navigationShortcutDelta, isSearchShortcut } from '../src/renderer/src/lib/navigationShortcuts';
import { platformShortcutLabel } from '../src/shared/web/platformPresentation';
import { platformCapabilities } from '../src/shared/web/platformCapabilities';
afterEach(() => document.body.replaceChildren());
function key(target: Element, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', {
    key: 'ArrowLeft',
    altKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}
it('Windows acquisition brands follow capabilities while the Mac catalog remains identical', () => {
  expect(brandViews([], 'win32').map((b) => b.id)).toEqual(['google', 'microsoft', 'whatsapp', 'slack', 'obsidian']);
  // The 8 earlier non-Apple kinds and Teams, which became a source kind in unify-teams-shared-surfaces.
  expect(platformCapabilities('win32').sources).toHaveLength(9);
  expect(platformCapabilities('win32').sources).toContain('teams');
  expect(brandViews([], 'darwin')).toEqual(brandViews([]));
  expect(brandViews([]).map((b) => b.id)).toEqual(['apple', 'google', 'microsoft', 'whatsapp', 'slack', 'obsidian']);
  expect(settingsSection('apple', 'win32')).toBe('general');
  expect(settingsSection('apple', 'darwin')).toBe('apple');
  for (const brand of ['google', 'microsoft', 'whatsapp', 'obsidian', 'slack'])
    expect(settingsSection(brand, 'win32')).toBe(brand);
});
it('uses one platform mapping for search and navigation labels', () => {
  expect(platformShortcutLabel('win32', 'search')).toBe('Ctrl+K');
  expect(platformShortcutLabel('win32', 'back')).toBe('Alt+Left');
  expect(platformShortcutLabel('win32', 'forward')).toBe('Alt+Right');
  expect(platformShortcutLabel('darwin', 'search')).toBe('⌘ K');
  expect(platformShortcutLabel('darwin', 'back')).toBe('⌘←');
  expect(platformShortcutLabel('darwin', 'forward')).toBe('⌘→');
  expect(platformShortcutLabel('win32', 'ask')).toBe('Ctrl+Enter');
});
it('accepts Windows Alt arrows and preserves control-arrow editing and Mac commands', () => {
  expect(navigationShortcutDelta(key(document.body), 'win32')).toBe(-1);
  expect(navigationShortcutDelta(key(document.body, { key: 'ArrowRight' }), 'win32')).toBe(1);
  for (const init of [
    { altKey: false, ctrlKey: true },
    { metaKey: true },
    { ctrlKey: true },
    { shiftKey: true },
    { repeat: true },
    { isComposing: true },
  ]) {
    expect(navigationShortcutDelta(key(document.body, init), 'win32')).toBeNull();
  }
  const consumed = key(document.body);
  consumed.preventDefault();
  expect(navigationShortcutDelta(consumed, 'win32')).toBeNull();
  expect(navigationShortcutDelta(key(document.body, { altKey: false, metaKey: true }), 'darwin')).toBe(-1);
  expect(navigationShortcutDelta(key(document.body), 'darwin')).toBeNull();
});
it.each(['input', 'textarea', 'select', 'textbox', 'contenteditable'])(
  'does not navigate from a Windows %s editor',
  (kind) => {
    const element = document.createElement(['textbox', 'contenteditable'].includes(kind) ? 'div' : kind);
    if (kind === 'textbox') element.setAttribute('role', 'textbox');
    if (kind === 'contenteditable') element.setAttribute('contenteditable', 'true');
    document.body.append(element);
    expect(navigationShortcutDelta(key(element), 'win32')).toBeNull();
  },
);
it.each(['dialog', 'alertdialog', 'menu', 'sheet', 'media'])('leaves the active %s owner alone', (kind) => {
  const overlay = document.createElement('div');
  if (kind === 'sheet') overlay.dataset.briefSheet = 'open';
  else if (kind === 'media') overlay.className = 'yarl__portal';
  else overlay.setAttribute('role', kind);
  document.body.append(overlay);
  expect(navigationShortcutDelta(key(document.body), 'win32')).toBeNull();
});
it('matches only the supported search modifier and respects IME, consumption and overlays', () => {
  expect(isSearchShortcut(key(document.body, { key: 'k', altKey: false, ctrlKey: true }), 'win32')).toBe(true);
  expect(isSearchShortcut(key(document.body, { key: 'K', altKey: false, metaKey: true }), 'darwin')).toBe(true);
  for (const init of [
    { metaKey: true },
    { altKey: true },
    { shiftKey: true },
    { repeat: true },
    { isComposing: true },
  ]) {
    expect(isSearchShortcut(key(document.body, { key: 'k', altKey: false, ctrlKey: true, ...init }), 'win32')).toBe(
      false,
    );
  }
  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  document.body.append(overlay);
  expect(isSearchShortcut(key(document.body, { key: 'k', altKey: false, ctrlKey: true }), 'win32')).toBe(false);
});
