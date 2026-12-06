/**
 * Gmail compose (add-gmail-compose): the values, types and address parser the
 * main compose service and the composer share. Renderer-safe: imports nothing.
 */

/** Autosave after this long without an edit. */
export const COMPOSE_SAVE_DEBOUNCE_MS = 2_000;
/** Send waits this long, showing Undo, before `drafts send`. */
export const UNDO_SEND_MS = 5_000;
/** A save answered 429 is retried after these delays; a send never is. */
export const SAVE_RETRY_DELAYS_MS = [2_000, 4_000, 8_000] as const;
/** R45: a session main ended by close can be resumed for this long; the reader's composer store keeps its entry as long (R53). */
export const COMPOSE_RESUME_WINDOW_MS = 10 * 60_000;
/**
 * D10: an account with a live composer holds its Gmail acquisition for this long per lease; main renews the lease while
 * the composer is in use, and a lease no longer renewed lapses by itself.
 */
export const COMPOSE_HOLD_LEASE_MS = 60_000;
/** D10: main renews a held account's lease this often. */
export const COMPOSE_HOLD_RENEW_MS = 20_000;
/** D10: a live composer with no open, save or send for this long (and nothing in flight) no longer holds. */
export const COMPOSE_HOLD_IDLE_MS = 10 * 60_000;
/** Gmail's limit on a message's attachments, in total. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export type ComposeErrorCode =
  | 'compose-not-allowed' // credential lacks gmail.compose, or Gmail answered 403
  | 'draft-gone' // Gmail no longer has the draft (404)
  | 'rate-limited' // 429 after the allowed retries
  | 'helper-unavailable' // gog missing, crashed or unparseable
  | 'send-outcome-unknown' // send and the follow-up drafts get both failed
  | 'reconnect-needed' // invalid_grant
  | 'attachments-too-large'
  | 'invalid-address'
  | 'account-removed' // the account was disconnected or its generation changed
  | 'subject-required' // a New message cannot be saved or sent with a blank subject
  | 'body-required' // gog refuses a draft (create/update/reply) with a blank body
  | 'attachments-invalid'; // a path gog cannot carry (`\,`), or paths given to a forward

export type ComposeTarget =
  | { kind: 'reply' | 'reply-all' | 'forward'; recordId: string }
  | { kind: 'new'; accountId: string }
  | { kind: 'draft'; recordId: string }
  /** R45: re-open a session main ended by close, within a bounded window, keeping its Gmail draft. */
  | { kind: 'resume'; composeId: string };

/** Address fields are the text as typed; `parseAddressList` is the one parser. */
export interface ComposeFields {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
}
export interface ComposeAttachment {
  attachmentId: string;
  name: string;
  size: number;
  forwarded: boolean;
}
/** A pick's outcome: `refused` would pass 25 MB in all; `unreadable` could not be read (R32). */
export interface ComposeAttachmentPick {
  attachments: ComposeAttachment[];
  refused: number;
  unreadable: number;
}
/** Enable sending's outcome: `busy` when another Google sign-in was under way and nothing was asked (R35). */
export interface EnableSendingResult {
  allowed: boolean;
  busy?: true;
}
/**
 * The line Enable sending's answer leaves, in the compose-grant dialog and on the Settings entry alike (R64): none
 * after a grant, the busy line when another Google sign-in held the consent (R35: nothing was asked), else that sending
 * is not allowed. `null` is a request that failed.
 */
export function enableSendingNotice(result: EnableSendingResult | null, address: string): string | null {
  if (result?.allowed) return null;
  if (result?.busy) return 'Another Google sign-in is in progress. Try again when it finishes.';
  return `Sending is not allowed for ${address}.`;
}
export interface ComposeAccount {
  accountId: string;
  address: string;
}
export interface ComposeSession {
  composeId: string;
  accountId: string;
  from: string;
  target: ComposeTarget;
  fields: ComposeFields;
  attachments: ComposeAttachment[];
  /** The draft being edited held only an HTML body; saving from Brief keeps text only. */
  htmlOnlyDraft: boolean;
  /**
   * R54: main returned a session it already had (R41 Edit draft, R49 reply target, R45 resume) rather than creating
   * one. A caller that no longer wants the answer must not abandon a reused session: another composer may hold it.
   */
  reused: boolean;
}
export type ComposeState =
  | { state: 'saving' }
  /** `attachments`: the draft's set, after a save that made, changed or read it again (R29). */
  | { state: 'saved'; at: number; attachments?: ComposeAttachment[] }
  | { state: 'save-failed'; code: ComposeErrorCode }
  | { state: 'undo'; sendsAt: number }
  | { state: 'sending' }
  | { state: 'sent' }
  | { state: 'not-sent'; code: ComposeErrorCode }
  | { state: 'unknown' }
  | { state: 'draft-gone' }
  | { state: 'closed' };
export type ComposeStatus = { composeId: string } & ComposeState;

/**
 * One address: a local part and a dotted domain, no spaces, quotes, angle
 * brackets or second `@`. Each class excludes its neighbour's delimiter, so
 * the match is linear.
 */
export { parseAddressList } from './emailCompose';
/** `Name <address>` or `<address>`; the name may be quoted. No two quantifiers share characters. */

/** The entries of a field, split on commas, semicolons and newlines outside a quoted name. */

/** Splits on commas/semicolons/newlines, trims, accepts `Name <a@b.c>` and `a@b.c`. */
