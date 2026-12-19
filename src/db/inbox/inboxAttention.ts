/** Local Inbox policy and held evidence. No acquisition, Search or model reads. */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import {
  ATTENTION_LEVELS,
  MESSAGE_ATTENTION_TYPES,
  MESSAGE_ATTENTION_LABELS,
  supportsMessageAttention,
  attentionSourceLabel,
  attentionSection,
  decidingReason,
  type AttentionLevel,
  type AttentionPolicy,
  type InboxAttentionCount,
  type MessageAttentionType,
  type AttentionBucket,
  type RecordAttention,
} from '../../shared/web/attention';
import type { InboxSource, InspectionItem } from '../../shared/web/sourceInspection';
import type { LevelSource } from '../../shared/web/contactManagement';
import { effectiveLevelSql, contactAttentionOf } from '../contacts/contactGroups';
import { contactKindSql } from '../contacts/contactEntityKind';
import { ownAddresses } from '../contacts/ownAddresses';
import { CHAT_ADAPTERS } from '../chat/adapters/inboxFacts';
import {
  INBOX_NATIVE_COLUMN,
  INBOX_TABLE,
  INBOX_WHERE,
  inboxHeldWhere,
  visibleInboxAccounts,
  isInboxSource,
  listWhere,
  type InboxAccount,
  type InboxFilter,
} from './inboxMembership';
import { stmt } from '../statements';
import { readStateParams } from './recordReadState';
import { getSourceRecord } from '../source/sourceRecords';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { requireSource } from '../../source/contract';
import { decodeAttentionCursor, encodeAttentionCursor, decodeCursor, encodeCursor } from '../_cursor';
import { sourceAttentionSql } from './attentionSourceFacts';
import { starredMessageRecordsSql } from './inboxStarEvidence';
import { conversationAttentionSql } from './attentionConversationRules';
import { appleMailRoleMailboxKeys } from '../apple/appleMailMailboxRole';
import { OUTLOOK_HELD_SQL } from '../outlook-mail/outlookMail';
import { sentWhereSql } from './inboxSentRule';
import { conversationAnsweredSql, conversationDoneSql } from './conversationDone';
import { PRIORITY_MATCHES_SQL, PRIORITY_MATCHING_ON_SQL, activePriorityMatchesSql } from './priorities';

