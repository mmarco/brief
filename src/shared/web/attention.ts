/** Local attention preferences. Legacy Contact levels encode this same policy. */
import type { ContactLevel, LevelSource, ContactGroupsView } from './contactManagement';
import type { InboxSource, InboxAccountCount } from './types/sourceInspection';
import type {
  AttentionLevel,
  MessageAttentionType,
  AttentionBucket,
  AttentionPlacement,
  AttentionReason,
  AttentionDeciding,
} from './types/attention';
import type { StarOrigin, InboxConversationRef } from './inboxConversationRef';
export type {
  AttentionLevel,
  MessageAttentionType,
  AttentionBucket,
  AttentionPlacement,
  AttentionReason,
  AttentionDeciding,
  RecordAttention,
  RecordAttentionPriority,
} from './types/attention';

export const ATTENTION_LEVELS = ['always', 'priorities', 'never'] as const;
export const ATTENTION_LABELS: Record<AttentionLevel, string> = {
  always: 'Always',
  priorities: 'By priority',
  never: 'Never',
};
const LEGACY: Record<AttentionLevel, ContactLevel> = { always: 'forward', priorities: 'usual', never: 'quiet' };
const CANONICAL: Record<ContactLevel, AttentionLevel> = { forward: 'always', usual: 'priorities', quiet: 'never' };
export const attentionOfLevel = (level: ContactLevel): AttentionLevel => CANONICAL[level];
export const levelOfAttention = (attention: AttentionLevel): ContactLevel => LEGACY[attention];
export const attentionStrength = (level: AttentionLevel): number =>
  ATTENTION_LEVELS.length - ATTENTION_LEVELS.indexOf(level);

export interface ContactAttention {
  level: AttentionLevel;
  explicit: boolean;
  source: LevelSource;
  /** The chain without the personal override: what Reset would give. Equal to level and source when not explicit. */
  inherited: { level: AttentionLevel; source: LevelSource };
}

export type FactCapability = 'known' | 'unknown' | 'unsupported';
export interface PreferenceCapabilities {
  messageStar: FactCapability;
  conversationStar: FactCapability;
  mute: FactCapability;
}
export interface SourceAttentionFacts {
  source: InboxSource;
  accountId: string;
  nativeTarget: string;
  identityKind: 'native' | 'record';
  messageStar: boolean | null;
  conversationStar: boolean | null;
  muteActive: boolean | null;
  capabilities: PreferenceCapabilities;
  origins: StarOrigin[];
  nextChangeAt: number | null;
}
export interface ConversationAttentionInput {
  source: InboxSource;
  accountId: string;
  nativeTarget: string;
  identityKind: 'native' | 'record';
  override: AttentionLevel | null;
  sourceMute: boolean | null;
  sourceStar: boolean | null;
  localStar: boolean;
  capabilities: PreferenceCapabilities;
  nextChangeAt: number | null;
}
export interface ConversationAttention {
  level: AttentionLevel | null;
  origin: 'explicit' | 'source-mute' | 'source-star' | 'local-star' | 'none';
  capability: FactCapability;
  nextChangeAt: number | null;
}
export interface AttentionConversationRow {
  conversation: InboxConversationRef;
  label: string;
  origin: 'catalog' | 'held';
  attention: ConversationAttention;
  capabilities: PreferenceCapabilities;
  messageCount: number;
  incomplete: boolean;
  membersOrigin: 'native' | 'held';
  membersComplete: boolean;
  memberCount: number | null;
}
export interface AttentionConversationPage {
  rows: AttentionConversationRow[];
  nextCursor: string | null;
  generation: string;
  incomplete: boolean;
}
export interface AttentionConversationMembersPage {
  rows: Array<{ id: string; label: string; origin: 'native' | 'held' }>;
  nextCursor: string | null;
  generation: string;
  /** Only a source roster with a native completeness witness can be complete. */
  complete: boolean;
}
export const MESSAGE_ATTENTION_TYPES = ['direct', 'mentions', 'replies', 'group', 'cc', 'broadcasts'] as const;
export const MESSAGE_ATTENTION_LABELS: Record<MessageAttentionType, string> = {
  direct: 'Direct messages',
  mentions: 'Mentions of you',
  replies: 'Replies in your threads',
  group: 'Group conversations',
  cc: 'Cc on email',
  broadcasts: 'Broadcasts',
};
export const MESSAGE_ATTENTION_DEFAULTS: Record<MessageAttentionType, AttentionLevel> = {
  direct: 'always',
  mentions: 'always',
  replies: 'priorities',
  group: 'priorities',
  cc: 'never',
  broadcasts: 'never',
};
/** The sources whose per-source rule each fact takes (migration 072's CHECK matches): every mail fact for all three mail sources. */
export const MESSAGE_ATTENTION_SOURCES: Record<MessageAttentionType, readonly InboxSource[]> = {
  direct: ['gmail', 'apple-mail', 'outlook-mail', 'slack', 'imessage', 'whatsapp'],
  group: ['gmail', 'apple-mail', 'outlook-mail', 'slack', 'imessage', 'whatsapp'],
  mentions: ['slack'],
  replies: ['gmail', 'apple-mail', 'outlook-mail', 'slack'],
  cc: ['gmail', 'apple-mail', 'outlook-mail'],
  broadcasts: ['gmail', 'apple-mail', 'outlook-mail', 'slack'],
};
export const supportsMessageAttention = (type: MessageAttentionType, source: InboxSource): boolean =>
  MESSAGE_ATTENTION_SOURCES[type].includes(source);
