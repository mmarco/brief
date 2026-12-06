import type { PlatformId } from './platformCapabilities';
export type PlatformShortcut = 'search' | 'back' | 'forward' | 'ask';
const shortcuts = {
  darwin: { search: '⌘ K', back: '⌘←', forward: '⌘→', ask: '⌘↵' },
  win32: { search: 'Ctrl+K', back: 'Alt+Left', forward: 'Alt+Right', ask: 'Ctrl+Enter' },
} as const;
export function platformShortcutLabel(platform: PlatformId, key: PlatformShortcut): string {
  return shortcuts[platform][key];
}

export function platformRevealLabel(platform: PlatformId): string {
  return platform === 'win32' ? 'Show in File Explorer' : 'Reveal in Finder';
}