export function attentionPolicy(db: Db): AttentionPolicy {
  const rows = db.prepare('SELECT type,source,level FROM inbox_message_attention ORDER BY type,source').all() as Array<{
    type: MessageAttentionType;
    source: InboxSource | 'all';
    level: AttentionLevel;
  }>;
  return {
    revision: db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get() as number,
    messages: MESSAGE_ATTENTION_TYPES.map((type) => ({
      type,
      level: rows.find((r) => r.type === type && r.source === 'all')!.level,
      overrides: Object.fromEntries(
        rows.filter((r) => r.type === type && r.source !== 'all').map((r) => [r.source, r.level]),
      ),
    })),
  };
}
/** Null resets only an exception. Presentation mode never changes these rows. */
export function setMessageAttention(
  db: Db,
  type: MessageAttentionType,
  source: InboxSource | 'all',
  level: AttentionLevel | null,
): void {
  requireSource(MESSAGE_ATTENTION_TYPES.includes(type), 'invalid-attention-type');
  requireSource(
    source === 'all' || (isInboxSource(source) && supportsMessageAttention(type, source)),
    'unsupported-attention-source',
  );
  requireSource(level === null ? source !== 'all' : ATTENTION_LEVELS.includes(level), 'invalid-attention-level');
  db.transaction(() => {
    if (level === null) db.prepare('DELETE FROM inbox_message_attention WHERE type=? AND source=?').run(type, source);
    else
      db.prepare(
        `INSERT INTO inbox_message_attention(type,source,level) VALUES(?,?,?) ON CONFLICT(type,source) DO UPDATE SET level=excluded.level WHERE level<>excluded.level`,
      ).run(type, source, level);
  }).immediate();
}
const BITS: Record<MessageAttentionType, number> = {
  direct: 1,
  mentions: 2,
  replies: 4,
  group: 8,
  cc: 16,
  broadcasts: 32,
};
export function attentionParams(
  db: Db,
  now = Date.now(),
): {
  attentionOwn: string;
  attentionNow: string;
  attentionMailOutgoing: string;
  attentionMailSent: string;
} {
  const mailAccounts = visibleInboxAccounts(db)
    .filter((a) => a.source === 'apple-mail')
    .map((a) => a.id);
  return {
    attentionOwn: JSON.stringify([...new Set(ownAddresses(db).map((a) => a.trim().toLowerCase()))]),
    attentionNow: String(now),
    attentionMailOutgoing: JSON.stringify([
      ...appleMailRoleMailboxKeys(db, 'sent', mailAccounts),
      ...appleMailRoleMailboxKeys(db, 'drafts', mailAccounts),
    ]),
    // sentWhereSql's Apple Mail rule: the Sent tab's mailboxes, never Drafts.
    attentionMailSent: JSON.stringify(appleMailRoleMailboxKeys(db, 'sent', mailAccounts)),
  };
}
const ownSql = 'SELECT value FROM json_each(@attentionOwn)';
/** Each mail source's participant and header tables' prefix. */
const MAIL_PREFIX = { gmail: 'gmail', 'apple-mail': 'apple_mail', 'outlook-mail': 'outlook_mail' } as const;
/** Type facts use native stored structure, never prose or a guessed sender. */
export function messageFactsSql(source: InboxSource): Partial<Record<MessageAttentionType, string>> {
  if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail') {
    const prefix = MAIL_PREFIX[source],
      party = `${prefix}_message_participants`;
    const selfTo = `EXISTS(SELECT 1 FROM ${party} p WHERE p.record_id=m.record_id AND p.role='to' AND p.kind='email' AND lower(trim(p.value)) IN (${ownSql}))`;
    const otherTo = `EXISTS(SELECT 1 FROM ${party} p WHERE p.record_id=m.record_id AND p.role='to' AND (p.kind<>'email' OR lower(trim(p.value)) NOT IN (${ownSql})))`;
    return {
      direct: `(${selfTo} AND NOT ${otherTo})`,
      group: `(${selfTo} AND ${otherTo})`,
      cc: `(NOT ${selfTo} AND EXISTS(SELECT 1 FROM ${party} p WHERE p.record_id=m.record_id AND p.role='cc' AND p.kind='email' AND lower(trim(p.value)) IN (${ownSql})))`,
      broadcasts: `EXISTS(SELECT 1 FROM ${prefix}_message_headers h WHERE h.record_id=m.record_id AND lower(trim(h.name))='list-id' AND length(trim(h.value))>0)`,
      replies: `(m.thread_id IS NOT NULL AND EXISTS(SELECT 1 FROM ${INBOX_TABLE[source]} earlier JOIN source_records er ON er.id=earlier.record_id
    WHERE earlier.account_id=m.account_id AND earlier.thread_id=m.thread_id AND earlier.timestamp<m.timestamp AND er.state='live'${source === 'outlook-mail' ? ' AND earlier.held=1' : ''}
     AND EXISTS(SELECT 1 FROM ${party} p WHERE p.record_id=earlier.record_id AND p.role='sender' AND p.kind='email' AND lower(trim(p.value)) IN (${ownSql}))))`,
    };
  }
  return CHAT_ADAPTERS[source].messageFacts;
}
function senderRowsSql(recordWhere = 'p.record_id=m.record_id'): string {
  return `FROM source_participant_identifiers p JOIN source_records sr ON sr.id=p.record_id AND sr.revision=p.source_revision
  JOIN contact_identity_holders h ON h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value JOIN contacts ac ON ac.id=h.contact_id
  WHERE ${recordWhere} AND p.role='sender' AND p.self=0 AND p.resource=0`;
}
/** One record's sender setting through its own holders: the per-record rule, kept for bounded reads. */
function senderLevelSql(db: Db): string {
  const level = effectiveLevelSql('ac', contactKindSql('ac', db), db);
  // Shared identity holders: strongest effective holder, not an arbitrary person.
  return `coalesce((SELECT CASE min(CASE ${level} WHEN 'forward' THEN 0 WHEN 'usual' THEN 1 ELSE 2 END)
   WHEN 0 THEN 'always' WHEN 1 THEN 'priorities' WHEN 2 THEN 'never' END ${senderRowsSql()}),
   (SELECT unknown_attention FROM contact_priority_defaults WHERE id=1))`;
}
const liveSql = `EXISTS(SELECT 1 FROM source_records ar WHERE ar.id=m.record_id AND ar.state='live')`;
/** Rows that can be candidates whatever their sender: Inbox members, and held Slack a sender's Always can promote. */
function senderScopeSql(source: InboxSource): string {
  return source === 'slack'
    ? `(${liveSql} AND ((${CHAT_ADAPTERS.slack.attentionIncomingSql}) OR (${INBOX_WHERE.slack})))`
    : `(${liveSql} AND (${INBOX_WHERE[source]}))`;
}
/** `sender` is the per-record rule unless a whole-account read passes senderLevels' lookup. */
export function attentionSql(
  db: Db,
  source: InboxSource,
  policy = attentionPolicy(db),
  sender = senderLevelSql(db),
): {
  sender: string;
  mask: string;
  incomplete: string;
  candidate: string;
  muted: string;
  conversation: string;
  conversationExplicit: string;
  messageStar: string;
  nextChangeAt: string;
  incoming: string;
  always: string;
  answered: string;
  done: string;
  priorityMatch: string;
  alwaysWait: string;
  waiting: string;
  doneHidden: string;
} {
  const facts = messageFactsSql(source);
  const sourceFacts = sourceAttentionSql(source),
    conversation = conversationAttentionSql(source);
  const matched = (level: AttentionLevel) =>
    policy.messages
      .filter((r) => (r.overrides[source] ?? r.level) === level && facts[r.type])
      .map((r) => `(${facts[r.type]})`)
      .join(' OR ') || '0';
  // The user's own mail by its sender, for the folder-based sources (Apple Mail and Outlook Mail): a sent message filed
  // anywhere but Sent is still the user's. @attentionOwn is ownAddresses, which includes every verified Microsoft address.
  const ownSender = (participants: string) =>
    `NOT EXISTS(SELECT 1 FROM ${participants} self WHERE self.record_id=m.record_id
        AND self.role='sender' AND self.kind='email' AND lower(trim(self.value)) IN (${ownSql}))`;
  const incoming =
    source === 'gmail'
      ? '(m.provider_sent=0 AND m.provider_draft=0)'
      : source === 'outlook-mail'
        ? // Outlook's provider_sent is the Sent Items folder only, and only a held folder is in Brief's Inbox views.
          `(m.provider_sent=0 AND m.provider_draft=0 AND ${OUTLOOK_HELD_SQL} AND ${ownSender('outlook_mail_message_participants')})`
        : source === 'apple-mail'
          ? `(m.mailbox_key NOT IN (SELECT value FROM json_each(@attentionMailOutgoing))
      AND ${ownSender('apple_mail_message_participants')})`
          : CHAT_ADAPTERS[source].attentionIncomingSql;
  const promoted = `(${incoming} AND (${conversation.level}='always' OR ${sourceFacts.messageStar}=1
    ${source === 'slack' ? `OR ${sender}='always' OR ${matched('always')}` : ''}))`;
  const candidate = `(${liveSql} AND ((${INBOX_WHERE[source]}) OR ${promoted}))`;
  // At least one effective Always: the sender, the conversation, an exact-message star (message-type rules affect candidacy and Never vetoes).
  const always = `(${sender}='always' OR coalesce(${conversation.level}='always',0) OR coalesce(${sourceFacts.messageStar},0)=1)`;
  const incomplete = [
    `NOT EXISTS(SELECT 1 FROM source_participant_identifiers p JOIN source_records sr ON sr.id=p.record_id AND sr.revision=p.source_revision WHERE p.record_id=m.record_id AND p.role='sender' AND (p.self=1 OR EXISTS(SELECT 1 FROM contact_identity_holders known WHERE known.identity_kind=p.identity_kind AND known.identity_value=p.identity_value)))`,
  ];
  if (source === 'slack') {
    incomplete.push(...CHAT_ADAPTERS.slack.attentionIncompleteSql);
  }
  if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail')
    incomplete.push('json_array_length(@attentionOwn)=0');
  return {
    sender,
    mask: Object.entries(facts)
      .map(([type, sql]) => `CASE WHEN ${sql} THEN ${BITS[type as MessageAttentionType]} ELSE 0 END`)
      .join('+'),
    incomplete: `(${incomplete.join(' OR ')})`,
    candidate,
    muted: `(${sender}='never' OR coalesce(${conversation.level}='never',0) OR ${matched('never')})`,
    conversation: conversation.level,
    // The user's explicit conversation rule, as against a source/local conversation star or a source mute.
    conversationExplicit: `(${conversation.override} IS NOT NULL)`,
    messageStar: sourceFacts.messageStar,
    nextChangeAt: sourceFacts.nextChangeAt,
    ...turnSql(source, incoming, always),
  };
}
/**
 * The priority path's input (add-inbox-priorities D6), 0 or 1: matching is on, and row `m` has a stored match with an
 * active priority (one with a group position). A match with a priority that is not active does not count.
 */
