/** Slack's renderer-safe shapes (add-slack-source): sign-in progress, its messages, and the channel picker. */

/** Sign-in progress for the open dialog. Never a token, cookie or URL. Cancellation is a state, not an error. */
export type SlackSignInError =
  | 'already-signing-in'
  | 'timed-out'
  | 'session-unreadable'
  | 'verify-failed'
  | 'wrong-account'
  | 'helper-missing'
  | 'encryption-unavailable'
  | 'offline'
  | 'cleanup-pending'
  | 'session-invalid'
  | 'handoff-refused'
  | 'browser-unavailable';
export interface SlackSignInEvent {
  signInId: string;
  state: 'opened' | 'verifying' | 'reading-catalog' | 'done' | 'failed' | 'cancelled';
  error?: SlackSignInError;
  /** On `wrong-account`: whom Sign in again expected (the row's workspace name and the user's email, else Slack user id). */
  expected?: { workspace: string; user: string };
  /** On `reading-catalog` and `done`: the workspace; on `done`, the account Brief now holds. */
  workspace?: string;
  accountId?: string;
  /** On `reading-catalog`: who signed in (Slack's user name), for "Signed in to {workspace}, as {user}". */
  user?: string;
  /**
   * On `reading-catalog` (show-import-progress D7): the catalog read so far, counts, phase and a reached date only.
   * Absent from an older helper, which reports none.
   */
  catalog?: import('./importProgress').CatalogProgress;
}

export const SLACK_SIGN_IN_MESSAGES: Record<SlackSignInError, string> = {
  'already-signing-in': 'A Slack sign-in is already open.',
  'timed-out': 'Sign-in took too long. Try again.',
  'session-unreadable':
    'Slack opened, but Brief could not read the session. Try the sign-in link from your browser instead.',
  'verify-failed': 'Slack did not accept the session. Try again.',
  'wrong-account': 'That is a different Slack account or workspace. Sign in as the account this row belongs to.',
  'helper-missing': 'The Slack helper is missing from this copy of Brief, so it cannot sign in.',
  'encryption-unavailable': 'macOS secure storage is unavailable, so Brief cannot keep the Slack session.',
  offline: 'Slack could not be reached. Check the network and try again.',
  'cleanup-pending':
    'This workspace’s earlier Disconnect or deletion has not finished yet. Retry it in Settings, then sign in again.',
  'session-invalid': 'That is not a Slack session token (xoxc-…) and d cookie. Copy both again from your browser.',
  'handoff-refused': "Slack didn't accept the sign-in from your browser. Try again, or use another option.",
  'browser-unavailable':
    "Signing in with your browser isn't available on this Mac. Use Brief's window or a session token instead.",
};

/**
 * A pasted session (D116, the supported fallback when the identity provider
 * refuses Brief's window): the `xoxc` token and the `d` cookie the user copies
 * from their own signed-in browser. The one owner of their shape: the IPC
 * contract bounds them, main normalizes and checks them again, the dialog
 * checks before it sends.
 */
export const SLACK_TOKEN_PATTERN = /^xoxc-[A-Za-z0-9-]{8,500}$/;
/** The `d` cookie's value, URL-encoded as the browser shows it or decoded. */
export const SLACK_COOKIE_PATTERN = /^[A-Za-z0-9%+/=._~-]{8,4000}$/;
/** The longest raw cookie text accepted before normalizing (it may carry `d=` and the rest of a Cookie header). */
export const SLACK_COOKIE_INPUT_MAX = 8000;

/** The cookie's value: a leading `d=` dropped, anything from the first `;` cut, whitespace trimmed. */
export function normalizeSlackCookie(raw: string): string {
  const cut = raw.trim().replace(/^d=/, '');
  const end = cut.indexOf(';');
  return (end < 0 ? cut : cut.slice(0, end)).trim();
}

/** The session ready to verify, or null when either part is not the expected shape. */
export function normalizeSlackSession(token: string, cookie: string): { token: string; cookie: string } | null {
  const t = token.trim(),
    c = normalizeSlackCookie(cookie);
  return SLACK_TOKEN_PATTERN.test(t) && SLACK_COOKIE_PATTERN.test(c) ? { token: t, cookie: c } : null;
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

/** Why Slack refuses a conversation, in plain words, always naming Slack's code: "a workspace setting does not allow it (restricted_action)". */
export function slackRefusalWords(code: string): string {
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
