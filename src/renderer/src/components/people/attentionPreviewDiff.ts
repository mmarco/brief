/**
 * What a saved change did to the preview (restructure-people-three-tabs D7): the section of each compared message
 * before and after. The sections themselves come from the reader; this only compares two answers.
 */
import type { AttentionBucket, AttentionPreview } from '../../../../shared/web/attention';

export interface PreviewDiff {
  changed: Array<{ id: string; was: AttentionBucket; now: AttentionBucket }>;
  /** The one section that gained messages, or null when none or more than one did. */
  to: AttentionBucket | null;
}

export function previewDiff(before: AttentionPreview['buckets'], after: AttentionPreview['buckets']): PreviewDiff {
  const was = new Map(before);
  const changed: PreviewDiff['changed'] = [];
  for (const [id, now] of after) {
    const earlier = was.get(id);
    if (earlier !== undefined && earlier !== now) changed.push({ id, was: earlier, now });
  }
  const gained = new Set(changed.map((entry) => entry.now));
  return { changed, to: gained.size === 1 ? [...gained][0]! : null };
}

/** The notice's count; a capped comparison can miss older messages, so its count is a minimum. */
export function movedSummary(
  diff: PreviewDiff,
  capped: boolean,
): { count: number; to: AttentionBucket | null; minimum: boolean } {
  return { count: diff.changed.length, to: diff.to, minimum: capped };
}