const PRIORITY_MATCH_SQL = `(${PRIORITY_MATCHING_ON_SQL} AND EXISTS(SELECT 1 FROM ${activePriorityMatchesSql('m')}))`;
/** The order value of a message with no time: below every held time (the Inbox lists' own floor). */
const NO_TIME = -8640000000000001;
/** Below NO_TIME: "nothing answers or covers this conversation", so a message with no time can still wait. */
const NOTHING = NO_TIME - 1;
/*
 * The turn test (prioritized-attention-by-turn D2-D4, add-inbox-priorities D6), per row `m`. The conversation is the
 * one the list groups by (account plus native conversation, or the record itself when that is empty). `answered`: a
 * held message of the user that the Sent tab lists (sentWhereSql and inboxHeldWhere, so for Slack no system message)
 * is in the conversation and later than `m` (one at the same time is not later, D2), or the reply mark of a reply sent
 * in Brief covers `m` (add-inbox-priorities D6). `done`: the conversation's Done mark is at or after `m`'s time (a mark
 * covers what is not later than it).
 * `alwaysWait`: an Always fact and no reply. `priorityMatch`: the priority path, which a reply does not clear. A message
 * waits when it is incoming, not done, and `alwaysWait` or `priorityMatch` holds; `doneHidden` is the same message when
 * a Done mark covers it (in no section). A message with no time sorts at NO_TIME: any sent message with a time answers
 * it, and it waits while nothing does. Each part is 0 or 1, never NULL, so a featured row is in exactly one section
 * or done.
 */
