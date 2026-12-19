/**
 * Browser-session requests (add-browser-session-sources): the upgrade notice, Settings' record that it showed, and
 * Repair sign-ins. The owners are in src/main/browser-session/; this file is their one IPC surface.
 */
import type {
  BrowserCheckOutcome,
  BrowserProvider,
  BrowserSignedInChoice,
  BrowserSignInProgress,
  BrowserUpgradeNotice,
} from '../../shared/web/browserSession.js';
import type { BrowserRepairOwner } from '../browser-session/repairIpc.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type BrowserSessionRequest = keyof ReturnType<typeof createBrowserSessionIpc>;

export interface BrowserSessionIpcDeps {
  upgradeNotice(): BrowserUpgradeNotice | null;
  /** Settings showed the upgrade notice. Only this starts the removal of earlier local Apple data (D9 step 5). */
  upgradeNoticeShown(): void;
  /** Repair sign-ins (D17): the candidates, and the start that only the user's action calls. */
  repair: Pick<BrowserRepairOwner, 'candidates' | 'start'>;
  /** The signed-in sessions that a Connect did not bind (D3), and Not now on them. */
  signedInChoices(): BrowserSignedInChoice[];
  dismissSignedInChoice(provider: BrowserProvider): void;
  /** Check again (D7): the identity read of a source's account that needs an update. */
  checkAccount(source: string, accountId: string): Promise<BrowserCheckOutcome>;
  /** The current sign-in progress of every provider (clarify-source-connection-settings D1). */
  signInProgress(): readonly BrowserSignInProgress[];
  cancelSignIn(attemptId: number): boolean;
}

export function createBrowserSessionIpc(deps: BrowserSessionIpcDeps) {
  return {
    browserUpgradeNotice: () => deps.upgradeNotice(),
    browserUpgradeNoticeShown: () => deps.upgradeNoticeShown(),
    browserRepairCandidates: () => deps.repair.candidates(),
    browserRepairStart: (_event, requestId) => deps.repair.start(requestId),
    checkBrowserAccount: (_event, source, accountId) => deps.checkAccount(source, accountId),
    browserSignedInChoices: () => deps.signedInChoices(),
    dismissBrowserSignedInChoice: (_event, provider) => deps.dismissSignedInChoice(provider),
    browserSignInProgress: () => deps.signInProgress(),
    browserSignInCancel: (_event, attemptId) => deps.cancelSignIn(attemptId),
  } satisfies DomainHandlers;
}
