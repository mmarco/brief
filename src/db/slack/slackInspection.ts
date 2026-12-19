/**
 * Content's read of Slack (add-slack-source): account summaries, the message
 * list (profile cards never appear in it) and one message's detail with its
 * thread, from the slack_* tables only. Sanitized text through cleanText,
 * accounts whose deletion is pending hidden; nothing here can surface the
 * helper's store path or the session.
 */
import { reactionRequestsFor } from '../reactions/reactionRequests';
import { withReactionRequests } from '../reactions/reactionMerge';
import type { Db } from '../index';
import { listWhere, type InboxFilter } from '../inbox/inboxMembership';
import type {
  InspectionListRequest,
  InspectionPage,
  InspectionSummary,
  SlackAttachmentItem,
  SlackDetail,
  SlackDetailParty,
  SlackReactionItem,
  SlackThreadItem,
} from '../../shared/web/sourceInspection';
import type { SlackParticipant, SlackReaction } from '../../source/contract';
import { slackExternalLink } from '../../source/contract';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { currentRecordSql, getSourceRecord } from '../source/sourceRecords';
import { isContentBrowsable } from '../source/sourceLifecycle';
import { slackAccount, slackAccounts, slackMessageCount } from './slackAccounts';
import { slackConversationsImporting, slackRefusedConversations } from './slackConversations';
import { decodeCursor } from '../_cursor';
import { readStateParams, UNREAD_SQL } from '../inbox/recordReadState';
import { SLACK_THREAD_INDEX } from './slackThreads';
import { chatLabel, contactsOfRecord, directCounterpart, recordContacts, rowPerson } from '../contacts/recordContacts';
import {
  normalizeInspectionFile,
  cleanText as clean,
  cleanTextOrNull,
  afterTimestampCursor as after,
  afterTimestampCursorArgs as afterArgs,
  emptyPage,
  listableAccount,
  pageOf,
  timestampCursorOf,
} from '../source/inspectionHelpers';
import { slackRecordEmoji } from './slackEmoji';

const iso = (ms: number | null): string => (ms === null ? 'Not recorded' : new Date(ms).toISOString());
const EMPTY = {
  count: 0,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
  storedAttachments: 0,
  unavailableAttachments: 0,
};
type Kind = 'channel' | 'private' | 'im' | 'mpim';
const chatKind = (kind: Kind): 'direct' | 'group' => (kind === 'im' ? 'direct' : 'group');
/** Thread replies shown on each side of the opened one; the rest are counted, never dropped silently. */
export const SLACK_THREAD_BEFORE = 100;
export const SLACK_THREAD_AFTER = 100;

/** Refused conversations Content names; the rest are counted. */
export const SLACK_REFUSED_EXAMPLES = 3;

/** `now` decides whether a pause is still running; the caller's clock (inspectionSummaries). */
export function slackSummaries(db: Db, now: number): InspectionSummary[] {
  const accounts = slackAccounts(db);
  if (!accounts.length)
    return [
      {
        source: 'slack',
        accountId: null,
        label: 'Slack',
        enabled: false,
        phase: 'not-imported',
        lastSuccess: null,
        lowerBound: null,
        ...EMPTY,
      },
    ];
  return accounts.map((account): InspectionSummary => {
    const connection = getSourceConnection(db, account.id);
    const hidden = phaseHidden(connection.phase);
    // Current messages only, as every source's summary counts them (currentRecordSql active).
    const count = slackMessageCount(db, account.id);
    const files = db
      .prepare(
        `SELECT coalesce(sum(state IN ('pending','downloading')),0) pendingAttachments,coalesce(sum(state IN ('failed','missing')),0) failedAttachments,
      coalesce(sum(state='downloaded'),0) storedAttachments,coalesce(sum(state='unavailable'),0) unavailableAttachments,coalesce(sum(state='on-demand'),0) onDemandAttachments
      FROM slack_attachment_downloads WHERE account_id=?`,
      )
      .get(account.id) as {
      pendingAttachments: number;
      failedAttachments: number;
      storedAttachments: number;
      unavailableAttachments: number;
      onDemandAttachments: number;
    };
    const convs = {
      selected: db
        .prepare(
          'SELECT count(*) FROM slack_conversations WHERE account_id=? AND selected=1 AND unavailable_at IS NULL',
        )
        .pluck()
        .get(account.id) as number,
      // A conversation Slack keeps refusing is not "importing": it no longer holds the first import open (slackFirstImportDone).
      importing: slackConversationsImporting(db, account.id),
    };
    // Conversations Slack refuses, named with Slack's error code (never message text), newest refusal first.
    const refusals = hidden ? [] : slackRefusedConversations(db, account.id);
    const row = slackAccount(db, account.id);
    const paused = row?.paused_until && row.paused_until > now ? row.paused_until : null;
    // Never "complete" while a selected conversation is still walking back to the window (spec: honest coverage).
    const phase = hidden
      ? 'cleanup-pending'
      : paused
        ? 'paused'
        : !row
          ? 'not-imported'
          : convs.importing > 0 || !row.first_import_done_at
            ? 'importing'
            : 'complete';
    return {
      source: 'slack',
      accountId: account.id,
      label: clean(account.label ?? account.account_key),
      enabled: !!connection.enabled,
      ...(hidden ? EMPTY : { count, pendingBodies: 0, ...files }),
      phase,
      lastSuccess: row?.last_success_at ?? null,
      lowerBound: row?.lower_bound ?? null,
      slack: {
        selected: convs.selected,
        importing: convs.importing,
        pausedUntil: paused,
        sessionLost: !hidden && !!row?.session_lost_at,
        windowDays: row?.window_days ?? 0,
        refused: {
          count: refusals.length,
          examples: refusals.slice(0, SLACK_REFUSED_EXAMPLES).map((r) => ({
            label: clean(
              r.kind === 'channel' || r.kind === 'private'
                ? `#${r.name || r.conversationId}`
                : r.name || r.conversationId,
            ),
            code: r.code,
          })),
        },
      },
    };
  });
}

