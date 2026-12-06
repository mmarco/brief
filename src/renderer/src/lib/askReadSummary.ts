/**
 * The line under an answer's tool activity saying which records it read, per source (add-contact-ask-and-reply):
 * "Read 4 Gmail messages · 1 Slack message". Counts distinct saved records, so a record two tool calls returned
 * counts once; sources are listed by descending count.
 */

import { SOURCE_DESCRIPTORS, isDescriptorSource, type SourceKind } from '../../../shared/web/sourceDescriptors.js';
import type { ContextItem } from '../../../shared/web/types.js';

function nounFor(kind: SourceKind): string {
  const descriptor = SOURCE_DESCRIPTORS[kind];
  if (descriptor.card) return 'card';
  switch (descriptor.searchGroup) {
    case 'mail':
    case 'messages':
      return 'message';
    case 'calendar':
      return 'event';
    case 'notes':
      return 'note';
    case 'drive':
      return 'file';
    case null:
      return 'record';
  }
}

/** The saved copy's record identity: its source reference, else its content id (older copies). */
function recordKey(item: ContextItem): string {
  const reference = item.reference ?? item.entry.reference;
  return reference
    ? `source:${reference.source}:${reference.accountId}:${reference.recordId}`
    : `content:${item.contentId}`;
}

export function askReadSummary(items: readonly ContextItem[]): string | null {
  const bySource = new Map<string, Set<string>>();
  for (const item of items) {
    const source = item.entry.source;
    const records = bySource.get(source) ?? new Set<string>();
    records.add(recordKey(item));
    bySource.set(source, records);
  }
  if (bySource.size === 0) return null;
  const parts = [...bySource]
    .map(([source, records]) => ({ source, count: records.size }))
    .sort((a, b) => b.count - a.count)
    .map(({ source, count }) => {
      const label = isDescriptorSource(source) ? SOURCE_DESCRIPTORS[source].displayName : source;
      const noun = isDescriptorSource(source) ? nounFor(source) : 'record';
      return `${count} ${label} ${noun}${count === 1 ? '' : 's'}`;
    });
  return `Read ${parts.join(' · ')}`;
}