export interface MessageAttentionRule {
  type: MessageAttentionType;
  level: AttentionLevel;
  overrides: Partial<Record<InboxSource, AttentionLevel>>;
}
export interface AttentionPolicy {
  revision: number;
  messages: MessageAttentionRule[];
}
export interface AttentionGroupRow {
  id: string;
  name: string;
  level: AttentionLevel;
  count: number;
  exceptions: number;
  origin?: 'local' | 'imported';
  scopeName?: string;
  source?: 'apple-contacts' | 'google-contacts';
  accountKey?: string;
  readOnly?: true;
  memberTotal?: number | null;
  unresolvedCount?: number;
  incomplete?: boolean;
}
export interface AttentionGroupsView {
  view: ContactGroupsView;
  rows: AttentionGroupRow[];
  nextCursor?: string | null;
  /** First page only: how many visible Contacts have each effective level (the board's column counts). */
  levelTotals?: Record<AttentionLevel, number>;
}
/** One source that applies to a Contact's level; `decides` marks the one the Contact follows. */
export interface AttentionSourceRow {
  source: LevelSource;
  level: AttentionLevel;
  decides: boolean;
}
/**
 * The sources behind one Contact's level, in precedence order: the personal choice, the Unknown default, Favorites,
 * each Group (most attentive first), then Everyone else or Services only when nothing else applies.
 */
export interface AttentionSources {
  contactId: string;
  level: AttentionLevel;
  /** The level without the personal choice. Equal to `level` when there is none. */
  afterReset: AttentionLevel;
  rows: AttentionSourceRow[];
  /** Which rule decided, when two or more rows show. */
  rule: 'personal' | 'unknown' | 'favorites' | 'group' | null;
}
/** One held incoming message in the Attention rules preview. */
export interface AttentionPreviewItem {
  id: string;
  source: InboxSource;
  accountId: string;
  senderName: string;
  snippet: string;
  at: number;
  bucket: AttentionBucket;
}
/**
 * The Attention rules preview (restructure-people-three-tabs D7): held incoming Prioritized candidates of the last 7
 * days. `counts` are exact; `buckets` is the newest part of the window, at most 2,000 rows, that the renderer compares
 * before and after a change.
 */