type Row = {
  id: string;
  preview: string;
  timestamp: number;
  context: 'personal' | 'work' | 'ambiguous';
  direction: 'incoming' | 'outgoing';
  name: string;
  kind: Kind;
  ts: string;
  thread_ts: string | null;
  unread: number;
};
export function listSlackContent(
  db: Db,
  request: InspectionListRequest,
  // The listers' shared signature; unread takes no clock (chatUnreadStarts.ts).
  _now: number = Date.now(),
  inbox: InboxFilter | null = null,
): InspectionPage {
  const accountId = listableAccount(db, request, 'slack');
  if (accountId === null) return emptyPage();
  const cursor = request.cursor ? decodeCursor(request.cursor) : null;
  const rows = db
    .prepare(
      `SELECT m.record_id id,coalesce(m.normalized_preview,'') preview,m.timestamp,m.context,m.direction,
    m.conversation_name name,m.conversation_kind kind,m.ts,m.thread_ts,${UNREAD_SQL.slack} unread
    FROM slack_messages m WHERE ${listWhere('slack', inbox)} AND ${currentRecordSql('m', '@account', inbox ? 'active' : 'retrieval')} ${after(cursor, 'm.timestamp', 'm.record_id')}
    ORDER BY m.timestamp DESC,m.record_id DESC LIMIT ?`,
    )
    .all({ ...readStateParams(accountId, _now), ...inbox?.params }, ...afterArgs(cursor), request.limit + 1) as Row[];
  const { items, nextCursor } = pageOf(rows, request.limit, timestampCursorOf);
  const contacts = recordContacts(
    db,
    items.map((r) => r.id),
  );
  return {
    rows: items.map((r) => {
      const name = r.kind === 'im' ? r.name : r.kind === 'mpim' ? null : r.name;
      const label = cleanTextOrNull(chatLabel(contacts.get(r.id), { kind: chatKind(r.kind), name }, r.name));
      return {
        id: r.id,
        source: 'slack' as const,
        accountId,
        title: null,
        preview: clean(r.preview),
        timestamp: r.timestamp,
        context: r.context,
        direction: r.direction,
        label,
        thread: r.thread_ts === null ? null : r.thread_ts === r.ts ? ('parent' as const) : ('reply' as const),
        who: rowPerson(contacts.get(r.id), { chat: { kind: chatKind(r.kind), name: label } }),
        unread: r.unread === 1,
      };
    }),
    nextCursor,
  };
}

