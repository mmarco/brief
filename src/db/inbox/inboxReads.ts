/**
 * The Inbox's reader reads (src/db/readerReads.ts): grouped conversations and
 * their histories, the per-source and All sources pages, counts, the
 * attention rules the Prioritized view reads, and the filtered views (Starred,
 * Drafts, Sent), their per-account counts and Mark all read's Unread snapshot
 * (consolidate-inbox-filters), and the done counts and done lists of Needs your
 * attention's groups (add-inbox-priorities D8).
 */
import type { Db } from '../index';
import { count, page, type ReaderReads } from '../readerReads';
import { inboxUnreadSnapshot, listInboxConversations, resolveInboxConversationTarget } from './inboxConversations';
import { listInboxStarred } from './inboxStarred';
import { listInboxDrafts, listInboxSent } from './inboxOutbox';
import { inboxFilterCounts } from './inboxFilterCounts';
import { readInboxEmailHistory, inboxContextDetail } from './inboxEmailThreads';
import { inspectInboxContent } from './inboxDetail';
import { readInboxChatHistory } from './inboxChatHistory';
import { attentionPolicy, inboxAttentionCounts, inboxListGeneration } from './inboxAttention';
import { listAttentionConversations, listAttentionConversationMembers } from './attentionConversationRules';
import { attentionGroups } from '../contacts/contactGroups';
import { attentionPreview } from './attentionPreview';
import { listInboxSource } from '../source/sourceInspection';
import { inboxAccountCounts } from './inboxMembership';
import { listInboxFeed } from './inboxFeed';
import { listPriorityDoneConversations, listPriorityDoneCounts } from './priorityDone';
import {
  currentPriorityRowSummaryInputs,
  getInboxPriorityRowOriginal,
  priorityRowSummaryInputs,
} from './priorityRowSummaryInput';
import { readCachedPriorityRowSummaries } from './priorityRowSummaryCache';
import { isPriorityRowSummaryPage } from '../../shared/web/priorityRowSummary';
import type { InboxConversationRequest } from '../../shared/web/inboxConversations';
import type { InspectionPage, InboxSource } from '../../shared/web/sourceInspection';
import type { AttentionBucket } from '../../shared/web/attention';

/**
 * An Inbox page with the generation it was read under (Prioritized: the
 * attention generation; Standard: the visible accounts' committed
 * generations). Every read runs inside readConsistently, so the generation and
 * the rows come from one snapshot (refactoring-roadmap-2026-10 D4): a check that
 * commits while the read is queued or running cannot pair them wrongly, and
 * main no longer compares the scope before and after.
 */
function withGeneration(
  db: Db,
  request: {
    mode?: string;
    source?: InboxSource;
    accountId?: string;
    unread?: boolean;
    bucket?: AttentionBucket;
  },
  result: InspectionPage,
  now: number,
): InspectionPage & { generation: string } {
  return { ...result, generation: inboxListGeneration(db, request, now) };
}

export const inboxReads = {
  inspectInboxContent: page(inspectInboxContent),
  inboxContextDetail: page(inboxContextDetail),
  listInboxConversations: page((db: Db, request: InboxConversationRequest, modelKey?: string) => {
    const result = listInboxConversations(db, request);
    if (!modelKey || !isPriorityRowSummaryPage(request)) return result;
    const items = result.rows.flatMap((row) =>
      row.priorityGroup && row.representative.id === row.targetId && row.summaryVersion
        ? [{ id: row.targetId, version: row.summaryVersion }]
        : [],
    );
    const cachedSummaries = readCachedPriorityRowSummaries(db, items, modelKey);
    return cachedSummaries.length ? { ...result, cachedSummaries } : result;
  }),
  cachedPriorityRowSummaries: page(readCachedPriorityRowSummaries),
  priorityRowSummaryInputs: page(
    (db: Db, request: Parameters<typeof priorityRowSummaryInputs>[1], generation: string, priorityId: string) =>
      priorityRowSummaryInputs(db, request, generation, priorityId),
  ),
  currentPriorityRowSummaryInputs: page(
    (db: Db, request: Parameters<typeof currentPriorityRowSummaryInputs>[1], priorityId: string) =>
      currentPriorityRowSummaryInputs(db, request, priorityId),
  ),
  getInboxPriorityRowOriginal: page(
    (
      db: Db,
      request: Parameters<typeof getInboxPriorityRowOriginal>[1],
      generation: string,
      priorityId: string,
      id: string,
      version: string,
    ) => getInboxPriorityRowOriginal(db, request, generation, priorityId, id, version),
  ),
  resolveInboxConversationTarget: page(resolveInboxConversationTarget),
  readInboxEmailHistory: page(readInboxEmailHistory),
  readInboxChatHistory: page(readInboxChatHistory),
  attentionPolicy: page(attentionPolicy),
  attentionPreview: page((db: Db, opts: Omit<Parameters<typeof attentionPreview>[1], 'now'> & { now?: number }) =>
    attentionPreview(db, { ...opts, now: opts.now ?? Date.now() }),
  ),
  inboxAttentionCounts: count(inboxAttentionCounts),
  listAttentionConversations: page((db: Db, request: Parameters<typeof listAttentionConversations>[1]) =>
    listAttentionConversations(db, request),
  ),
  listAttentionConversationMembers: page((db: Db, request: Parameters<typeof listAttentionConversationMembers>[1]) =>
    listAttentionConversationMembers(db, request),
  ),
  attentionGroups: page((db: Db, opts?: Parameters<typeof attentionGroups>[1]) => attentionGroups(db, opts)),
  listInboxSource: page((db: Db, request: Parameters<typeof listInboxSource>[1]) => {
    const now = Date.now();
    return withGeneration(db, request, listInboxSource(db, request, now), now);
  }),
  inboxAccountCounts: count((db: Db, filter?: Parameters<typeof inboxAccountCounts>[1]) =>
    inboxAccountCounts(db, filter),
  ),
  listInboxFeed: page((db: Db, request: Parameters<typeof listInboxFeed>[1]) => {
    const now = Date.now();
    return withGeneration(db, request, listInboxFeed(db, request, now), now);
  }),
  // Each drops the optional `now`, so the reader answers on its own clock.
  listInboxStarred: page((db: Db, request: Parameters<typeof listInboxStarred>[1]) => listInboxStarred(db, request)),
  listInboxDrafts: page(listInboxDrafts),
  listInboxSent: page(listInboxSent),
  inboxFilterCounts: count((db: Db) => inboxFilterCounts(db)),
  inboxUnreadSnapshot: page((db: Db, request: Parameters<typeof inboxUnreadSnapshot>[1]) =>
    inboxUnreadSnapshot(db, request),
  ),
  // add-inbox-priorities D8: each group's "N done", read with the page, and one group's done conversations.
  listPriorityDoneCounts: count((db: Db, scope: Parameters<typeof listPriorityDoneCounts>[1]) =>
    listPriorityDoneCounts(db, scope),
  ),
  listPriorityDoneConversations: page((db: Db, request: Parameters<typeof listPriorityDoneConversations>[1]) =>
    listPriorityDoneConversations(db, request),
  ),
} satisfies ReaderReads;
