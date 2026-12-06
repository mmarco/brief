/**
 * `list_threads` (broaden-ask-tools): mail threads, chats and Slack conversations by source, name
 * words and dates, most recently active first, paged by cursor. A thread's ID
 * scopes `search`, `list_records` and `count_records`.
 */
import { decodeThreadListCursor, encodeThreadListCursor, sameListScope } from '../../db/_cursor';
import { ContactNotFoundError } from '../../db/recordListing';
import { LIST_THREADS_MAX, listThreads, type ThreadSource } from '../../db/threadListing';
import { ragIndexing } from '../../db/rag/indexer';
import { dateOfAllDayKey } from '../../shared/web/allDayDate';
import type { RagScope } from '../../shared/web/ragSearch';
import { formatLocal, resolveBounds } from './dates';
import { recordScopeOf } from './scope';
import { fail, type ToolDeps, type ToolOutcome } from './types';

export const LIST_THREADS_DESCRIPTION =
  "List mail threads (Gmail, Apple Mail, Outlook Mail), chats (iMessage, WhatsApp; direct or group) and Slack conversations (a channel, DM or group DM) that have currently indexed records, most recently active first. Use it to find a named group chat, a chat with someone, a Slack channel, or a mail thread, and to see which chats or threads were busiest in a date range: from/to bound the records counted. query matches words that begin words of the thread's name or of its records' titles, or a Contact taking part in a chat; leave it out to list every thread in scope. Each thread has a threadId for search, list_records (whole: true reads a chat or thread in full) and count_records, its kind (mail, direct, group, or channel for a Slack channel), member count for chats (for a Slack channel, when Slack reported it), its record count within the bounds and its newest record's time. Pass nextCursor alone for the next page. Indexing in progress can make counts incomplete. A record retained Deleted at source (its source proved it deleted) counts once in records and again apart as deletedAtSource: historical, never new activity. Records deleted from Brief count nowhere.";
export const LIST_THREADS_DEFAULT = 20;

export interface ListThreadsArgs {
  sources?: ThreadSource[] | undefined;
  query?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

const foldQuery = (query: string | undefined): string => (query ?? '').trim().split(/\s+/).filter(Boolean).join(' ');

export async function listThreadsTool(deps: ToolDeps, args: ListThreadsArgs): Promise<ToolOutcome> {
  let scope: RagScope;
  let query = foldQuery(args.query);
  let after: { newest: number; threadKey: string } | undefined;
  const bounds = resolveBounds(args, deps.zone);
  if ('error' in bounds) return fail(bounds.error);
  const supplied: RagScope = {
    ...bounds,
    ...(args.sources?.length ? { sources: [...new Set(args.sources)].sort() } : {}),
  };
  if (args.cursor !== undefined) {
    let decoded;
    try {
      decoded = decodeThreadListCursor(args.cursor);
    } catch {
      return fail('cursor: not a cursor list_threads issued; start again without one');
    }
    const given: RagScope = { ...decoded.scope, ...supplied };
    if (!sameListScope(given, decoded.scope) || (args.query !== undefined && query !== decoded.query))
      return fail('cursor: filters differ from the first page; start again without one');
    scope = decoded.scope;
    query = decoded.query;
    after = { newest: decoded.newest, threadKey: decoded.threadKey };
  } else scope = supplied;
  const request = {
    scope: recordScopeOf(scope),
    query,
    after,
    limit: Math.min(LIST_THREADS_MAX, args.limit ?? LIST_THREADS_DEFAULT),
    region: deps.region,
    now: deps.now(),
  };
  // The listing walks every thread in scope: the reader worker runs it off main's thread when there is one (D6).
  // Indexing before OR after the read: the reader's snapshot may predate the replay finishing.
  const indexingBefore = ragIndexing(deps.db);
  const reader = deps.scopeReader?.();
  let page;
  try {
    page = reader ? await reader.listThreads(request) : deps.db.transaction(() => listThreads(deps.db, request))();
  } catch (err) {
    if (err instanceof ContactNotFoundError || (err instanceof Error && err.message === 'contact-not-found'))
      return fail('A Contact named in the scope no longer exists; start again without a cursor.');
    throw err;
  }
  const indexing = indexingBefore || ragIndexing(deps.db);
  return {
    ok: true,
    sent: [],
    // Each thread name is derived from a record (retain-deleted-source-records): Ask's evidence capture binds it there.
    owners: page.threads.flatMap((t, i) =>
      t.name !== null && t.nameRecordId ? [{ path: ['threads', i, 'name'], recordIds: [t.nameRecordId] }] : [],
    ),
    data: {
      threads: page.threads.map((t) => ({
        threadId: t.threadKey,
        source: t.source,
        account: t.accountLabel,
        name: t.name,
        kind: t.kind,
        ...(t.memberCount !== null ? { members: t.memberCount } : {}),
        records: t.records,
        // Of those, records retained Deleted at source: historical, counted once, never new activity.
        ...(t.deletedAtSource ? { deletedAtSource: t.deletedAtSource } : {}),
        newest:
          t.newest === null ? null : t.newestAllDay ? dateOfAllDayKey(t.newest) : formatLocal(t.newest, deps.zone),
      })),
      nextCursor: page.next ? encodeThreadListCursor({ ...page.next, scope, query }) : null,
      scope,
      ...(query ? { query } : {}),
      coverage: 'currently-indexed',
      ...(!page.threads.length ? { emptyNote: 'No thread with currently indexed records in this scope.' } : {}),
      ...(indexing
        ? { indexing: true, incomplete: 'Records are still being indexed; threads and counts may be incomplete.' }
        : {}),
    },
  };
}