export function inspectSlack(db: Db, id: string, includeRetained = false): SlackDetail | null {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.kind !== 'slack' ||
    (includeRetained ? !isContentBrowsable(db, record) : record.state !== 'live') ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return null;
  const account = getSourceAccount(db, record.account_id);
  const m = db
    .prepare(
      `SELECT timestamp,context,normalized_title title,normalized_body bodyMd,normalized_preview preview,body_format bodyFormat,normalized_status bodyStatus,
    conversation_id conversationId,conversation_kind kind,conversation_name name,ts,thread_ts threadTs,reply_count replyCount,direction,system,mentions_self mentionsSelf,
    edited_at editedAt,reactions_json reactions,participants_json participants,deep_link deepLink,subtype
    FROM slack_messages WHERE record_id=?`,
    )
    .get(id) as
    | {
        timestamp: number;
        context: SlackDetail['context'];
        title: string | null;
        bodyMd: string;
        preview: string;
        bodyFormat: SlackDetail['bodyFormat'];
        bodyStatus: SlackDetail['bodyStatus'];
        conversationId: string;
        kind: Kind;
        name: string;
        ts: string;
        threadTs: string | null;
        replyCount: number;
        direction: 'incoming' | 'outgoing';
        system: number;
        mentionsSelf: number;
        editedAt: number | null;
        reactions: string;
        participants: string;
        deepLink: string | null;
        subtype: string | null;
      }
    | undefined;
  if (!m) return null; // a profile card is not a Content row
  const contacts = contactsOfRecord(db, id);
  const parties = JSON.parse(m.participants) as SlackParticipant[];
  const participants = parties.map((x): SlackDetailParty => ({
    role: x.role,
    self: x.self,
    name: x.self ? null : cleanTextOrNull(x.party.name),
    address: clean(x.party.value),
    bot: x.party.bot,
    contact: x.self ? null : contacts.contactOf(x.party.value),
    shared: x.self ? undefined : (contacts.sharedOf(x.party.value) ?? undefined),
  }));
  const attachments = db
    .prepare(
      `SELECT a.id,coalesce(a.name,a.title,'') name,coalesce(a.mime_type,'') mimeType,a.mode,a.declared_size size,d.byte_count bytes,d.state,d.error_code error,
    a.external_url link FROM slack_attachments a JOIN slack_attachment_downloads d ON d.attachment_id=a.id WHERE a.record_id=? ORDER BY a.ordinal`,
    )
    .all(id) as SlackAttachmentItem[];
  let thread: SlackDetail['thread'] = null;
  if (m.threadTs !== null) {
    // The parent, then up to SLACK_THREAD_BEFORE replies before the opened one and SLACK_THREAD_AFTER after it
    // (the first replies when the parent is opened), so the opened message is always shown; the rest are counted.
    type ThreadRow = {
      id: string;
      ts: string;
      preview: string;
      timestamp: number;
      sender: string | null;
      direction: string;
      participants: string;
      replyCount: number;
    };
    const cols = `record_id id,ts,normalized_preview preview,timestamp,sender_name sender,direction,participants_json participants,reply_count replyCount`;
    // The thread's own (account, conversation, thread, ts) index (migration 060), in reply order, never the conversation's.
    const threadRows = `slack_messages INDEXED BY ${SLACK_THREAD_INDEX}`;
    const scope = 'account_id=? AND conversation_id=? AND thread_ts=? AND ts<>?';
    const args = [account.id, m.conversationId, m.threadTs, m.threadTs];
    const parent = db
      .prepare(`SELECT ${cols} FROM slack_messages WHERE account_id=? AND conversation_id=? AND ts=?`)
      .get(account.id, m.conversationId, m.threadTs) as ThreadRow | undefined;
    const pivot = m.ts === m.threadTs ? null : m.ts;
    const before =
      pivot === null
        ? []
        : (
            db
              .prepare(`SELECT ${cols} FROM ${threadRows} WHERE ${scope} AND ts<? ORDER BY ts DESC LIMIT ?`)
              .all(...args, pivot, SLACK_THREAD_BEFORE) as ThreadRow[]
          ).reverse();
    const from =
      pivot === null
        ? (db
            .prepare(`SELECT ${cols} FROM ${threadRows} WHERE ${scope} ORDER BY ts LIMIT ?`)
            .all(...args, SLACK_THREAD_AFTER) as ThreadRow[])
        : (db
            .prepare(`SELECT ${cols} FROM ${threadRows} WHERE ${scope} AND ts>=? ORDER BY ts LIMIT ?`)
            .all(...args, pivot, SLACK_THREAD_AFTER + 1) as ThreadRow[]);
    const counts = db
      .prepare(`SELECT count(*) total,coalesce(sum(ts<?),0) beforePivot FROM ${threadRows} WHERE ${scope}`)
      .get(pivot ?? '', ...args) as { total: number; beforePivot: number };
    const shown = [...before, ...from];
    const rows = parent ? [parent, ...shown] : shown;
    // One read of every shown message's parties, not one per row (a thread shows up to 202).
    const threadContacts = recordContacts(
      db,
      rows.map((r) => r.id),
    );
    const items = rows.map((r): SlackThreadItem => {
      const self = r.direction === 'outgoing';
      const senderValue =
        (JSON.parse(r.participants) as SlackParticipant[]).find((p) => p.role === 'sender')?.party.value ?? null;
      return {
        id: r.id,
        sender: self ? 'Me' : clean(r.sender ?? senderValue ?? ''),
        self,
        preview: clean(r.preview),
        timestamp: r.timestamp,
        contact: self || !senderValue ? null : (threadContacts.get(r.id)?.contactOf(senderValue) ?? null),
        current: r.id === id,
        parent: r.ts === m.threadTs,
      };
    });
    const earlier = counts.beforePivot - before.length;
    thread = {
      items,
      parentImported: !!parent,
      missingReplies: Math.max(0, (parent?.replyCount ?? counts.total) - counts.total),
      earlier,
      later: counts.total - earlier - shown.length,
    };
  }
  const conversationName = m.kind === 'channel' || m.kind === 'private' ? `#${m.name.replace(/^#/, '')}` : m.name;
  const reactions = JSON.parse(m.reactions) as SlackReaction[];
  const emoji = slackRecordEmoji(db, account.id, m.bodyMd, reactions);
  const detail: SlackDetail = {
    id,
    source: 'slack',
    accountId: account.id,
    accountLabel: clean(account.label ?? account.account_key),
    timestamp: m.timestamp,
    context: m.context,
    title: m.title,
    preview: m.preview,
    bodyMd: m.bodyMd,
    bodyFormat: m.bodyFormat,
    bodyStatus: m.bodyStatus,
    direction: m.direction,
    conversation: {
      name: clean(conversationName),
      kind: m.kind,
      contact: m.kind === 'im' ? directCounterpart(contacts.parties) : null,
    },
    participants,
    editedAt: m.editedAt,
    system: m.system === 1,
    mentionsSelf: m.mentionsSelf === 1,
    reactions: slackReactionItems(db, account.id, reactions),
    attachments: attachments.map((a) => ({ ...normalizeInspectionFile(a), link: slackExternalLink(a.link) })),
    thread,
    deepLinkUri: m.deepLink,
    ...(emoji ? { emoji } : {}),
    enabled: !!getSourceConnection(db, account.id).enabled,
    fields: [
      { label: 'Stored ID', value: record.id },
      { label: 'Conversation ID', value: clean(m.conversationId) },
      { label: 'Message timestamp', value: m.ts },
      { label: 'Thread', value: m.threadTs ?? 'Not in a thread' },
      { label: 'Source revision', value: String(record.revision) },
      { label: 'Sent', value: iso(m.timestamp) },
      { label: 'Edited', value: iso(m.editedAt) },
      { label: 'Subtype', value: m.subtype ?? 'None' },
    ],
  };
  // The user's unresolved and failed reaction requests (add-emoji-reactions-and-picker D2), as Chat shows them.
  return withReactionRequests(detail, reactionRequestsFor(db, [id]).get(id));
}

