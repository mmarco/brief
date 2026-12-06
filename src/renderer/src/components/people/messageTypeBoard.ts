/**
 * The pure rules of People › Attention rules › Message types (restructure-people-three-tabs): each type in the
 * column of its All-sources level, and each source whose level differs under the level it has. The supported sources
 * come from MESSAGE_ATTENTION_SOURCES, the one list.
 */
import {
  ATTENTION_LEVELS,
  MESSAGE_ATTENTION_SOURCES,
  type AttentionLevel,
  type AttentionPolicy,
  type MessageAttentionRule,
  type MessageAttentionType,
} from '../../../../shared/web/attention';
import type { InboxSource } from '../../../../shared/web/sourceInspection';

export interface DifferingSource {
  type: MessageAttentionType;
  source: InboxSource;
  level: AttentionLevel;
}

export function messageTypeColumns(
  policy: AttentionPolicy,
): Record<AttentionLevel, { cards: MessageAttentionRule[]; sources: DifferingSource[] }> {
  const differing: DifferingSource[] = policy.messages.flatMap((rule) =>
    sourceLevels(rule)
      .filter((entry) => entry.differs)
      .map((entry) => ({ type: rule.type, source: entry.source, level: entry.level })),
  );
  return Object.fromEntries(
    ATTENTION_LEVELS.map((level) => [
      level,
      {
        cards: policy.messages.filter((rule) => rule.level === level),
        sources: differing.filter((entry) => entry.level === level),
      },
    ]),
  ) as Record<AttentionLevel, { cards: MessageAttentionRule[]; sources: DifferingSource[] }>;
}

/** Each source that supports the type, with the level it has and whether that differs from the type's level. */
export function sourceLevels(
  rule: MessageAttentionRule,
): Array<{ source: InboxSource; level: AttentionLevel; differs: boolean }> {
  return MESSAGE_ATTENTION_SOURCES[rule.type].map((source) => {
    const level = rule.overrides[source] ?? rule.level;
    return { source, level, differs: level !== rule.level };
  });
}

const DESCRIPTIONS: Record<MessageAttentionType, string> = {
  direct: 'One-to-one chats, and email sent only to you. Every source.',
  mentions: 'Your name in a channel or a group chat. Slack.',
  replies: 'Threads and email chains you started or posted in. Slack and email.',
  group: 'Group chats, and email with several people in To. Every source.',
  cc: 'Email where you are in Cc and not in To. Gmail, Apple Mail and Outlook.',
  broadcasts: '@channel, @here and @everyone in Slack. Mailing lists count here.',
};
export function messageTypeDescription(type: MessageAttentionType): string {
  return DESCRIPTIONS[type];
}
