/**
 * `count_records` (broaden-ask-tools): how many eligible indexed records a
 * scope holds, grouped by source, account, local day, week or month,
 * counterpart Contact or thread. Sends no record text and freezes nothing.
 */
import { ContactNotFoundError } from '../../db/recordListing';
import { COUNT_GROUPS_MAX, countRecords, type CountGroupBy } from '../../db/recordCounts';
import { ragIndexing } from '../../db/rag/indexer';
import type { MediaKind, RagRole } from '../../shared/web/ragSearch';
import type { RetrievalMetadata } from '../../shared/web/sourceRetrieval';
import {
  dropPlaceholders,
  ignoredFields,
  peopleScopeNote,
  recordScopeOf,
  resolveToolScope,
  UNKNOWN_CONTACT,
  windowFields,
} from './scope';
import { fail, type SegmentOwners, type ToolDeps, type ToolOutcome } from './types';
import { contactRecognitionOf } from '../../db/contacts/contactRecognition';
import { contactNameOwners } from '../../db/contacts/contactEvidenceOwners';
import { fileCoverage } from '../../db/fileIndex/read';

export const COUNT_RECORDS_DESCRIPTION =
  "Count currently indexed records in a scope instead of paging through them: for how many, how often, who most, which chat or thread most, or when busiest. Takes list_records' filters (sources, from/to, contactId with role, group or relationship, threadId, replyThreadId, mediaKind, and inbox, unread and mentionsMe for Standard Inbox/unread questions, independent of attention preferences; these filters do not verify the Prioritized Needs your attention bucket, e.g. unread: true by source or thread for where unread items are (unread covers only the last 30 days. Tell the user about this limit. Use from/to to narrow the period); leave out the ones the question does not ask for) and groupBy: source, account, day, week (Monday first), month (local calendar of the Mac), contact (each counterpart Contact once per record, people and services labelled, the user excluded) or thread (mail threads, chats and Slack conversations). Returns the total, deletedAtSource (how many of that total are records retained Deleted at source: their source proved them deleted, so they are historical, not current activity; each counts once), the largest groups (periods newest first) and how many groups were not shown. inbox, unread and mentionsMe count current records only. No record text is returned: read records with list_records or get_record. Indexing in progress or unimported history makes counts lower bounds; records deleted from Brief and notes excluded in Obsidian are not counted, nor Slack's profile cards unless a card source is named. fileCoverage reports indexed files and pages separately; it never changes record total or groups. Unknown, skipped and partial file coverage limits absence claims.";
export const COUNT_RECORDS_DEFAULT = 20;

export interface CountRecordsArgs {
  files?: boolean | undefined;
  groupBy: CountGroupBy;
  sources?: RetrievalMetadata['source'][] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  contactId?: string | undefined;
  role?: RagRole | undefined;
  threadId?: string | undefined;
  mediaKind?: MediaKind | undefined;
  /** The attention filters and one Slack reply chain (add-ask-attention-filters). */
  replyThreadId?: string | undefined;
  inbox?: boolean | undefined;
  unread?: boolean | undefined;
  mentionsMe?: boolean | undefined;
  /** The user's group by name, or a relationship word (add-contact-management). */
  group?: string | undefined;
  relationship?: string | undefined;
  limit?: number | undefined;
}

export async function countRecordsTool(deps: ToolDeps, given: CountRecordsArgs): Promise<ToolOutcome> {
  const { args, ignored } = dropPlaceholders(given);
  // Scope resolution is a few indexed reads on main; the count itself walks the
  // whole scope, so the reader worker runs it when there is one (D6).
  const resolved = deps.db.transaction(() => resolveToolScope(deps.db, args, deps.zone, 'count', deps.now()))();
  if (resolved && 'error' in resolved) return fail(resolved.error);
  const scope = { ...resolved, ...(deps.meetings ? { meetings: { ...deps.meetings, expand: true } } : {}) };
  const limit = Math.min(COUNT_GROUPS_MAX, args.limit ?? COUNT_RECORDS_DEFAULT);
  // Indexing before OR after the read: the reader's snapshot may predate the replay finishing.
  const indexingBefore = ragIndexing(deps.db);
  const reader = deps.scopeReader?.();
  // The scope crosses to the reader serialized. `unread` takes no clock (iMessage and WhatsApp read each account's
  // fixed unread start); the reader reads the unread IDs in the same read transaction as the count (recordScopeWhere).
  const recordScope = recordScopeOf(scope);
  let counts;
  try {
    counts = reader
      ? await reader.countRecords(recordScope, args.groupBy, limit, deps.zone)
      : deps.db.transaction(() => countRecords(deps.db, recordScope, args.groupBy, limit, deps.zone))();
  } catch (err) {
    // A Contact merged away or split between the scope check and the count (the reader's code, or main's error).
    if (err instanceof ContactNotFoundError || (err instanceof Error && err.message === 'contact-not-found'))
      return fail(UNKNOWN_CONTACT('count'));
    throw err;
  }
  const keyName = (
    {
      source: 'source',
      account: 'accountId',
      day: 'day',
      week: 'week',
      month: 'month',
      contact: 'contactId',
      thread: 'threadId',
    } as const
  )[args.groupBy];
  const indexing = indexingBefore || ragIndexing(deps.db);
  return {
    ok: true,
    sent: [],
    // A thread group's name is derived from a record, a Contact group's name from the cards that supply it
    // (retain-deleted-source-records): Ask's evidence capture binds each to its owners.
    owners: groupNameOwners(deps.db, args.groupBy, counts.groups),
    data: {
      total: counts.total,
      // Records retained Deleted at source, counted once in total: historical, not current activity.
      deletedAtSource: counts.deletedAtSource,
      groupBy: args.groupBy,
      groups: counts.groups.map((g) => ({
        [keyName]: g.key,
        ...(g.name !== undefined ? { name: g.name } : {}),
        ...(g.kind !== undefined ? { kind: g.kind } : {}),
        ...(g.key === null
          ? {
              note:
                args.groupBy === 'contact'
                  ? 'records with no other person or service'
                  : 'records outside any mail thread or chat',
            }
          : {}),
        count: g.count,
      })),
      groupsNotShown: counts.groupsNotShown,
      ...windowFields(scope, deps.zone),
      ...peopleScopeNote(deps.db, scope),
      ...ignoredFields(ignored),
      coverage: 'currently-indexed',
      ...(args.files ? { fileCoverage: fileCoverage(deps.db, scope) } : {}),
      ...(indexing
        ? { indexing: true, incomplete: 'Records are still being indexed; counts may be lower than the final ones.' }
        : {}),
    },
  };
}

/** The records behind each group name count_records sends: a thread's naming record, a Contact's name cards. */
function groupNameOwners(
  db: ToolDeps['db'],
  groupBy: string,
  groups: ReadonlyArray<{ key: string | null; name?: string | null; nameRecordId?: string }>,
): SegmentOwners[] {
  const contacts =
    groupBy === 'contact'
      ? contactRecognitionOf(
          db,
          groups.flatMap((g) => (g.key === null ? [] : [g.key])),
        )
      : null;
  return groups.flatMap((g, i): SegmentOwners[] => {
    if (!g.name) return [];
    const recordIds = g.nameRecordId
      ? [g.nameRecordId]
      : contacts && g.key !== null
        ? contactNameOwners(db, g.key, g.name, contacts.get(g.key))
        : [];
    return recordIds.length ? [{ path: ['groups', i, 'name'], recordIds }] : [];
  });
}
