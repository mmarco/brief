/**
 * The one mapper from an account's browser state to what Settings shows (add-browser-session-sources D7, D17).
 * The same rule holds for every provider (microsoft-accounts "Each Microsoft source reports one connection state").
 */
import type { SyncErrorCategory } from '../sourceSyncErrors';
import type { BrowserAccountState } from '../../shared/web/browserSession';
import type { ConnectorAccountState } from '../../shared/web/types/settings';

export type BrowserAccountAction = 'reconnect' | 'import' | 'disconnect';

export interface BrowserAccountStatus {
  state: ConnectorAccountState;
  actions: readonly BrowserAccountAction[];
}

/** The browser state that a worker error moves a connected account to, or null for an error that does not. */
export function browserStateOfError(lastError: SyncErrorCategory | null): BrowserAccountState | null {
  return lastError === 'sign-in-needed' || lastError === 'needs-update' ? lastError : null;
}

/**
 * `connected` offers import. `sign-in-needed` and `sign-in-again` offer Reconnect for that account only, and no
 * import. `needs-update` offers no import and no Reconnect: a sign-in does not repair a changed web app. A worker
 * error of category `sign-in-needed` or `needs-update` moves a connected account to that state.
 */
export function browserAccountStatus(
  state: BrowserAccountState,
  lastError: SyncErrorCategory | null,
): BrowserAccountStatus {
  const effective = state === 'connected' ? (browserStateOfError(lastError) ?? state) : state;
  switch (effective) {
    case 'connected':
      return { state: 'connected', actions: ['import', 'disconnect'] };
    case 'sign-in-needed':
    case 'sign-in-again':
      return { state: effective, actions: ['reconnect', 'disconnect'] };
    case 'needs-update':
      return { state: 'needs-update', actions: ['disconnect'] };
  }
}
