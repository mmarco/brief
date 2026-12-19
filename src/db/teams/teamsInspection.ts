/** Content for Microsoft Teams (unify-teams-shared-surfaces): its accounts, a page of records and one record. */
import type { Db } from '../index';
import { isContentBrowsable } from '../source/sourceLifecycle';
import { getSourceAccount, getSourceConnection, phaseHidden, type SourceAccount } from '../source/sourceAccounts';
import { getSourceRecord } from '../source/sourceRecords';
import { decodeCursor } from '../_cursor';
import {
  cleanText as clean,
  afterTimestampCursor,
  afterTimestampCursorArgs,
  timestampCursorOf,
  pageOf,
  listableAccount,
  emptyPage,
} from '../source/inspectionHelpers';
import type {
  InspectionSummary,
  InspectionListRequest,
  InspectionPage,
  InspectionItem,
  TeamsDetail,
} from '../../shared/web/sourceInspection';
import type { ContentBodyStatus } from '../../shared/web/types';
import { teamsDetailFacts, teamsOwnMembers } from './teamsDetailFacts';
import { listWhere, type InboxFilter } from '../inbox/inboxMembership';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';

/** A Teams record is shown only while it is live, in an accessible conversation. */
const SHOWN = `r.state='live' AND c.accessible=1`;
const FROM = `teams_messages m JOIN source_records r ON r.id=m.record_id
 JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation`;

export function teamsSummaries(db: Db): InspectionSummary[] {
  const accounts = db
    .prepare("SELECT * FROM source_accounts WHERE source='teams' ORDER BY account_key")
    .all() as SourceAccount[];
  // Content lists every source, so a profile without a Teams account still shows Teams as not imported.
  if (!accounts.length)
    return [
      {
        source: 'teams',
        accountId: null,
        label: 'Microsoft Teams',
        count: 0,
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        pendingBodies: 0,
        pendingAttachments: 0,
        failedAttachments: 0,
      },
    ];
  return accounts.map((a) => {
    const c = getSourceConnection(db, a.id);
    const count = db
      .prepare(`SELECT count(*) FROM ${FROM} WHERE m.account_id=? AND ${SHOWN}`)
      .pluck()
      .get(a.id) as number;
    const state = db
      .prepare('SELECT phase,last_success_at lastSuccess FROM teams_account_state WHERE account_id=?')
      .get(a.id) as { phase: string; lastSuccess: number | null } | undefined;
    return {
      source: 'teams',
      accountId: a.id,
      label: clean(a.label ?? a.account_key),
      count: phaseHidden(c.phase) ? 0 : count,
      enabled: !!c.enabled,
      phase: phaseHidden(c.phase) ? 'cleanup-pending' : (state?.phase ?? 'off'),
      lastSuccess: state?.lastSuccess ?? null,
      lowerBound: null,
      pendingBodies: 0,
      pendingAttachments: 0,
      failedAttachments: 0,
    };
  });
}

/**
 * A page of Teams records, newest first: every held record for Content, or Inbox members under `inbox` (the shared
 * listWhere rule, unify-teams-shared-surfaces D6). A row leads with its conversation: the other person of a direct chat,
 * else the chat or channel, with the writer of a received group or channel message.
 */