function turnSql(
  source: InboxSource,
  incoming: string,
  always: string,
): {
  incoming: string;
  always: string;
  answered: string;
  done: string;
  priorityMatch: string;
  alwaysWait: string;
  waiting: string;
  doneHidden: string;
} {
  const native = INBOX_NATIVE_COLUMN[source],
    time = `coalesce(m.timestamp,${NO_TIME})`;
  // The bare native column, so the (account_id, <native>, timestamp) indexes serve the lookup. When `m` has no
  // native value it is its own conversation: NULL matches nothing, and no reply can follow it (D4).
  const lastSent = `(SELECT max(s.timestamp) FROM ${INBOX_TABLE[source]} s WHERE s.account_id=m.account_id
    AND s.${native}=nullif(m.${native},'')
    AND ${sentWhereSql(source, 's')}
    AND ${inboxHeldWhere(source, 's')})`;
  // The reply mark answers before the next source check holds the sent message; it covers what is not later than it.
  const replyMark = `coalesce(${conversationAnsweredSql(source)},${NOTHING})>=${time}`;
  const answered = `(coalesce(${lastSent},${NOTHING})>${time} OR ${replyMark})`,
    done = `(coalesce(${conversationDoneSql(source)},${NOTHING})>=${time})`,
    isIncoming = `coalesce((${incoming}),0)`,
    isAlways = `coalesce((${always}),0)`,
    alwaysWait = `(${isAlways}<>0 AND NOT ${answered})`,
    wouldWait = `(${alwaysWait} OR ${PRIORITY_MATCH_SQL})`;
  return {
    incoming: `(${isIncoming}<>0)`,
    always: `(${isAlways}<>0)`,
    answered,
    done,
    priorityMatch: PRIORITY_MATCH_SQL,
    alwaysWait,
    waiting: `(${isIncoming}<>0 AND NOT ${done} AND ${wouldWait})`,
    doneHidden: `(${isIncoming}<>0 AND ${done} AND ${wouldWait})`,
  };
}
/*
 * The sender's setting for whole-account reads (refactoring-roadmap-2026-10 D3,
 * gstack-shortcut(dec-attention-three-step)). The per-record rule runs a
 * correlated holder lookup, with the Contact kind rule inside it, for every
 * candidate row: 6.8 s at median for the counts on the real profile. Instead:
 *  1. one walk per visible account, from the account's own index, reads the
 *     sender holders of every row that can be a candidate (senderScopeSql);
 *  2. each distinct Contact's effective setting is resolved once, by the same
 *     SQL rule as the per-record one (effectiveLevelSql with contactKindSql);
 *  3. the statement looks each row up in record-id lists bound as JSON
 *     parameters, so no row runs a sender subquery.
 * A row in no list takes the most common setting. The reader's connection is
 * read-only, so there is no temp table. Callers read inside one transaction,
 * as the reader does, so what is kept and the statement see the same state.
 *
 * What is kept, and until when:
 *  - Step 1's holders, per account, until the policy revision or that
 *    account's attention revision moves (migration 067's triggers: holders,
 *    identities, redirects, profiles, groups, favorites and defaults move the
 *    policy; the account's records, message rows, participant identities and
 *    Slack catalog rows move the account). A Slack check therefore re-walks
 *    Slack only, not Gmail.
 *  - Step 2's ranks and the bound lists, until this connection or another one
 *    commits anything (PRAGMA data_version, total_changes()): the Contact kind
 *    rule counts records across every account and reads connection state, which
 *    no single revision covers.
 */
const RANKED: readonly AttentionLevel[] = ['always', 'priorities', 'never'];
interface SenderLevels {
  sql: string;
  params: Record<string, string>;
}
interface SenderMemo {
  key: string;
  contacts: Map<string, number>;
  fallback: number | null;
  levels: Map<string, SenderLevels>;
}
interface HeldHolders {
  stamp: string;
  holders: Map<string, string[]>;
}
const senderMemos = new WeakMap<Db, SenderMemo>();
const holderMemos = new WeakMap<Db, Map<string, HeldHolders>>();
function senderMemo(db: Db): SenderMemo {
  const key = `${db.pragma('data_version', { simple: true }) as number}:${(stmt(db, 'SELECT total_changes() n').get() as { n: number }).n}`;
  let memo = senderMemos.get(db);
  if (memo?.key !== key) {
    memo = { key, contacts: new Map(), fallback: null, levels: new Map() };
    senderMemos.set(db, memo);
  }
  return memo;
}
/**
 * Drop what is kept, so the next read resolves its senders again (the hot-read
 * probe's timings). `contacts` keeps step 1's holders, as a commit to another
 * account does.
 */
export function forgetSenderLevels(db: Db, scope: 'all' | 'contacts' = 'all'): void {
  senderMemos.delete(db);
  if (scope === 'all') holderMemos.delete(db);
}
/** Step 2: each Contact's rank (0 Always, 1 By priority, 2 Never), once per Contact. */
function rankContacts(db: Db, memo: SenderMemo, ids: readonly string[]): void {
  const missing = ids.filter((id) => !memo.contacts.has(id));
  if (!missing.length) return;
  const read =
    db.prepare(`SELECT ac.id,CASE ${effectiveLevelSql('ac', contactKindSql('ac', db), db)} WHEN 'forward' THEN 0 WHEN 'usual' THEN 1 ELSE 2 END rank
  FROM contacts ac WHERE ac.id IN (SELECT value FROM json_each(?))`);
  for (let i = 0; i < missing.length; i += 200)
    for (const row of read.all(JSON.stringify(missing.slice(i, i + 200))) as Array<{ id: string; rank: number }>)
      memo.contacts.set(row.id, row.rank);
}
const SENDER_HOLDERS = (
  source: InboxSource,
): string => `SELECT m.record_id id,ac.id contactId FROM ${INBOX_TABLE[source]} m
  LEFT JOIN source_participant_identifiers p ON p.record_id=m.record_id AND p.role='sender' AND p.self=0 AND p.resource=0
  LEFT JOIN source_records sr ON sr.id=p.record_id AND sr.revision=p.source_revision
  LEFT JOIN contact_identity_holders h ON sr.id IS NOT NULL AND h.identity_kind=p.identity_kind AND h.identity_value=p.identity_value
  LEFT JOIN contacts ac ON ac.id=h.contact_id`;
