/** Slack's renderer-safe shapes (add-slack-source): sign-in progress, its messages, and the channel picker. */

/** Why a sign-in failed. Never a token, cookie or URL. Cancellation is a state, not an error. */
export type SlackSignInError = 'already-signing-in' | 'verify-failed' | 'cleanup-pending';
/**
 * Sign-in progress (add-browser-session-sources D3): Settings opens the picker on `done` and says why on `failed`. A
 * result that binds no workspace is stated by the connect block from the sign-in progress
 * (clarify-source-connection-settings D2), not here.
 */
export interface SlackSignInEvent {
  state: 'opened' | 'verifying' | 'done' | 'failed' | 'cancelled';
  error?: SlackSignInError;
  /** On `done`: the workspace and the account Brief now holds. */
  workspace?: string;
  accountId?: string;
}

export const SLACK_SIGN_IN_MESSAGES: Record<SlackSignInError, string> = {
  'already-signing-in': 'A Slack sign-in is already open.',
  'verify-failed': 'Slack did not accept the sign-in. Try again.',
  'cleanup-pending':
    'This workspace’s earlier Disconnect or deletion has not finished yet. Retry it in Settings, then sign in again.',
};

/** The sentence of a failed sign-in. */
export function slackSignInFailure(event: SlackSignInEvent): string {
  return SLACK_SIGN_IN_MESSAGES[event.error ?? 'verify-failed'];
}

/**
 * Slack's built-in Slackbot user. The real catalog (client.userBoot, 2026-12-06) gives every DM an empty name, and
 * the DM with Slackbot the user `USLACKBOT`, which has no profile to name it. Brief names that DM itself.
 */
export const SLACKBOT_USER_ID = 'USLACKBOT';
export const SLACKBOT_NAME = 'Slackbot';

/** The label of a catalog conversation: its name, or `Slackbot` for the DM with Slackbot. */
export function slackConversationLabel(c: { kind: string; name: string; dmUserId: string | null }): string {
  return c.name || (c.kind === 'im' && c.dmUserId === SLACKBOT_USER_ID ? SLACKBOT_NAME : c.name);
}

/**
 * Said wherever Slack coverage is described (Settings, Content): Slack's
 * history reports no deletions, so no Slack record is ever deleted or marked
 * from a walk (design.md, Deletions). The one owner of this sentence.
 */
export const SLACK_DELETIONS_NOTE = 'Messages deleted in Slack stay in Brief: Slack does not report deletions.';

/**
 * Slack's error codes for a conversation it refuses (the helper's
 * `conversation_error`, fork brief-v0.2.3), in plain words. The one owner of
 * this copy; a code without words here is shown as Slack's own code.
 */
const SLACK_REFUSAL_WORDS: Readonly<Record<string, string>> = {
  restricted_action: 'a workspace setting does not allow it',
  team_access_not_granted: 'the workspace that owns it has not granted yours access',
  ekm_access_denied: 'your organization’s encryption keys block it',
  access_denied: 'access is denied',
  missing_scope: 'Brief’s session may not read it',
  is_archived: 'it is archived',
  not_allowed: 'it is not allowed',
};

/**
 * Brief's own failures of a conversation's walk (make-source-imports-resilient 9.2), in plain words: they share the
 * refusal columns, and a page never shows their code.
 */
const SLACK_FAILURE_WORDS: Readonly<Record<string, string>> = {
  'slack-conversation-unavailable': 'Slack did not answer for it',
  'slack-conversation-unreadable': 'Slack gave the same page of it again',
};

/**
 * Why Slack refuses a conversation, in plain words, always naming Slack's code: "a workspace setting does not allow it
 * (restricted_action)". A failure of Brief's own read is in plain words only.
 */
export function slackRefusalWords(code: string): string {
  const failure = SLACK_FAILURE_WORDS[code];
  if (failure) return failure;
  const words = SLACK_REFUSAL_WORDS[code];
  return words ? `${words} (${code})` : `Slack answered “${code}”`;
}

/**
 * Content's line for the conversations Slack refuses: who (at most a few, then
 * how many more), why in plain words, and that Brief keeps trying. Null when
 * Slack refuses none.
 */
export function slackRefusedLine(
  refused: { count: number; examples: ReadonlyArray<{ label: string; code: string }> } | undefined,
): string | null {
  if (!refused || refused.count === 0) return null;
  const named = refused.examples.map((r) => `${r.label}: ${slackRefusalWords(r.code)}`);
  const more = refused.count - refused.examples.length;
  const list = more > 0 ? `${named.join('; ')}; and ${more.toLocaleString()} more` : named.join('; ');
  return `Slack refuses ${refused.count === 1 ? '1 chosen conversation' : `${refused.count.toLocaleString()} chosen conversations`} (${list}). Brief tries again later, waiting longer each time; the other conversations keep importing.`;
}

/** One conversation in the channel picker (D118: the ranking never decides Inbox). */
export interface SlackPickerRow {
  conversationId: string;
  kind: 'channel' | 'private' | 'im' | 'mpim';
  name: string;
  starred: boolean;
  muted: boolean;
  archived: boolean;
  selected: boolean;
  /** Pre-checked when the user has not chosen yet: DMs, group DMs and starred channels. */
  suggested: boolean;
  sectionName: string | null;
  memberCount: number | null;
  fromMe: number;
  mentions: number;
  score: number;
}
/** A picker read: done (`ready`), running (`loading`), or not available (never read, or the last read failed). */
export type SlackPickerReadState = 'ready' | 'loading' | 'unavailable';
export interface SlackPicker {
  rows: SlackPickerRow[];
  /**
   * The workspace's channel list (D118). `unavailable` until a catalog read
   * succeeds: an unread catalog is never an empty workspace, and the picker
   * cannot be saved. `failedAt` is the last read's failure, while an earlier
   * list (read at `readAt`) still shows.
   */
  catalog: { state: SlackPickerReadState; readAt: number | null; failedAt: number | null };
  /** The ranking's suggestion search (the user's own messages and mentions), run only while the picker needs it. */
  suggestions: { state: SlackPickerReadState; readAt: number | null };
  windowDays: number;
}