export function listTeamsContent(
  db: Db,
  request: InspectionListRequest,
  _now: number = Date.now(),
  inbox: InboxFilter | null = null,
): InspectionPage {
  const accountId = listableAccount(db, request, 'teams');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor ? decodeCursor(request.cursor) : null;
  const rows = db
    .prepare(
      `SELECT m.record_id id,c.name title,m.normalized_preview preview,m.timestamp,m.context,m.direction,m.parent,c.kind,
       (SELECT mem.name FROM teams_members mem WHERE mem.account_id=m.account_id AND mem.conversation=m.conversation
         AND mem.member=json_extract(m.payload,'$.message.author')) author,${UNREAD_SQL.teams} unread
       FROM ${FROM} WHERE ${listWhere('teams', inbox)} AND ${SHOWN} ${afterTimestampCursor(cursor, 'm.timestamp', 'm.record_id')}
       ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ?`,
    )
    .all(
      { ...readStateParams(accountId, _now), ...inbox?.params },
      ...afterTimestampCursorArgs(cursor),
      request.limit + 1,
    ) as Array<{
    id: string;
    title: string;
    preview: string;
    timestamp: number;
    context: InspectionItem['context'];
    direction: 'incoming' | 'outgoing';
    parent: string | null;
    kind: 'direct' | 'group' | 'meeting' | 'channel';
    author: string | null;
    unread: number;
  }>;
  const { items, nextCursor } = pageOf(rows, request.limit, timestampCursorOf);
  return {
    rows: items.map((x): InspectionItem => {
      const label = clean(x.title);
      const own = x.direction === 'outgoing';
      const sender = own ? null : x.author?.trim() ? clean(x.author) : null;
      return {
        id: x.id,
        source: 'teams',
        accountId,
        title: null,
        preview: clean(x.preview),
        timestamp: x.timestamp,
        context: x.context,
        direction: x.direction,
        label,
        thread: x.parent === null ? null : 'reply',
        unread: x.unread === 1,
        who:
          x.kind === 'direct'
            ? { kind: 'person', name: label, to: own, more: 0, contact: null, identity: null }
            : { kind: 'group', name: label, to: own, more: 0, contact: null, identity: null, sender },
      };
    }),
    nextCursor,
  };
}

export function inspectTeams(db: Db, id: string): TeamsDetail | null {
  const record = getSourceRecord(db, id);
  if (!record || record.kind !== 'teams' || !isContentBrowsable(db, record)) return null;
  const connection = getSourceConnection(db, record.account_id);
  if (phaseHidden(connection.phase)) return null;
  const row = db
    .prepare(
      `SELECT m.timestamp,m.context,m.direction,m.mentions_self mentionsSelf,m.parent,m.message,m.revision,
       m.normalized_title title,m.normalized_preview preview,m.normalized_body bodyMd,m.normalized_status bodyStatus,
       c.name,c.kind,m.conversation,m.payload FROM ${FROM} WHERE m.record_id=? AND ${SHOWN}`,
    )
    .get(id) as
    | {
        timestamp: number;
        context: TeamsDetail['context'];
        direction: TeamsDetail['direction'];
        mentionsSelf: number;
        parent: string | null;
        message: string;
        revision: number;
        title: string | null;
        preview: string;
        bodyMd: string;
        bodyStatus: ContentBodyStatus;
        name: string;
        kind: TeamsDetail['conversation']['kind'];
        conversation: string;
        payload: string | null;
      }
    | undefined;
  if (!row) return null;
  const account = getSourceAccount(db, record.account_id);
  const facts = teamsDetailFacts(
    db,
    {
      accountId: account.id,
      conversation: row.conversation,
      payload: row.payload,
      direction: row.direction,
      timestamp: row.timestamp,
    },
    () => teamsOwnMembers(db, account.id),
  );
  return {
    id,
    source: 'teams',
    accountId: account.id,
    accountLabel: account.label === null ? null : clean(account.label),
    title: row.title === null ? null : clean(row.title),
    preview: clean(row.preview),
    timestamp: row.timestamp,
    context: row.context,
    bodyMd: row.bodyMd,
    bodyFormat: 'text',
    bodyStatus: row.bodyStatus,
    enabled: !!connection.enabled,
    direction: row.direction,
    conversation: { name: clean(row.name), kind: row.kind },
    parent: row.parent,
    mentionsSelf: row.mentionsSelf === 1,
    deepLinkUri: null,
    ...facts,
    editedAt: null,
    teamsRevision: row.revision,
    fields: [
      { label: 'Conversation', value: clean(row.name) },
      { label: 'Message', value: clean(row.message) },
      { label: 'Source revision', value: String(row.revision) },
    ],
  };
}