/** Step 1's statement: the sender holders of every row of one account that can be a candidate. */
function senderHoldersSql(source: InboxSource): string {
  return `${SENDER_HOLDERS(source)}
  WHERE ${listWhere(source, { unread: false, where: senderScopeSql(source) })}`;
}
/**
 * Step 1's second statement: the sender holders of the rows an exact-message star can promote whatever their
 * membership (an archived starred message; complete-uat-ws03 D10), sought from the account's star evidence, so the
 * whole-account rule mutes a starred message from a Never sender as the per-record rule does. A row the walk already
 * read repeats with the same holders.
 */
function starredSenderHoldersSql(source: InboxSource): string {
  const recordMailStars =
    source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail'
      ? ` UNION ALL SELECT b.identity_id FROM inbox_mail_stars b WHERE b.account_id=@account AND b.identity_kind='record'`
      : '';
  return `${SENDER_HOLDERS(source)}
  WHERE m.record_id IN (${starredMessageRecordsSql(source)}${recordMailStars}) AND +m.account_id=@account AND ${liveSql}`;
}
/** Step 1, kept per account: every row that can be a candidate, with its sender's holder Contacts. */
function accountHolders(db: Db, account: InboxAccount): Map<string, string[]> {
  // Read before the walk: a commit between them leaves an older stamp, so the next read walks again.
  const stamp = JSON.stringify(
    stmt(
      db,
      `SELECT (SELECT revision FROM inbox_attention_policy WHERE id=1) policy,
  (SELECT revision FROM inbox_attention_accounts WHERE account_id=?) account`,
    ).get(account.id),
  );
  let held = holderMemos.get(db);
  if (!held) {
    held = new Map();
    holderMemos.set(db, held);
  }
  const kept = held.get(account.id);
  if (kept?.stamp === stamp) return kept.holders;
  const holders = new Map<string, string[]>();
  const walked = new Set<string>();
  for (const sql of [senderHoldersSql(account.source), starredSenderHoldersSql(account.source)]) {
    const seen = new Set<string>();
    for (const { id, contactId } of db.prepare(sql).all({ account: account.id }) as Array<{
      id: string;
      contactId: string | null;
    }>) {
      // A starred row the walk already read keeps its holders once.
      if (walked.has(id)) continue;
      seen.add(id);
      const ids = holders.get(id) ?? [];
      if (contactId !== null) ids.push(contactId);
      holders.set(id, ids);
    }
    for (const id of seen) walked.add(id);
  }
  held.set(account.id, { stamp, holders });
  return holders;
}
function accountSenderRanks(db: Db, memo: SenderMemo, account: InboxAccount): Map<string, number> {
  const holders = accountHolders(db, account);
  rankContacts(db, memo, [...new Set([...holders.values()].flat())]);
  // No committed holder: the Unknown default, as the per-record rule's coalesce.
  memo.fallback ??=
    (db
      .prepare(
        `SELECT CASE unknown_attention WHEN 'always' THEN 0 WHEN 'priorities' THEN 1 ELSE 2 END FROM contact_priority_defaults WHERE id=1`,
      )
      .pluck()
      .get() as number | undefined) ?? 2;
  const ranks = new Map<string, number>();
  for (const [id, ids] of holders) {
    let rank = ids.length ? 2 : memo.fallback;
    for (const contactId of ids) rank = Math.min(rank, memo.contacts.get(contactId) ?? 2);
    ranks.set(id, rank);
  }
  return ranks;
}
/** Step 3: the sender expression and its parameters for rows of `accounts`, all of one source. */
export function senderLevels(db: Db, accounts: readonly InboxAccount[]): SenderLevels {
  const memo = senderMemo(db),
    key = JSON.stringify(accounts.map((a) => a.id));
  const held = memo.levels.get(key);
  if (held) return held;
  const lists: string[][] = [[], [], []];
  for (const account of accounts) for (const [id, rank] of accountSenderRanks(db, memo, account)) lists[rank]!.push(id);
  // The most common setting needs no list; the other two are each read once per statement.
  const listed = [0, 1, 2].sort((a, b) => lists[b]!.length - lists[a]!.length || a - b),
    rest = listed.shift()!;
  const levels: SenderLevels = {
    sql: `(CASE ${listed.map((rank) => `WHEN m.record_id IN (SELECT value FROM json_each(@attentionSender${rank})) THEN '${RANKED[rank]}'`).join(' ')} ELSE '${RANKED[rest]}' END)`,
    params: Object.fromEntries(listed.map((rank) => [`attentionSender${rank}`, JSON.stringify(lists[rank])])),
  };
  memo.levels.set(key, levels);
  return levels;
}
/**
 * A Prioritized section's rows as a list filter. `done` is not a section: it is the done-hidden rows that Needs your
 * attention would list without their Done mark (add-inbox-priorities D6), which the done reads count (D8).
 */
