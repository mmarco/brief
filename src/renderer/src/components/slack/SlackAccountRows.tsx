/**
 * What a Slack workspace says about itself and the actions each state allows
 * (add-slack-source). Settings' Slack page renders them
 * (components/settings/BrandPage.tsx). Pure, for tests.
 *
 * Main reuses the shared row states (resume.md departure 6): a lost session
 * is `reconnect-needed` ("Sign in again"), a pause by Slack's rate limit is
 * `interrupted` with `slack.pausedUntil` and the pause in `message`.
 */
import type { ConnectorState } from '../../../../shared/web/types.js';
import { BROWSER_CHECK_AGAIN_LABEL } from '../../../../shared/web/browserSession.js';

type Account = NonNullable<ConnectorState['accounts']>[number];
export type SlackAccountAction = 'cancel' | 'sign-in' | 'conversations' | 'check-again' | 'disconnect' | 'delete';

export const SLACK_ACCOUNT_STATE: Partial<Record<Account['state'], string>> = {
  connected: 'Signed in',
  importing: 'Importing now…',
  interrupted: 'Paused by Slack',
  'reconnect-needed': 'Sign in again needed',
  'disconnected-retained': 'Disconnected; imported messages kept',
  'cleanup-pending': 'Deleting imported messages…',
};

export const SLACK_ACTION_LABEL: Record<SlackAccountAction, string> = {
  cancel: 'Cancel',
  'sign-in': 'Sign in again',
  conversations: 'Choose conversations…',
  'check-again': BROWSER_CHECK_AGAIN_LABEL,
  disconnect: 'Disconnect…',
  delete: 'Delete imported messages',
};

/** Shown on every workspace; its one owner is the shared Slack module. */
export { SLACK_DELETIONS_NOTE } from '../../../../shared/web/slack.js';
export const SLACK_FILES_NOTE =
  'Files smaller than 25 MB download on their own. Select Download for larger files or files with unknown size.';

/** The actions one workspace allows, in button order. Pure, for tests. */
export function slackAccountActions(account: Pick<Account, 'id' | 'state' | 'count'>): SlackAccountAction[] {
  switch (account.state) {
    case 'importing':
      return ['conversations', 'cancel', 'disconnect'];
    case 'connected':
    case 'interrupted':
      return ['conversations', 'disconnect'];
    case 'reconnect-needed':
      return ['sign-in', 'conversations', 'disconnect'];
    // The browser session (add-browser-session-sources D7): a sign-in repairs a lost session, not a changed web app.
    case 'sign-in-needed':
    case 'sign-in-again':
      return ['sign-in', 'disconnect'];
    // Check again reads the page once more: the workspace returns to connected when the page parses again.
    case 'needs-update':
      return ['check-again', 'disconnect'];
    case 'disconnected-retained':
      return account.count > 0 ? ['sign-in', 'delete'] : ['sign-in'];
    default:
      return [];
  }
}

/** A file size the way the Free up space line and its confirmation say it. */
export function sizeLabel(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2).toLocaleString()} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024).toLocaleString()} KB`;
  return `${bytes.toLocaleString()} bytes`;
}

/** The Free up space line, only when main suggests it (100 MB or more, D120). */
export function reclaimLine(reclaim: NonNullable<Account['slack']>['reclaim']): string | null {
  if (!reclaim?.suggest || reclaim.files <= 0) return null;
  return `${sizeLabel(reclaim.bytes)} in ${reclaim.files.toLocaleString()} ${reclaim.files === 1 ? 'file' : 'files'} older than 3 months, not opened in Brief for 30 days.`;
}

/** The confirmation's sentence: exactly what goes and what stays. */
export function freeSpaceQuestion(reclaim: { files: number; bytes: number }, workspace: string): string {
  return `Delete the copies of ${reclaim.files.toLocaleString()} ${reclaim.files === 1 ? 'file' : 'files'} (${sizeLabel(reclaim.bytes)}) from ${workspace}? Their messages stay in Brief. Choose Download on a message to get its file again.`;
}
