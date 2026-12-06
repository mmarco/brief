import type { LevelSource } from '../contactManagement';

export type AttentionLevel = 'always' | 'priorities' | 'never';
export type MessageAttentionType = 'direct' | 'mentions' | 'replies' | 'group' | 'cc' | 'broadcasts';
/** Prioritized sections: Needs your attention, Caught up and Muted by rule. */
export type AttentionBucket = 'attention' | 'caught-up' | 'muted';
/**
 * A featured message's place (add-inbox-priorities D6): one of the three sections, or `done` for a message that a Done
 * mark covers and that would wait without it. A `done` message is in no section; no list or section count holds it.
 */
export type AttentionPlacement = AttentionBucket | 'done';
export interface AttentionReason {
  label: string;
  level: AttentionLevel;
  type: MessageAttentionType | 'sender' | 'conversation' | 'message-star' | 'priority';
  /** The sender reason's provenance, when one Contact holds the sender; the Why sentence names it. */
  source?: LevelSource;
  /** The sender reason only: true when more than one Contact holds the sender (a shared sender). */
  shared?: true;
  /**
   * The conversation reason only: true for the user's explicit conversation rule, false for a source or local
   * conversation star (Always) or a source mute (Never).
   */
  explicit?: boolean;
  /** The priority reason only: the id of the active priority that the message matches. */
  priorityId?: string;
}
/**
 * The one fact that decided a row's section (decidingReason in ../attention). `not-incoming`: a Caught up message
 * that is not incoming (the user's own), so it never waits. `priority`: the message waits only by its match with an
 * active priority (add-inbox-priorities D6).
 */
export type AttentionDeciding =
  | { kind: 'conversation-rule' | 'star' | 'sender' | 'message-type' | 'priority'; reason: AttentionReason }
  | { kind: 'replied' | 'done' | 'priorities' | 'not-incoming' };
/** A priority that a message matches (an answer at or above PRIORITY_MATCH_THRESHOLD while matching is on). */
export interface RecordAttentionPriority {
  id: string;
  text: string;
  /** The priority has a Today mark. */
  today: boolean;
  /** The priority is active (it has a group position), so the match can make the message wait. */
  active: boolean;
}
export interface RecordAttention {
  bucket: AttentionPlacement;
  reasons: AttentionReason[];
  deciding: AttentionDeciding;
  /**
   * The sender's holder Contacts in name order, then id (more than one: a shared sender), and the first one's name;
   * null with no holder.
   */
  sender: { contactIds: string[]; name: string } | null;
  incomplete: boolean;
  nextChangeAt?: number | null;
  /**
   * Every priority that the message matches while matching is on: active ones in group order, then the others by
   * quadrant and rank. Empty when matching is off or nothing matches.
   */
  priorities: RecordAttentionPriority[];
}
