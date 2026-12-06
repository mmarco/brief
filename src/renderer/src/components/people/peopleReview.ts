/** The pure rules of People › Review (restructure-people-three-tabs D9): keyboard answers and the result line. */
import { ATTENTION_LABELS, ATTENTION_LEVELS, type AttentionLevel } from '../../../../shared/web/attention';
import type { GroupSuggestionStatus } from '../../../../shared/web/contactGroupSuggestions';
import type { LevelSource } from '../../../../shared/web/contactManagement';
import { attentionSourceName } from './allContacts.js';

export type ReviewAnswer = 'person' | 'existing' | 'service' | 'muted';
const KEYS: Record<string, ReviewAnswer> = { a: 'person', s: 'existing', v: 'service', m: 'muted' };

/** A, S, V or M chooses an answer, but never while the user types, composes text or holds a modifier. */
export function reviewAnswerKey(event: {
  key: string;
  isComposing: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}): ReviewAnswer | null {
  if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return null;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '')) return null;
  return KEYS[event.key.toLowerCase()] ?? null;
}

/**
 * What the person will have after Add to People. `inherited` is what the Contact follows once Known, as the database
 * reports it; the chosen Group applies only where the precedence owner would let it.
 */
export function resultLine(
  name: string,
  inherited: { level: AttentionLevel; source: LevelSource },
  group: { name: string; level: AttentionLevel } | null,
): { level: AttentionLevel; text: string } {
  const first = name.trim().split(/\s+/)[0];
  const who = first ? `${first}'s` : "This person's";
  // The same order as the precedence owner (levelChain): a personal choice, then Favorites, then the most attentive
  // Group, then Everyone else or Services only when nothing else applies.
  const kind = inherited.source.kind;
  const useGroup =
    group !== null &&
    kind !== 'personal' &&
    kind !== 'favorites' &&
    kind !== 'unknown' &&
    (kind !== 'group' || ATTENTION_LEVELS.indexOf(group.level) < ATTENTION_LEVELS.indexOf(inherited.level));
  const level = useGroup ? group.level : inherited.level;
  const from = useGroup ? group.name : attentionSourceName(inherited.source);
  return {
    level,
    text: `${who} messages will ${level === 'never' ? 'stay muted' : 'reach you'}: ${ATTENTION_LABELS[level]}, from ${from}.`,
  };
}

/** The Group suggestion analysis status in the user's words, never message text. */
export function suggestionStatusText(status: GroupSuggestionStatus | null): string | null {
  if (!status || status.readiness === 'off') return null;
  if (status.readiness === 'consent-required')
    return 'Automatic suggestions are paused until you enable them again for the current Ask model in Settings › People.';
  if (status.readiness === 'missing-key')
    return 'Automatic suggestions need the AI provider’s key. Add it in Settings › AI provider.';
  if (status.run === 'running' || status.run === 'queued') return 'Looking for groups in recent conversations…';
  if (status.run === 'failed') return 'The last analysis failed. Retry it from Settings › People.';
  if (status.run === 'interrupted') return 'The last analysis was interrupted. Retry it from Settings › People.';
  if (status.run === 'insufficient-evidence') return 'Not enough recent conversation text to suggest groups yet.';
  return null;
}
