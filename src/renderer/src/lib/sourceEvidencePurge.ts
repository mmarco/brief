/**
 * Source evidence deleted from Brief (retain-deleted-source-records, design Decision 5): every window is told at once
 * (`onSourceEvidencePurged`) and drops what it has loaded of those records before it re-reads, because relying on the
 * next read would leave purged text on screen. The change is content-free: record IDs for a Delete from Brief,
 * account IDs for an accepted account Delete.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { brief } from './brief.js';
import type { SourceEvidencePurge } from '../../../shared/web/sourceLifecycle.js';
import type { ChatToolCall, ChatView, ContextItem } from '../../../shared/web/types.js';

/** Subscribe while mounted; the latest callback is used, so a caller need not memoize it. */
export function useSourceEvidencePurged(callback: (change: SourceEvidencePurge) => void): void {
  const latest = useRef(callback);
  latest.current = callback;
  useEffect(() => brief().onSourceEvidencePurged?.((change) => latest.current(change)), []);
}

/**
 * How many IDs of each kind a view keeps hiding: far more than its own re-read takes to drop them, so a view open
 * through a long session of deletions stays small.
 */
export const PURGED_IDS_KEPT = 500;

/** A view's purges so far with `change` added: each ID once, the most recent `PURGED_IDS_KEPT` of each kind. */
export function accumulatePurges(old: SourceEvidencePurge, change: SourceEvidencePurge): SourceEvidencePurge {
  const keep = (a: readonly string[], b: readonly string[]): string[] =>
    [...new Set([...a, ...b])].slice(-PURGED_IDS_KEPT);
  return { recordIds: keep(old.recordIds, change.recordIds), accountIds: keep(old.accountIds, change.accountIds) };
}

/**
 * Every purge this view has seen, accumulated (content-free IDs only, `accumulatePurges`), for hiding rows at once
 * while the view's own re-read follows. `onPurge` runs for each change first. Returns whether a row is purged.
 */
export function usePurgedRecords(
  onPurge?: (change: SourceEvidencePurge) => void,
): (recordId: string | null | undefined, accountId?: string | null) => boolean {
  const [seen, setSeen] = useState<SourceEvidencePurge>({ recordIds: [], accountIds: [] });
  useSourceEvidencePurged((change) => {
    onPurge?.(change);
    setSeen((old) => accumulatePurges(old, change));
  });
  return useCallback((recordId, accountId) => purgeReaches(seen, recordId, accountId), [seen]);
}

/** Whether a change reaches this record (by its ID, or its account's accepted Delete). */
export function purgeReaches(
  change: SourceEvidencePurge,
  recordId: string | null | undefined,
  accountId?: string | null,
): boolean {
  return (!!recordId && change.recordIds.includes(recordId)) || (!!accountId && change.accountIds.includes(accountId));
}

const itemRecord = (item: ContextItem): { recordId: string; accountId: string | null } => {
  const reference = item.reference ?? item.entry.reference;
  return { recordId: reference?.recordId ?? item.contentId, accountId: reference?.accountId || null };
};

/** A saved copy as Deleted from Brief leaves it: its content-free identity only. */
export function purgedItem(item: ContextItem): ContextItem {
  const entry = item.entry;
  return {
    ...item,
    lifecycle: 'deleted-from-brief',
    entry: {
      contentId: entry.contentId,
      source: entry.source,
      ...(entry.reference ? { reference: entry.reference } : {}),
      context: entry.context,
      timestamp: null,
      title: null,
      threadId: null,
      bodyStatus: entry.bodyStatus,
      deepLink: null,
      participants: [],
      metadataLines: [],
      topics: [],
      bodyMd: '',
    },
  };
}

/**
 * A loaded chat with the change's evidence dropped at once: affected saved copies keep only their identity, and every
 * tool call that carried an affected record shows no result text until the re-read brings its materialized,
 * content-free result. Generated questions and answers are never touched. Returns the same view when nothing changed.
 */
export function purgeChatView(view: ChatView, change: SourceEvidencePurge): ChatView {
  const purged = new Set(change.recordIds);
  let items = view.items;
  for (const [index, item] of view.items.entries()) {
    const { recordId, accountId } = itemRecord(item);
    if (!purgeReaches(change, recordId, accountId)) continue;
    purged.add(recordId);
    if (item.lifecycle === 'deleted-from-brief' && !item.entry.title && !item.entry.bodyMd) continue;
    if (items === view.items) items = [...view.items];
    items[index] = purgedItem(item);
  }
  let toolCalls = view.toolCalls;
  for (const [index, call] of view.toolCalls.entries()) {
    const hit = call.recordIds.filter((id) => purged.has(id));
    if (!hit.length || (call.resultText === null && hit.every((id) => call.purgedRecordIds?.includes(id)))) continue;
    if (toolCalls === view.toolCalls) toolCalls = [...view.toolCalls];
    const next: ChatToolCall = {
      ...call,
      resultText: null,
      purgedRecordIds: [...new Set([...(call.purgedRecordIds ?? []), ...hit])],
    };
    toolCalls[index] = next;
  }
  return items === view.items && toolCalls === view.toolCalls ? view : { ...view, items, toolCalls };
}