export function prioritizedFilter(
  db: Db,
  source: InboxSource,
  bucket: AttentionBucket | 'done',
  unread = false,
  now = Date.now(),
): InboxFilter {
  const params = attentionParams(db, now),
    sender = senderLevels(
      db,
      visibleInboxAccounts(db).filter((a) => a.source === source),
    );
  const sql = attentionSql(db, source, attentionPolicy(db), sender.sql);
  return {
    unread,
    where:
      bucket === 'muted'
        ? `${sql.candidate} AND ${sql.muted}`
        : bucket === 'attention'
          ? `${sql.candidate} AND NOT ${sql.muted} AND ${sql.waiting}`
          : bucket === 'done'
            ? `${sql.candidate} AND NOT ${sql.muted} AND ${sql.doneHidden}`
            : // A done message that would wait is in no section (add-inbox-priorities D6).
              `${sql.candidate} AND NOT ${sql.muted} AND NOT ${sql.waiting} AND NOT ${sql.doneHidden}`,
    params: { ...params, ...sender.params },
  };
}
/** Reasons decorate at most the bounded returned page; SQL selects the bucket first. */
interface ReasonRow {
  id: string;
  sender: AttentionLevel;
  mask: number;
  incomplete: number;
  conversation: AttentionLevel | null;
  conversationExplicit: number;
  messageStar: number | null;
  nextChangeAt: number | null;
  /** The turn facts, from the same SQL as the section reads (attentionSql). */
  incoming: number;
  answered: number;
  done: number;
}
/** One stored match of a record, with its priority, as RecordAttention.priorities lists it. */
interface MatchRow {
  id: string;
  priorityId: string;
  text: string;
  todayMarkedAt: number | null;
  groupPosition: number | null;
}
/** Read facts and sender holders once per source, then resolve every distinct Contact once. */
function recordAttentions(
  db: Db,
  targets: readonly { source: InboxSource; id: string }[],
  now = Date.now(),
): Map<string, RecordAttention> {
  const result = new Map<string, RecordAttention>();
  if (!targets.length) return result;
  const policy = attentionPolicy(db),
    params = attentionParams(db, now);
  const bySource = new Map<InboxSource, string[]>();
  for (const target of targets) {
    const ids = bySource.get(target.source) ?? [];
    ids.push(target.id);
    bySource.set(target.source, ids);
  }
  const facts = new Map<string, ReasonRow>(),
    holders = new Map<string, string[]>(),
    names = new Map<string, string>(),
    matches = new Map<string, MatchRow[]>();
  for (const [source, ids] of bySource) {
    const sql = attentionSql(db, source, policy),
      recordIds = JSON.stringify(ids);
    const rows = db
      .prepare(
        `SELECT m.record_id id,${sql.sender} sender,${sql.mask} mask,${sql.incomplete} incomplete,
        ${sql.conversation} conversation,${sql.conversationExplicit} conversationExplicit,${sql.messageStar} messageStar,${sql.nextChangeAt} nextChangeAt,
        ${sql.incoming} incoming,${sql.answered} answered,${sql.done} done
   FROM ${INBOX_TABLE[source]} m WHERE m.record_id IN (SELECT value FROM json_each(@recordIds))`,
      )
      .all({ ...params, recordIds }) as ReasonRow[];
    for (const row of rows) facts.set(row.id, row);
    const senderRows = db
      .prepare(
        `SELECT DISTINCT p.record_id id,ac.id contactId,ac.display_name name
   ${senderRowsSql('p.record_id IN (SELECT value FROM json_each(?))')}
   ORDER BY ac.display_name COLLATE NOCASE,ac.id`,
      )
      .all(recordIds) as Array<{ id: string; contactId: string; name: string }>;
    for (const row of senderRows) {
      const ids = holders.get(row.id) ?? [];
      ids.push(row.contactId);
      holders.set(row.id, ids);
      names.set(row.contactId, row.name);
    }
    // Every match while matching is on: active priorities in group order, then the others by quadrant and rank.
    const matchRows = db
      .prepare(
        `SELECT pa.record_id id,p.id priorityId,p.text text,p.today_marked_at todayMarkedAt,p.group_position groupPosition
   FROM ${PRIORITY_MATCHES_SQL} AND pa.record_id IN (SELECT value FROM json_each(?)) AND ${PRIORITY_MATCHING_ON_SQL}
   ORDER BY p.group_position IS NULL,p.group_position,p.quadrant,p.rank`,
      )
      .all(recordIds) as MatchRow[];
    for (const row of matchRows) matches.set(row.id, [...(matches.get(row.id) ?? []), row]);
  }
  const contactIds = [...new Set([...holders.values()].flat())];
  // A shared identity can have many holders. Keep every IN list below SQLite's
  // variable limit without returning to one query per message.
  const contacts = contactAttentionOf(db, contactIds.slice(0, 200));
  for (let i = 200; i < contactIds.length; i += 200)
    for (const [id, attention] of contactAttentionOf(db, contactIds.slice(i, i + 200))) contacts.set(id, attention);
  for (const { source, id } of targets) {
    const row = facts.get(id);
    if (!row) continue;
    const ids = holders.get(id) ?? [],
      matched = matches.get(id) ?? [],
      resolved = ids.map((contactId) => contacts.get(contactId)).filter((c) => c?.level === row.sender);
    const senderLabel =
      ids.length > 1 ? 'Shared sender' : resolved[0] ? attentionSourceLabel(resolved[0].source) : 'Unknown contact';
    // One holder: its provenance. No holder: the Unknown contacts default applies (senderLevels' fallback).
    const provenance: LevelSource | undefined =
      ids.length === 1 ? resolved[0]?.source : ids.length === 0 ? { kind: 'unknown' } : undefined;
    const reasons: RecordAttention['reasons'] = [
      {
        type: 'sender',
        level: row.sender,
        label: senderLabel,
        ...(provenance ? { source: provenance } : {}),
        ...(ids.length > 1 ? { shared: true as const } : {}),
      },
      ...(row.conversation
        ? [
            {
              type: 'conversation' as const,
              level: row.conversation,
              label: row.conversation === 'never' ? 'Muted conversation' : 'Conversation setting',
              explicit: !!row.conversationExplicit,
            },
          ]
        : []),
      ...(row.messageStar
        ? [{ type: 'message-star' as const, level: 'always' as const, label: 'Starred message' }]
        : []),
      ...policy.messages
        .filter((r) => (row.mask & BITS[r.type]) !== 0)
        .map((r) => ({
          type: r.type,
          level: r.overrides[source] ?? r.level,
          label: MESSAGE_ATTENTION_LABELS[r.type],
        })),
    ];
    // The reasons hold every effective setting (sender, conversation, star, matched types), as attentionSql's
    // `muted` and `always` read them.
    const levels = reasons
      .filter((r) => r.level !== 'always' || ['sender', 'conversation', 'message-star'].includes(r.type))
      .map((r) => r.level);
    // Each match with an active priority, in group order: the priority path (add-inbox-priorities D6). By priority,
    // so it is neither an Always nor a Never fact.
    const active = matched.filter((m) => m.groupPosition !== null);
    reasons.push(
      ...active.map((m) => ({
        type: 'priority' as const,
        level: 'priorities' as const,
        label: m.text,
        priorityId: m.priorityId,
      })),
    );
    const bucket = attentionSection({
      levels,
      incoming: !!row.incoming,
      answered: !!row.answered,
      done: !!row.done,
      priorityMatch: active.length > 0,
    });
    result.set(id, {
      bucket,
      deciding: decidingReason({
        bucket,
        reasons,
        answered: !!row.answered,
        done: !!row.done,
        incoming: !!row.incoming,
      }),
      // The record's sender holders in name order (then id), so the name is the first id's Contact; several holders
      // mean a shared sender.
      sender: ids.length ? { contactIds: [...ids], name: names.get(ids[0]!) ?? '' } : null,
      incomplete: !!row.incomplete,
      nextChangeAt: row.nextChangeAt,
      reasons,
      priorities: matched.map((m) => ({
        id: m.priorityId,
        text: m.text,
        today: m.todayMarkedAt !== null,
        active: m.groupPosition !== null,
      })),
    });
  }
  return result;
}
export function recordAttention(db: Db, source: InboxSource, id: string, now = Date.now()): RecordAttention | null {
  return recordAttentions(db, [{ source, id }], now).get(id) ?? null;
}
/** Decorate only the bounded rows the caller will actually return. */
export function decorateAttentionRows(db: Db, rows: InspectionItem[], now = Date.now()): InspectionItem[] {
  if (!rows.length) return rows;
  for (const row of rows) requireSource(isInboxSource(row.source), 'invalid-inbox-source');
  const reasons = recordAttentions(
    db,
    rows.map((row) => ({ source: row.source as InboxSource, id: row.id })),
    now,
  );
  return rows.map((row) => {
    return { ...row, attention: reasons.get(row.id)! };
  });
}
export function inboxAttentionCounts(
  db: Db,
  filter: { unread?: boolean; source?: InboxSource; accountId?: string } = {},
  now = Date.now(),
): InboxAttentionCount[] {
  const policy = attentionPolicy(db),
    params = attentionParams(db, now);
  const accounts = visibleInboxAccounts(db).filter(
    (a) => (!filter.source || a.source === filter.source) && (!filter.accountId || a.id === filter.accountId),
  );
  if (!accounts.length) return [];
  const generation = attentionGeneration(db, filter, now);
  return accounts.map((account) => {
    const { id, source } = account,
      sender = senderLevels(db, [account]),
      sql = attentionSql(db, source, policy, sender.sql);
    const row = db
      .prepare(attentionCountSql(source, sql, filter.unread === true))
      .get({ ...readStateParams(id, now), ...params, ...sender.params }) as {
      count: number;
      caughtUp: number;
      muted: number;
    };
    const nextChangeAt =
      source === 'whatsapp'
        ? (
            stmt(
              db,
              `SELECT min(mute_until) at FROM whatsapp_chats WHERE account_id=? AND mute_state='until' AND mute_until>?`,
            ).get(id, now) as { at: number | null }
          ).at
        : null;
    return { source, accountId: id, ...row, generation, nextChangeAt };
  });
}
/**
 * One account's three section counts; `sql` carries senderLevels' lookup. `count` is Needs your attention (featured
 * and waiting), `caughtUp` featured, not waiting and not done-hidden, `muted` Muted by rule. A done message that would
 * wait is in no count (add-inbox-priorities D6). Materialized so each row's message-type facts and turn test run once,
 * not once per sum.
 */
