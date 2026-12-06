/**
 * First-run Setup's launch rule (self-contained-mac-install D6, first-run-setup spec). Main decides the first route
 * at boot: Setup on a Mac whose profile never recorded Setup and has no enabled or retained source account, or whose
 * first-run Setup is still in progress (so a relaunch mid-walk resumes it). A pending Setup the person opened from
 * Settings › Run setup follows the account rule like no Setup at all, so an upgraded profile with accounts opens the
 * Inbox. A finished or skipped Setup and every Windows launch open as before ('/inbox': the window's usual launch
 * location).
 */
import type { Preferences } from '../shared/web/types.js';

export function initialRoute(
  prefs: Pick<Preferences, 'setup'>,
  accounts: { enabledOrRetained: boolean },
  platform: string = process.platform,
): '/setup' | '/inbox' {
  if (platform !== 'darwin') return '/inbox';
  const status = prefs.setup?.status ?? null;
  if (status === 'finished' || status === 'skipped') return '/inbox';
  if (status === 'pending' && prefs.setup?.startedFrom !== 'settings') return '/setup';
  return accounts.enabledOrRetained ? '/inbox' : '/setup';
}