/**
 * Who reacted, by the name their Slack profile shows ("You" for the user, the
 * user ID when Brief has not seen the profile): profile names, observed like a
 * message sender's, never a verified Contact name.
 */
export function slackReactionNames(
  db: Db,
  accountId: string,
  reactions: readonly SlackReaction[],
): { me: string | null; names: Map<string, string | null> } {
  const me = slackAccount(db, accountId)?.user_id ?? null,
    names = new Map<string, string | null>();
  const ids = [
    ...new Set(reactions.flatMap((r) => r.users ?? []).map((handle) => handle.slice(handle.lastIndexOf(':') + 1))),
  ];
  for (let offset = 0; offset < ids.length; offset += 400) {
    const chunk = ids.slice(offset, offset + 400);
    for (const row of db
      .prepare(
        `SELECT user_id,coalesce(display_name,real_name) name FROM slack_profiles WHERE account_id=? AND user_id IN (${chunk.map(() => '?').join(',')})`,
      )
      .all(accountId, ...chunk) as { user_id: string; name: string | null }[])
      names.set(row.user_id, row.name);
  }
  return { me, names };
}
export function slackReactionItems(
  db: Db,
  accountId: string,
  reactions: readonly SlackReaction[],
  lookup = slackReactionNames(db, accountId, reactions),
): SlackReactionItem[] {
  const { me, names } = lookup;
  return reactions.map((r) => ({
    emoji: clean(r.emoji),
    count: r.count,
    self: r.self,
    by: (r.users ?? []).map((handle) => {
      const userId = handle.slice(handle.lastIndexOf(':') + 1);
      return userId === me ? 'You' : clean(names.get(userId) ?? userId);
    }),
  }));
}