export interface AttentionPreview {
  windowStart: number;
  counts: Record<AttentionBucket, number>;
  buckets: Array<[id: string, bucket: AttentionBucket]>;
  capped: boolean;
  items: AttentionPreviewItem[];
  nextCursor: string | null;
}
/** `count` is Needs your attention (the messages that wait), `caughtUp` and `muted` the other two sections. */
export interface InboxAttentionCount extends InboxAccountCount {
  caughtUp: number;
  muted: number;
  generation: string;
  nextChangeAt?: number | null;
}
export type InboxMode = 'standard' | 'prioritized';
/**
 * A featured message's Prioritized place (prioritized-attention-by-turn, add-inbox-priorities D6). All matched facts
 * participate; Never is a veto after inheritance resolves, also over a priority match. An incoming message would wait
 * by the Always path (an Always fact and no later reply) or by the priority path (`priorityMatch`: matching is on and a
 * match with an active priority is stored; a reply does not clear it). It waits, so it is in Needs your attention,
 * when no Done mark covers it; when one does, it is `done`, in no section. Every other featured message is in the
 * second section.
 */
export function attentionSection(input: {
  levels: readonly AttentionLevel[];
  incoming: boolean;
  answered: boolean;
  done: boolean;
  priorityMatch: boolean;
}): AttentionPlacement {
  if (input.levels.includes('never')) return 'muted';
  const alwaysWait = input.levels.includes('always') && !input.answered;
  if (!input.incoming || !(alwaysWait || input.priorityMatch)) return 'caught-up';
  return input.done ? 'done' : 'attention';
}
export function attentionSourceLabel(source: LevelSource): string {
  switch (source.kind) {
    case 'unknown':
      return 'Unknown contact';
    case 'personal':
      return 'Set directly';
    case 'favorites':
      return 'From Favorites';
    case 'group':
      return `From ${source.name}`;
    case 'services':
      return 'From Services';
    case 'everyone':
      return 'From Everyone else';
  }
}

const DECIDING_ORDER: Record<'attention' | 'muted', readonly AttentionDeciding['kind'][]> = {
  // Spec "Each Prioritized row explains itself on request": the order in which one fact is named.
  attention: ['conversation-rule', 'star', 'sender', 'message-type'],
  muted: ['conversation-rule', 'sender', 'message-type'],
};
const reasonKind = (reason: AttentionReason): 'conversation-rule' | 'star' | 'sender' | 'message-type' | 'priority' =>
  reason.type === 'priority'
    ? 'priority'
    : reason.type === 'conversation'
      ? // A conversation Always without the user's explicit rule is a source or local conversation star.
        reason.explicit === false && reason.level === 'always'
        ? 'star'
        : 'conversation-rule'
      : reason.type === 'message-star'
        ? 'star'
        : reason.type === 'sender'
          ? 'sender'
          : 'message-type';
/**
 * The one fact that decided a row's section. Needs your attention names an Always fact by the spec's order while the
 * Always path applies (no reply); otherwise the message waits by the priority path, and the first `priority` reason
 * (the active priority first in group order) decides. Muted by rule names a Never fact by the spec's order. Caught up
 * names the reply, then the Done mark, then a message that is not incoming (the user's own), then By priority. A
 * `done` message names the Done mark. Without `incoming`, a Caught up message with an Always fact that is neither
 * answered nor done can only be the user's own.
 */
export function decidingReason(input: {
  bucket: AttentionPlacement;
  reasons: readonly AttentionReason[];
  answered: boolean;
  done: boolean;
  incoming?: boolean;
}): AttentionDeciding {
  if (input.bucket === 'caught-up') {
    if (input.answered) return { kind: 'replied' };
    if (input.done) return { kind: 'done' };
    const own = input.incoming === undefined ? input.reasons.some((r) => r.level === 'always') : !input.incoming;
    return own ? { kind: 'not-incoming' } : { kind: 'priorities' };
  }
  if (input.bucket === 'done') return { kind: 'done' };
  // An answered message in Needs your attention waits by the priority path only.
  const alwaysPath = input.bucket === 'muted' || !input.answered;
  const level: AttentionLevel = input.bucket === 'muted' ? 'never' : 'always';
  if (alwaysPath)
    for (const kind of DECIDING_ORDER[input.bucket]) {
      const reason = input.reasons.find((r) => r.level === level && reasonKind(r) === kind);
      if (reason) return { kind, reason } as AttentionDeciding;
    }
  const priority = input.bucket === 'attention' ? input.reasons.find((r) => reasonKind(r) === 'priority') : undefined;
  return priority ? { kind: 'priority', reason: priority } : { kind: 'priorities' };
}
