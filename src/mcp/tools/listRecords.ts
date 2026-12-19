/** `list_records`: newest first by source kinds, dates and a Contact, paged by cursor. */
import {
  MalformedCursorError,
  decodeCursor,
  encodeCursor,
  decodeScopedListCursor,
  encodeScopedListCursor,
  sameListScope,
  type ListScope,
} from '../../db/_cursor';
import {
  ContactNotFoundError,
  LIST_RECORDS_MAX,
  listRecords as listRecordRows,
  type ParticipantRole,
} from '../../db/recordListing';
import { ragIndexing } from '../../db/rag/indexer';
import { resolveBounds } from './dates';
import { askCited, snippetSent, toolRecord } from './records';
import { fail, type SentRecord, type ToolDeps, type ToolOutcome } from './types';
import { readRecordWhole } from './getRecord';
import type { RetrievalMetadata } from '../../shared/web/sourceRetrieval';
import type { MediaKind } from '../../shared/web/ragSearch';
import { attachmentKindSummary, readAttachmentFacts } from '../../db/source/sourceAttachments';
import {
  dropPlaceholders,
  ignoredFields,
  peopleScopeNote,
  recordScopeOf,
  resolveToolScope,
  defaultUnreadFrom,
  toolGroupScope,
  UNKNOWN_CONTACT,
  windowFields,
} from './scope';
import { sharedPartiesOf } from './records';
import { resolveContactId } from '../../db/contacts/contactClustering';
import { isSlackProfileRecord } from '../../db/cardRecords';
import { fileCoverage } from '../../db/fileIndex/read';

const LIST_RECORDS_DESCRIPTION_BASE =
  "List currently indexed eligible Content newest first by sources, from/to dates, Contact ID and role, group or relationship, threadId (one mail thread, chat or Slack conversation, from list_threads), replyThreadId (one Slack reply chain, its parent and replies, from a Slack record's replyThreadId) or source-reported mediaKind; leave out every filter the question does not ask for. group (the name of one of the user's groups, listed in Brief's context) or relationship (a word such as \"manager\" or \"sister\", who a person is to the user) narrows to records with a party among those people; a record from an address or number several Contacts share counts for each of them and is reported under sharedParties. For Standard Inbox or unread questions: inbox: true lists only Brief's Standard Inbox items, unread: true only those Standard Inbox shows as unread (the user's own read choice in Brief wins; nothing is marked read; unread covers only the last 30 days. Tell the user about this limit. Use from/to to narrow the period), and mentionsMe: true only records that mention the user directly (Slack @mentions; @here and @channel do not count; other sources report none). Unread is not evidence of urgency or a reply obligation. These filters cannot verify the complete Prioritized Needs your attention bucket; state that limitation when asked. Without inbox or unread this is not limited to Brief's Inbox: sent and source-filed mail and outgoing chats remain eligible. whole: true returns each record's whole text instead of a snippet, to read a chat, thread or Slack reply chain in one call. Slack lists its messages; its profile cards are listed only when a card source is named too. Google Drive entries are imported metadata, with text only from an earlier explicit read; this tool does not list live Google file-content matches or fetch file bodies. For recent records pass a from date and an exclusive to date; take relative dates from Brief's context (local date and time zone), not UTC. For photos use image, which excludes stickers and videos; attachment metadata is not image interpretation. Pass nextCursor alone for the next page: it retains every first-page filter and rejects conflicting changes. A null nextCursor ends the indexed listing, not necessarily the underlying source history. Indexing and unknown media coverage qualify absence. A record retained after its source proved it deleted (a WhatsApp message deleted by its sender or the user, a note missing from its Obsidian vault, mail deleted at the provider) is still returned once, as the last version Brief acquired, labelled sourceStatus Deleted at source with its version: historical evidence, never current source state or new activity. A record without sourceStatus is current. inbox, unread and mentionsMe list current records only. Records deleted from Brief and notes excluded in Obsidian are never listed. An Obsidian note lists by its note date, a day.";
export const LIST_RECORDS_DEFAULT = 20;
export const LIST_RECORDS_DESCRIPTION = `${LIST_RECORDS_DESCRIPTION_BASE} For group filters use a Brief or imported Contact Group scopeName from brief_context. A duplicate bare name returns qualified choices. Imported groups are read-only and may be incomplete. fileCoverage separately reports indexed file and page counts; records and nextCursor retain their existing meaning. Unknown, skipped and partial file coverage limits absence claims.`;

export interface ListRecordsArgs {
  files?: boolean | undefined;
  sources?: RetrievalMetadata['source'][] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  contactId?: string | undefined;
  role?: ParticipantRole | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
  threadId?: string | undefined;
  mediaKind?: MediaKind | undefined;
  /** Each record's whole text instead of a snippet (broaden-ask-tools): read a chat or thread in one call. */
  whole?: boolean | undefined;
  /** The attention filters and one Slack reply chain (add-ask-attention-filters). */
  replyThreadId?: string | undefined;
  inbox?: boolean | undefined;
  unread?: boolean | undefined;
  mentionsMe?: boolean | undefined;
  /** The user's group by name, or a relationship word (add-contact-management). */
  group?: string | undefined;
  relationship?: string | undefined;
}

