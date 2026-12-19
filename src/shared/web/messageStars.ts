/**
 * Exact-message stars (complete-uat-ws03-chat-threads-stars D4–D6): one held mail or chat message starred in Brief,
 * distinct from conversation favorites and Brief conversation stars. The row's owner is src/db/stars/messageStars.ts;
 * main owns writes and provider dispatch (src/main/stars/messageStarSync.ts); the reader owns reads (starReads).
 */
import type { StarOrigin } from './inboxConversationRef';
import type { InspectionItem } from './sourceInspection';

/** The sources whose messages take an exact-message star: Inbox's mail and chat sources. */
export const STAR_SOURCES = ['gmail', 'apple-mail', 'outlook-mail', 'slack', 'whatsapp', 'imessage', 'teams'] as const;
export type StarSource = (typeof STAR_SOURCES)[number];
export const isStarSource = (source: string): source is StarSource =>
  (STAR_SOURCES as readonly string[]).includes(source);

/**
 * A row's state: `local` (Only in Brief, or a record retained Deleted at source), `saving` (a provider write may be in
 * flight), `synced` (the provider confirmed the newest choice) or `not-synced` (a fixed failure code; Retry sends it).
 */
export type StarSync = 'local' | 'saving' | 'synced' | 'not-synced';
export const STAR_SYNCS = ['local', 'saving', 'synced', 'not-synced'] as const satisfies readonly StarSync[];
/** Why a supported star is not synced (`message_stars.failure`, a fixed set; never message text). */
export type StarFailure = 'consent' | 'gone' | 'network' | 'refused' | 'interrupted' | 'removing';
export const STAR_FAILURES = [
  'consent',
  'gone',
  'network',
  'refused',
  'interrupted',
  'removing',
] as const satisfies readonly StarFailure[];

/**
 * One message's star as the Star control shows it. `sync: 'provider'` means Brief holds no row: the source's own
 * acquired star decides `starred` (Gmail's STARRED label, Outlook's flag, Apple Mail's flag, a WhatsApp starred
 * message), and every other source is unstarred. `providerOrigin` is the source's own acquired message star (null when
 * the source has none). The Star names it in its status; it is never a second mark (unify-inbox-stars D6).
 */
export interface MessageStarState {
  recordId: string;
  /** Owning Google account for a Gmail permission-recovery link, read from the stored source account. */
  accountKey?: string;
  starred: boolean;
  sync: StarSync | 'provider';
  failure: StarFailure | null;
  providerOrigin: StarOrigin | null;
}

/** The most record ids one `messageStarStates` read answers, and the most messages one Starred page holds. */
export const MESSAGE_STAR_BATCH = 50;

/** One starred message of a Starred conversation: its Inbox row item (sender, time, excerpt) and its star. */
export interface StarredMessageRow {
  item: InspectionItem;
  state: MessageStarState;
}
export interface StarredMessagesPage {
  items: StarredMessageRow[];
  nextCursor: string | null;
}

/**
 * Allow star sync (message-stars "Star sync is allowed per account"): the account's provider consent for star writes,
 * asked from a Not synced star (by its record) or from Settings (by its account).
 */
export type StarSyncConsentTarget = { recordId: string } | { accountId: string };
export interface StarSyncConsentResult {
  allowed: boolean;
  /** Another sign-in holds the provider's consent; nothing was asked. */
  busy?: true;
  needsAdminApproval?: true;
}
/** What Allow star sync's answer says; null when star sync is now allowed. `address` names the account when known. */
export function starSyncNotice(result: StarSyncConsentResult | null, address?: string | null): string | null {
  if (result?.allowed) return null;
  if (result?.busy) return 'Another sign-in is in progress. Try again when it finishes.';
  const who = address ?? 'this account';
  if (result?.needsAdminApproval) return `An administrator must approve star sync for ${who}.`;
  return `Star sync is not allowed for ${who}.`;
}
