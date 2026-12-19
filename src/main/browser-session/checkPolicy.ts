import type { BrowserAccountKey } from '../../shared/web/browserSession';

export function connectionCheckLimit(mode: 'startup' | 'manual' | 'idle'): number {
  return mode === 'idle' ? 1 : 6;
}

// Only Slack binds a workspace and user explicitly on its own page. Other adapters can share session selection.
export function checkConflict(a: BrowserAccountKey, b: BrowserAccountKey): boolean {
  return a.provider === b.provider && (a.provider !== 'slack' || a.accountKey === b.accountKey);
}
