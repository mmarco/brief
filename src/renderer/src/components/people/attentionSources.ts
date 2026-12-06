/**
 * The text of the attention source tooltip (restructure-people-three-tabs D6). The rows and the deciding row come
 * from contactAttentionSources, the database owner of precedence; this file only words them.
 */
import { ATTENTION_LABELS, type AttentionLevel, type AttentionSources } from '../../../../shared/web/attention';
import { attentionSourceName, firstNameOf } from './allContacts.js';

export function attentionRuleLine(rule: AttentionSources['rule']): string | null {
  switch (rule) {
    case 'personal':
      return 'A choice for one person comes first.';
    case 'favorites':
      return 'Favorites come before groups.';
    case 'group':
      return 'The most attentive group applies.';
    case 'unknown':
      return 'An unknown sender stays muted until you review them.';
    default:
      return null;
  }
}

export interface TooltipRows {
  title: string;
  level: AttentionLevel;
  rows: Array<{ name: string; level: string; decides: boolean }>;
  line: string | null;
}

/**
 * `current`: every source, the first one deciding. `after-reset`: the same without the personal choice, so the next
 * source decides and the title says what Reset gives.
 */
export function tooltipRows(
  sources: AttentionSources,
  mode: 'current' | 'after-reset',
  displayName: string,
): TooltipRows {
  const kept = mode === 'after-reset' ? sources.rows.filter((row) => row.source.kind !== 'personal') : sources.rows;
  const level = mode === 'after-reset' ? sources.afterReset : sources.level;
  const kind = kept[0]?.source.kind;
  return {
    title: mode === 'after-reset' ? `${ATTENTION_LABELS[level]} after reset` : ATTENTION_LABELS[level],
    level,
    rows: kept.map((row, index) => ({
      name: row.source.kind === 'personal' ? `Set for ${firstNameOf(displayName)}` : attentionSourceName(row.source),
      level: ATTENTION_LABELS[row.level],
      decides: index === 0,
    })),
    line:
      kept.length > 1 && (kind === 'personal' || kind === 'unknown' || kind === 'favorites' || kind === 'group')
        ? attentionRuleLine(kind)
        : null,
  };
}