export async function listRecordsTool(deps: ToolDeps, given: ListRecordsArgs): Promise<ToolOutcome> {
  // Null and placeholder filters are "not given", also against a cursor's scope.
  const { args, ignored } = dropPlaceholders(given);
  // Backfill writes through another connection; a page and its media facts
  // must describe the same source revision.
  return deps.db.transaction((): ToolOutcome => {
    let scope: ListScope;
    let position: string | undefined;
    let whole = args.whole === true;
    if (args.cursor !== undefined) {
      let decoded;
      try {
        decoded = decodeScopedListCursor(args.cursor);
      } catch {
        return fail('cursor: invalid or from an older version; start again without one');
      }
      if (args.whole !== undefined && args.whole !== (decoded.whole === true))
        return fail('cursor: whole differs from the first page; start again without one');
      whole = decoded.whole === true;
      scope = { ...decoded.scope };
      if (scope.unread && scope.unreadDay !== deps.zone + '/' + defaultUnreadFrom(deps.now(), deps.zone))
        return fail('cursor: unread dates changed. Please start again without one');
      if (JSON.stringify(deps.meetings) !== JSON.stringify(scope.meetings))
        return fail('cursor: meeting scope differs; start again without one');
      if (scope.contactId) scope.contactId = resolveContactId(deps.db, scope.contactId);
      const bounds = resolveBounds(args, deps.zone);
      if ('error' in bounds) return fail(bounds.error);
      const supplied: ListScope = { ...scope };
      if (args.sources !== undefined) supplied.sources = [...new Set(args.sources)].sort();
      if (args.from !== undefined && bounds.from !== undefined && bounds.allDayFrom !== undefined) {
        supplied.from = bounds.from;
        supplied.allDayFrom = bounds.allDayFrom;
      }
      if (args.to !== undefined && bounds.to !== undefined && bounds.allDayTo !== undefined) {
        supplied.to = bounds.to;
        supplied.allDayTo = bounds.allDayTo;
      }
      if (args.contactId !== undefined) supplied.contactId = resolveContactId(deps.db, args.contactId);
      if (args.role !== undefined) supplied.role = args.role;
      if (args.threadId !== undefined) supplied.threadKey = args.threadId;
      if (args.mediaKind !== undefined) supplied.mediaKind = args.mediaKind;
      if (args.replyThreadId !== undefined) supplied.replyThreadKey = args.replyThreadId;
      if (args.group !== undefined) {
        const group = toolGroupScope(deps.db, args.group);
        supplied.group = 'error' in group ? `?${args.group}` : group.scopeName;
      }
      if (args.relationship !== undefined)
        supplied.relationship = args.relationship.trim().replace(/\s+/g, ' ').toLowerCase();
      // An attention filter given true must match the first page; given false, it asks for no such filter.
      for (const flag of ['inbox', 'unread', 'mentionsMe'] as const) {
        if (args[flag] === true) supplied[flag] = true;
        else if (ignored.includes(flag)) delete supplied[flag];
      }
      if (!sameListScope(supplied, scope))
        return fail('cursor: filters differ from the first page; start again without one');
      position = encodeCursor(decoded.timestamp, decoded.id);
    } else {
      const resolved = resolveToolScope(deps.db, args, deps.zone, 'list', deps.now());
      if (resolved && 'error' in resolved) return fail(resolved.error);
      scope = { ...resolved, ...(deps.meetings ? { meetings: deps.meetings } : {}) };
    }
    let page;
    try {
      page = listRecordRows(deps.db, {
        ...recordScopeOf(scope),
        ...(position !== undefined ? { cursor: position } : {}),
        limit: Math.min(LIST_RECORDS_MAX, args.limit ?? LIST_RECORDS_DEFAULT),
      });
    } catch (err) {
      if (err instanceof MalformedCursorError)
        return fail('cursor: not a cursor Brief issued; start again without one');
      if (err instanceof ContactNotFoundError) return fail(UNKNOWN_CONTACT('list'));
      throw err;
    }
    const indexing = ragIndexing(deps.db);
    const next = page.nextCursor ? decodeCursor(page.nextCursor) : null;
    const attachments = new Map(
      page.records.map((r) => [r.recordId, attachmentKindSummary(readAttachmentFacts(deps.db, r.source, r.recordId))]),
    );
    const shared = whole
      ? new Map()
      : sharedPartiesOf(
          deps.db,
          page.records.map((r) => r.recordId),
        );
    const sent: SentRecord[] = [];
    const records = page.records.flatMap((r) => {
      // A whole page reads each record as get_record does, in this same snapshot (D46: nothing is shortened).
      const read = whole ? readRecordWhole(deps, r.recordId) : null;
      if (read?.ok) {
        sent.push(...read.sent);
        return [read.data];
      }
      // A Teams record goes to Ask under its Teams citation (unify-teams-shared-surfaces 7.2).
      const cited = askCited(
        deps.db,
        snippetSent(r, attachments.get(r.recordId), r.source === 'slack' && isSlackProfileRecord(deps.db, r.recordId)),
        {
          ...toolRecord(r, r.accountLabel, deps.zone),
          snippet: r.snippet,
          attachments: attachments.get(r.recordId),
          ...(shared.has(r.recordId) ? { sharedParties: shared.get(r.recordId) } : {}),
        },
      );
      if (!cited) return [];
      sent.push(cited.sent);
      return [cited.data];
    });
    return {
      ok: true,
      sent,
      data: {
        records,
        nextCursor: next ? encodeScopedListCursor({ ...next, scope, ...(whole ? { whole } : {}) }) : null,
        ...(whole ? { whole: true } : {}),
        ...windowFields(scope, deps.zone),
        ...peopleScopeNote(deps.db, scope),
        ...ignoredFields(ignored),
        coverage: 'currently-indexed',
        ...(args.files ? { fileCoverage: fileCoverage(deps.db, scope) } : {}),
        ...(indexing
          ? { indexing: true, incomplete: 'Records are still being indexed; the listing may be incomplete.' }
          : {}),
      },
    };
  })();
}
