/**
 * Emoji reactions that the user sends or removes on a Slack or WhatsApp message (add-emoji-reactions-and-picker D1,
 * D2). Main and the renderer share these types. The renderer sends only a record ID, the emoji and the action: it
 * never names an account, a conversation, a native message key or a helper method.
 */

/** A standard emoji character, or a Slack name (`+1`, `shipit`, `+1::skin-tone-3`). */
export type ReactionEmoji = { char: string } | { slackName: string };
/** `dismiss` deletes a failed or not-confirmed request and sends nothing. */
export type ReactionAction = 'add' | 'remove' | 'dismiss';
/** What the renderer shows. The journal's `accepted` and `dispatching` both show as `pending`. */
export type ReactionRequestState = 'pending' | 'unconfirmed' | 'failed';
export type ReactionReason =
  | 'target-unavailable'
  | 'account-unavailable'
  | 'not-member'
  | 'archived'
  | 'reaction-limit'
  | 'unknown-emoji'
  | 'rate-limited'
  | 'helper-unavailable'
  | 'reactions-unsupported'
  | 'not-dispatched'
  | 'not-confirmed'
  /** Another request for this message (WhatsApp) or this message and emoji (Slack) is unresolved. */
  | 'request-pending'
  /** Dismiss names a request that is pending: only a failed or not-confirmed request can be dismissed. */
  | 'not-dismissable'
  /** The live test send guard (add-personal-test-profiles D12): a member of the conversation is not allowlisted. */
  | 'live-test-recipient-refused'
  /** The live test send guard: the allowlist is missing or invalid. */
  | 'live-test-allowlist-invalid';
/** What a reaction item carries while a request for it is unresolved or failed. */
export interface ReactionRequestMark {
  requestId: string;
  state: ReactionRequestState;
  /** What the request asks for. An unresolved remove shows as a pending removal, not as a pending add. */
  action: 'add' | 'remove';
  reason?: ReactionReason;
}
/**
 * A failed request of a record, with the emoji and action it asked for. A failed request can have no matching chip,
 * so the detail carries each one here for the failure line.
 */
export interface ReactionRequestNote extends ReactionRequestMark {
  /** The Slack name for Slack, the character for WhatsApp. */
  emoji: string;
}

/**
 * True for a pending or not-confirmed request that removes the user's own reaction. The user is then off the chip's
 * count when other people use that emoji, and a chip of 1 shows as a pending removal. A failed remove changes no count.
 */
export const isUnresolvedRemoval = (mark: ReactionRequestMark | undefined): boolean =>
  mark?.action === 'remove' && mark.state !== 'failed';

/** The emoji without U+FE0F (variation selector 16), so that `❤` and `❤️` compare as the same emoji. */
export const withoutVariationSelector = (text: string): string => text.replaceAll('\uFE0F', '');
/** Whether the user can react to a live record now, else why not. */
export type ReactionAvailability = { ok: true } | { ok: false; reason: ReactionReason };
export interface MessageReactionArgs {
  requestId: string;
  recordId: string;
  emoji: ReactionEmoji;
  action: ReactionAction;
}
export type MessageReactionResult = { ok: true } | { ok: false; reason: ReactionReason };
/** The payload of `onMessageReactionsChanged`: re-read this record's reactions. */
export interface MessageReactionsChange {
  recordId: string;
}
/**
 * The text that a message view shows for each reason (add-emoji-reactions-and-picker D6). A failure line reads
 * "<emoji> <text>" with Dismiss. Every view uses this one map.
 */
export const REACTION_REASON_TEXT: Readonly<Record<ReactionReason, string>> = {
  'target-unavailable': 'This message is not available.',
  'account-unavailable': 'This account cannot send now.',
  'not-member': 'You are not a member of this conversation.',
  archived: 'This conversation is archived.',
  'reaction-limit': 'This message cannot take more reactions.',
  'unknown-emoji': 'This emoji cannot be used here.',
  'rate-limited': 'Slack is busy. Try again in a moment.',
  'helper-unavailable': 'Reactions are not available now.',
  'reactions-unsupported': 'This version of the helper cannot send reactions.',
  'not-dispatched': 'The reaction was not sent.',
  'not-confirmed': 'Brief could not confirm the reaction.',
  'request-pending': 'Another reaction on this message is in progress.',
  'not-dismissable': 'This reaction is still in progress.',
  'live-test-recipient-refused': 'The live test guard refused this reaction: a member is not in the allowlist.',
  'live-test-allowlist-invalid': 'The live test guard refused this reaction: the allowlist is missing or invalid.',
};
