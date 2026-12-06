/** Slack's own status text and failure mapping (add-slack-source). Never helper output, never a token. */
import { SLACK_PAUSE_MS } from '../../slackSourceDriver.js';
import { safeSyncError } from '../../sourceSyncErrors.js';

export const SLACK_SESSION_LOST =
  'Slack ended Brief’s session. Sign in again to keep importing; your messages are kept.';
export const SLACK_SIGNOUT_UNCONFIRMED =
  'Slack could not be reached to sign Brief out. The session may still be listed in your Slack account until it expires or you sign it out there.';
/**
 * Disconnect of a workspace whose saved session macOS secure storage would not open: Slack was never asked to sign
 * Brief out (there was no session to send), so the row says that, not that Slack could not be reached.
 */
export const SLACK_SIGNOUT_UNREADABLE =
  'macOS secure storage would not open Brief’s saved Slack session, so Brief could not sign it out. Brief’s copy is deleted; the session may still be listed in your Slack account until it expires or you sign it out there.';
/** D121: a pasted session (D116) is the user's own browser session, so Disconnect leaves it signed in. */
export const SLACK_SESSION_LEFT_SIGNED_IN =
  'This workspace was signed in with your browser’s session, so Brief left it signed in: Brief’s copy is deleted, and your browser’s Slack keeps working.';
export const SLACK_NEEDS_SELECTION = 'Choose which conversations to import.';
/** The credential file is there but macOS secure storage will not decrypt it (a re-signed bundle, a refused Keychain): Sign in again. */
export const SLACK_SESSION_UNREADABLE =
  'macOS secure storage would not open Brief’s saved Slack session. Sign in again to keep importing; your messages are kept.';

const MESSAGES: Record<string, string> = {
  'slack-invalid-auth': SLACK_SESSION_LOST,
  'slack-session-missing': SLACK_SESSION_LOST,
  'slack-session-unreadable': SLACK_SESSION_UNREADABLE,
  'slack-helper-missing': 'The Slack helper is missing from this copy of Brief, so it cannot import.',
  'slack-schema-drift': 'The Slack helper stored data in a format this Brief does not read. Update Brief.',
  'slack-offline': 'Slack could not be reached; Brief will try again.',
  'slack-rate-paused': `Slack asked Brief to slow down; Brief paused this workspace for ${Math.round(SLACK_PAUSE_MS / 60_000)} minutes.`,
};

/** A failed import's row text: a known code's sentence, else the safe code itself. */
export function slackFailure(err: unknown): string {
  const { code } = safeSyncError(err);
  return MESSAGES[code] ?? `Slack import failed (${code}).`;
}
export function slackPausedMessage(until: number): string {
  return `Paused by Slack until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
}