function attentionCountSql(
  source: InboxSource,
  sql: { candidate: string; muted: string; waiting: string; doneHidden: string },
  unread: boolean,
): string {
  return `WITH counted AS MATERIALIZED (SELECT ${sql.muted} muted,${sql.waiting} waiting,${sql.doneHidden} doneHidden
   FROM ${INBOX_TABLE[source]} m WHERE ${listWhere(source, { unread, where: sql.candidate })})
  SELECT coalesce(sum(muted=0 AND waiting),0) count,coalesce(sum(muted=0 AND NOT waiting AND NOT doneHidden),0) caughtUp,
   coalesce(sum(muted),0) muted FROM counted`;
}
/**
 * The attention generation a Prioritized result describes: a digest of its
 * scope, the policy revision, the accounts' committed generations and the own
 * addresses. Read in the same transaction as the result, it names the state the
 * result was read from. The raw scope names own addresses and other accounts,
 * so only the digest leaves the database boundary.
 */
export function attentionGeneration(
  db: Db,
  request: { source?: InboxSource; accountId?: string; unread?: boolean; bucket?: AttentionBucket },
  now = Date.now(),
): string {
  return createHash('sha256')
    .update(attentionCursorScope(db, request, now))
    .digest('hex');
}
/**
 * The generation an Inbox list page describes. Prioritized: the attention
 * generation. Standard: a digest of the scope's visible accounts with their
 * connection generations (the stamp main once compared) and attention
 * revisions, which migration 067's triggers move on every commit to an
 * account's records, message rows and read state. Read in the page's own
 * transaction, it names the state the page was read from.
 */
