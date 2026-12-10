/**
 * Slack's own status text (add-slack-source). Never Slack's text, never a token. A failed import sets no text here: the
 * row reads the sync status and the failure catalog (make-source-imports-resilient D10, D11).
 */

export const SLACK_SESSION_LOST =
  'Slack ended Brief’s session. Sign in again to keep importing; your messages are kept.';
export const SLACK_NEEDS_SELECTION = 'Choose which conversations to import.';

export function slackPausedMessage(until: number): string {
  return `Paused by Slack until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`;
}