export function inboxListGeneration(
  db: Db,
  request: { mode?: string; source?: InboxSource; accountId?: string; unread?: boolean; bucket?: AttentionBucket },
  now = Date.now(),
): string {
  if (request.mode === 'prioritized') return attentionGeneration(db, request, now);
  const revision = stmt(
    db,
    `SELECT c.generation,coalesce(g.revision,0) revision FROM source_connections c
  LEFT JOIN inbox_attention_accounts g ON g.account_id=c.account_id WHERE c.account_id=?`,
  );
  const accounts = visibleInboxAccounts(db)
    .filter(
      (a) => (!request.source || a.source === request.source) && (!request.accountId || a.id === request.accountId),
    )
    .map((a) => [a.id, revision.get(a.id)]);
  return createHash('sha256')
    .update(
      JSON.stringify([
        'inbox-standard',
        request.source ?? 'all',
        request.accountId ?? null,
        request.unread === true,
        accounts,
      ]),
    )
    .digest('hex');
}
export function isPrioritizedInboxRecord(db: Db, id: string): boolean {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.state !== 'live' ||
    !isInboxSource(record.kind) ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return false;
  return !!db
    .prepare(
      `SELECT 1 FROM ${INBOX_TABLE[record.kind]} m WHERE m.record_id=? AND ${attentionSql(db, record.kind).candidate}`,
    )
    .get(attentionParams(db), id);
}

/** Scope and committed generations, shared by single-source and merged walks. */
export function attentionCursorScope(
  db: Db,
  request: { source?: InboxSource; accountId?: string; unread?: boolean; bucket?: AttentionBucket },
  now = Date.now(),
): string {
  const accounts = visibleInboxAccounts(db)
    .filter(
      (a) => (!request.source || a.source === request.source) && (!request.accountId || a.id === request.accountId),
    )
    .map((a) => a.id);
  // A sender's person/service kind counts eligible records across every source
  // account. Even a single-account Inbox cursor must follow those inputs.
  const generations = db
    .prepare(
      `SELECT a.id,a.source,coalesce(g.revision,0) revision,c.generation,c.phase,
   coalesce(ac.cleanup_phase,'idle') contacts_cleanup
   FROM source_accounts a LEFT JOIN inbox_attention_accounts g ON g.account_id=a.id
   LEFT JOIN source_connections c ON c.account_id=a.id
   LEFT JOIN apple_contacts_account_state ac ON ac.account_id=a.id ORDER BY a.id`,
    )
    .all();
  const expiryVersion = db
    .prepare(
      `SELECT max(wc.mute_until) boundary FROM whatsapp_chats wc
      WHERE wc.mute_state='until' AND wc.mute_until<=? AND wc.account_id IN (SELECT value FROM json_each(?))`,
    )
    .get(now, JSON.stringify(accounts)) as { boundary: number | null };
  return JSON.stringify([
    'inbox-attention',
    request.source ?? 'all',
    request.accountId ?? null,
    request.unread === true,
    request.bucket ?? 'attention',
    attentionPolicy(db).revision,
    accounts,
    generations,
    expiryVersion.boundary,
    attentionParams(db, now).attentionOwn,
  ]);
}
export function unwrapAttentionCursor(
  db: Db,
  request: { source?: InboxSource; accountId?: string; unread?: boolean; bucket?: AttentionBucket; cursor?: string },
  now = Date.now(),
): string | undefined {
  if (request.cursor === undefined) return undefined;
  const cursor = decodeAttentionCursor(request.cursor, attentionCursorScope(db, request, now));
  return encodeCursor(cursor.timestamp, cursor.id);
}
export function wrapAttentionCursor(
  db: Db,
  request: { source?: InboxSource; accountId?: string; unread?: boolean; bucket?: AttentionBucket },
  cursor: string | null,
  now = Date.now(),
): string | null {
  if (cursor === null) return null;
  const value = decodeCursor(cursor);
  return encodeAttentionCursor(attentionCursorScope(db, request, now), value);
}
