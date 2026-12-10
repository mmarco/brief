import { CALENDAR_KINDS_SQL, meetingPredicate, meetingBounds } from '../source/meetingSelection';
/** Current, provenance-checked Contact history. No legacy Content joins. */
import { accountModeInlineSql } from '../accountMode';
import type { Db } from '../index.js';
import type {
  ContactInteractionPage,
  ContactInteraction,
  ContactInteractionSource,
  ContactInteractionText,
  ContactSourceCounts,
  SharedIdentity,
} from '../../shared/web/types.js';
import { readRetrievalSource, sourceEligibleSql } from '../source/sourceRetrieval.js';
import { isAllDayMetadata } from '../../shared/web/sourceRetrieval.js';
import { recordBoundsSql } from '../recordBounds.js';
import { resolveContactId } from './contactClustering.js';
import type { SourceRecord } from '../source/sourceRecords.js';
import type { RagScope } from '../../shared/web/ragSearch.js';
import { attachmentKindFilterParams, attachmentKindFilterSql } from '../source/sourceAttachments.js';
import { sourceParticipantRoles } from './participantRoles.js';
import { stmt } from '../statements.js';
import { readMemo } from '../readMemo.js';
import { conversationFacts } from './contactConversation.js';
import { contactFavoriteSql, contactIdsOfPeopleScope } from './contactGroups.js';
import { contactHiddenSql } from './contactProfiles.js';
import { INBOX_TABLE, inboxHeldWhere, inboxIdentitySql, type InboxAccount } from '../inbox/inboxIdentity.js';
import {
  MalformedCursorError,
  decodeScopedListCursor,
  encodeScopedListCursor,
  type ListScope,
  sameListScope,
} from '../_cursor.js';
import { slackRecordEmoji } from '../slack/slackEmoji';
import { reactionRequestsFor, type ReactionRequestRow } from '../reactions/reactionRequests.js';
import { reactionRequestNote } from '../reactions/reactionMerge.js';

interface HistoryRow {
  id: string;
  sort_time: number;
  kind: ContactInteraction['source'];
  account_id: string;
}
interface PartyRow {
  ordinal: number;
  role: string;
  kind: string;
  value: string;
  self: number;
  resource: number;
  identity_kind: string | null;
  identity_value: string | null;
  match_count: number;
  this_contact: number;
  contact_name: string | null;
  contact_id: string | null;
}

/**
 * Which Contacts hold each identity (add-contact-management, D124): one row
 * per identity and holder. An ordinary identity has one holder; a shared one
 * (a household landline, an office address) has several. Every reader that
 * joins a party to a Contact joins this table through `partyOfContactSql`.
 * gstack-shortcut(dec-holders-primary-column): contact_identities.contact_id
 * stays as the primary holder (naming, the explanation tree) until a cleanup
 * drops it; a reader joining it would see one holder of a shared identity, so
 * contactConsolidationGuards.test.ts fails any party join to it.
 */
export const HOLDERS = 'contact_identity_holders';

/**
 * The one association rule (read-contacts-through-identities): a party belongs
 * to every Contact that holds its identity (`HOLDERS` as `i`), card or not,
 * read live. Self and resource parties never belong to anyone. `contact` is
 * the SQL the Contact id is compared with (a `?` by default), or null when the
 * caller filters the Contacts itself.
 */
export function partyOfContactSql(p: string, i: string, contact: string | null = '?'): string {
  return `${i}.identity_kind=${p}.identity_kind AND ${i}.identity_value=${p}.identity_value${contact === null ? '' : ` AND ${i}.contact_id=${contact}`}
  AND ${p}.identity_kind IS NOT NULL AND ${p}.self=0 AND ${p}.resource=0`;
}

/**
 * SQL: record `${record}` (a source_records alias), at its current revision,
 * has a party of the Contact bound first, in one of `roleCount` roles bound
 * after it when given. For readers that walk records rather than a Contact.
 */
export function contactPartySql(record: string, roleCount = 0): string {
  const roles = roleCount ? ` AND cp.role IN (${Array.from({ length: roleCount }, () => '?').join(',')})` : '';
  return `EXISTS(SELECT 1 FROM source_participant_identifiers cp JOIN ${HOLDERS} ci ON ${partyOfContactSql('cp', 'ci')}
  WHERE cp.record_id=${record}.id AND cp.source_revision=${record}.revision${roles})`;
}

/**
 * SQL: record `${record}` has a party who belongs to one of the Contacts a
 * people scope names (a group, a relationship; add-contact-management), in one
 * of `role`'s roles. A shared identity counts when any holder matches. Null
 * when the scope names no people; an empty set matches nothing.
 * gstack-shortcut(dec-group-filter-in-list): the members are an IN list read
 * on every page, which is fine for groups of hundreds; a group of thousands
 * adds one large bind list per page. probe:hot-reads measures it.
 */
export function peoplePartySql(
  db: Db,
  record: string,
  scope: {
    group?: string | undefined;
    relationship?: string | undefined;
    role?: RagScope['role'] | undefined;
    contactId?: string | undefined;
  },
): { sql: string; params: unknown[] } | null {
  if (scope.group === undefined && scope.relationship === undefined) return null;
  const ids = contactIdsOfPeopleScope(db, scope);
  if (!ids.length) return { sql: '0', params: [] };
  // With a contactId the role belongs to that Contact (contactPartySql); without one, to these people.
  const roles = scope.contactId ? [] : sourceParticipantRoles(scope.role);
  return {
    sql: `EXISTS(SELECT 1 FROM source_participant_identifiers gp JOIN ${HOLDERS} gh ON ${partyOfContactSql('gp', 'gh', null)}
  WHERE gp.record_id=${record}.id AND gp.source_revision=${record}.revision AND gh.contact_id IN (${ids.map(() => '?').join(',')})${roles.length ? ` AND gp.role IN (${roles.map(() => '?').join(',')})` : ''})`,
    params: [...ids, ...roles],
  };
}

/**
 * Search's Contact leg: records eligible for retrieval (current, or retained
 * Deleted at source with its last acquired parties; sourceEligibleSql) with a
 * party of any of `contactIds`, newest first by the parties' own timestamps
 * (as Contact history orders them), each once with every listed Contact it
 * reached. `indexed` keeps only records the
 * search index holds at their current revision. Driven from the Contacts'
 * identities, so it never walks every record.
 */
/**
 * `indexed` keeps records whose current revision is in the search index; its
 * `sources` and paired date bounds (recordBounds.ts: timed records by start
 * instant, all-day records by start date; an undated record drops when
 * bounded) apply before the limit.
 */
export function recordsOfContacts(
  db: Db,
  contactIds: readonly string[],
  limit: number,
  opts: { indexed?: boolean | RagScope; recordWhere?: { sql: string; params: readonly unknown[] } | null } = {},
): Array<{ recordId: string; contactIds: string[] }> {
  const ids = [...new Set(contactIds)];
  if (!ids.length || limit <= 0) return [];
  const list = ids.map(() => '?').join(',');
  const bounds = typeof opts.indexed === 'object' ? opts.indexed : {};
  const where: string[] = [],
    params: unknown[] = [];
  if (bounds.sources?.length) {
    where.push(`d.kind IN (${bounds.sources.map(() => '?').join(',')})`);
    params.push(...bounds.sources);
  }
  const dated = recordBoundsSql('d', bounds);
  if (dated) {
    where.push(dated.sql);
    params.push(...dated.params);
  }
  if (bounds.contactId) {
    const roles = sourceParticipantRoles(bounds.role);
    where.push(contactPartySql('r', roles.length));
    params.push(bounds.contactId, ...roles);
  }
  const people = peoplePartySql(db, 'r', bounds);
  if (people) {
    where.push(people.sql);
    params.push(...people.params);
  }
  if (bounds.threadKey) {
    where.push('d.thread_key=?');
    params.push(bounds.threadKey);
  }
  if (bounds.mediaKind) {
    where.push(attachmentKindFilterSql('d'));
    params.push(...attachmentKindFilterParams(bounds.mediaKind));
  }
  // A caller's own predicate over the record `r.id`, before the limit (Search's quoted phrases, REV-29).
  if (opts.recordWhere) {
    where.push(opts.recordWhere.sql);
    params.push(...opts.recordWhere.params);
  }
  const indexed = opts.indexed ? 'JOIN rag_documents d ON d.record_id=r.id AND d.revision=r.revision' : '';
  if (bounds.meetings) {
    const period = meetingBounds(bounds.meetings);
    const selection = meetingPredicate(bounds.meetings, {
      sql: `SELECT r.id FROM ${HOLDERS} i JOIN source_participant_identifiers p ON ${partyOfContactSql('p', 'i', null)}
      JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
      JOIN source_connections c ON c.account_id=r.account_id ${indexed}
      WHERE d.kind IN (${CALENDAR_KINDS_SQL}) AND i.contact_id IN (${list}) AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}
      ${[...where, ...(period ? [period.sql] : [])].map((w) => ' AND ' + w).join('')}`,
      params: [...ids, ...params, ...(period?.params ?? [])],
    });
    where.push(selection.sql);
    params.push(...selection.params);
  }
  const rows = db
    .prepare(
      `SELECT r.id,group_concat(DISTINCT i.contact_id) contacts,COALESCE(MAX(p.source_timestamp),-1) sort_time
   FROM ${HOLDERS} i JOIN source_participant_identifiers p ON ${partyOfContactSql('p', 'i', null)}
   JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
   JOIN source_connections c ON c.account_id=r.account_id ${indexed}
   WHERE i.contact_id IN (${list}) AND ${sourceEligibleSql('r', 'c', 'retrieval', db)}${where.map((w) => ` AND ${w}`).join('')}
   GROUP BY r.id ORDER BY sort_time DESC,r.id DESC LIMIT ?`,
    )
    .all(...ids, ...params, limit) as Array<{ id: string; contacts: string; sort_time: number }>;
  return rows.map((row) => ({ recordId: row.id, contactIds: row.contacts.split(',').sort() }));
}

/**
 * The Inbox conversations a Contact takes part in (harmonize-inbox-view-controls D5), per account of `accounts`: the
 * conversation identity (inboxIdentitySql) of every held message with a party of the Contact by the one association
 * rule. As recordsOfContacts, it is driven from the Contact's identities to their parties at the records' current
 * revision, then to each held record's message by its key. It never walks an account's records or messages: `+`
 * keeps SQLite off the accounts' record index, and CROSS JOIN keeps the records ahead of each message table.
 * Every account of `accounts` has an entry; it is empty when the Contact takes no part in that account.
 */
export function conversationsOfContact(
  db: Db,
  contactId: string,
  accounts: readonly InboxAccount[],
): Map<string, Set<string>> {
  return conversationsOfHolders(db, accounts, {
    from: `${HOLDERS} i`,
    join: 'JOIN',
    contact: '?',
    params: [contactId],
  });
}

/**
 * The ids of the current Favorite Contacts by contactFavoriteSql (a Brief favorite, also one saved on an ID that a
 * merge redirected, or a member of an acquired starred list), sorted. A hidden Contact is not in it, as in People ›
 * Favorites, so the list and the popup's count agree. It is the membership that conversationsOfFavorites reads, and
 * the Inbox keys a Favorites cursor's generation by it, so a cursor from before a membership change (a Favorite added,
 * removed, hidden or shown) is refused. In the reader it is held per committed state (readMemo), so 1 request reads it
 * once.
 */
export function favoriteContactIds(db: Db): string[] {
  return readMemo(
    db,
    'favoriteContactIds',
    '',
    () =>
      stmt(
        db,
        `SELECT c.id FROM contacts c WHERE ${contactFavoriteSql('c.id')} AND NOT ${contactHiddenSql('c')} ORDER BY c.id`,
      )
        .pluck()
        .all() as string[],
  );
}

/**
 * The Inbox conversations in which at least 1 current Favorite takes part (compact-inbox-density-and-controls D5), per
 * account of `accounts`: conversationsOfContact's read for every Contact of favoriteContactIds, in one statement. A
 * conversation that several Favorites share is in its account's set once. Every account of `accounts` has an entry;
 * with no Favorites every set is empty and no set statement runs.
 */
export function conversationsOfFavorites(db: Db, accounts: readonly InboxAccount[]): Map<string, Set<string>> {
  const favorites = favoriteContactIds(db);
  if (!favorites.length) return new Map(accounts.map((a) => [a.id, new Set<string>()]));
  return conversationsOfHolders(db, accounts, {
    with: 'favorites AS MATERIALIZED (SELECT value id FROM json_each(?))',
    // CROSS JOIN keeps the Favorites ahead of their identities, parties and records: the planner would otherwise walk
    // the records first.
    from: `favorites f CROSS JOIN ${HOLDERS} i ON i.contact_id=f.id`,
    join: 'CROSS JOIN',
    contact: null,
    params: [JSON.stringify(favorites)],
  });
}

/**
 * The read of conversationsOfContact and conversationsOfFavorites: from the identities in `holders.from` (a `HOLDERS`
 * alias `i`, which `holders.contact` narrows as partyOfContactSql does) to their parties by the one association rule,
 * then to each held record's message by its key. `holders.join` joins the parties and the records.
 */
function conversationsOfHolders(
  db: Db,
  accounts: readonly InboxAccount[],
  holders: {
    with?: string;
    from: string;
    join: 'JOIN' | 'CROSS JOIN';
    contact: '?' | null;
    params: readonly unknown[];
  },
): Map<string, Set<string>> {
  const sets = new Map(accounts.map((a) => [a.id, new Set<string>()]));
  const sources = [...new Set(accounts.map((a) => a.source))];
  if (!sources.length) return sets;
  const ids = accounts.map((a) => a.id);
  const rows = db
    .prepare(
      `WITH ${holders.with ? `${holders.with},\n  ` : ''}held AS MATERIALIZED (SELECT DISTINCT r.id FROM ${holders.from}
    ${holders.join} source_participant_identifiers p ON ${partyOfContactSql('p', 'i', holders.contact)}
    ${holders.join} source_records r ON r.id=p.record_id AND r.revision=p.source_revision
    WHERE +r.account_id IN (${ids.map(() => '?').join(',')}))
  ${sources
    .map(
      (source) => `SELECT m.account_id account,${inboxIdentitySql(source)} identity
    FROM held h CROSS JOIN ${INBOX_TABLE[source]} m ON m.record_id=h.id WHERE ${inboxHeldWhere(source)}`,
    )
    .join('\n  UNION ')}`,
    )
    .all(...holders.params, ...ids) as Array<{ account: string; identity: string }>;
  for (const row of rows) sets.get(row.account)?.add(row.identity);
  return sets;
}

/** A shared identity's label and every Contact holding it, by name; null when one Contact (or none) holds it. */
export function sharedIdentity(db: Db, identity: { kind: string; value: string }): SharedIdentity | null {
  const holders = stmt(
    db,
    `SELECT c.id,c.display_name name FROM ${HOLDERS} h JOIN contacts c ON c.id=h.contact_id
  WHERE h.identity_kind=? AND h.identity_value=? ORDER BY c.display_name COLLATE NOCASE,c.id`,
  ).all(identity.kind, identity.value) as Array<{ id: string; name: string }>;
  if (holders.length < 2) return null;
  const label = stmt(db, 'SELECT label FROM contact_share_labels WHERE identity_kind=? AND identity_value=?').get(
    identity.kind,
    identity.value,
  ) as { label: string } | undefined;
  return { label: label?.label ?? null, holders };
}

export function getContactForSourceCard(db: Db, recordId: string): string | null {
  const card = db
    .prepare<[string], { contact_id: string }>(
      `SELECT card.contact_id FROM contact_source_cards card
  JOIN source_records r ON r.id=card.record_id AND r.revision=card.source_revision
  JOIN source_connections c ON c.account_id=r.account_id
  WHERE card.record_id=? AND ${sourceEligibleSql('r', 'c', 'active', db)}`,
    )
    .get(recordId);
  return card?.contact_id ?? null;
}

/** The records of a Contact's history on `sources`, or on every source; the history's own eligibility. */
export type ContactHistoryScope = 'exchanges';

function historySql(sourceCount: number, scope?: ContactHistoryScope): string {
  const sources = sourceCount ? ` AND r.kind IN (${Array.from({ length: sourceCount }, () => '?').join(',')})` : '';
  if (scope === 'exchanges') {
    return `FROM (SELECT ? contact_id) contact
     JOIN source_records r ON r.kind IN ('gmail','apple-mail','outlook-mail','slack','whatsapp','imessage')
     JOIN source_connections c ON c.account_id=r.account_id
     JOIN source_participant_identifiers p ON p.record_id=r.id AND p.source_revision=r.revision
     WHERE ${ELIGIBLE_MARK}${sources} AND ${contactExchangeSql('contact.contact_id')}`;
  }
  return `FROM source_participant_identifiers p
   JOIN ${HOLDERS} i ON ${partyOfContactSql('p', 'i')}
   JOIN source_records r ON r.id=p.record_id AND r.revision=p.source_revision
   JOIN source_connections c ON c.account_id=r.account_id
   WHERE ${ELIGIBLE_MARK}${sources}`;
}

/** Display eligibility for one current source record, with its connection in scope. */
export function contactExchangeSql(contact: string): string {
  const party = (predicate: string) =>
    `EXISTS (SELECT 1 FROM source_participant_identifiers party WHERE party.record_id=r.id
      AND party.source_revision=r.revision AND party.resource=0 AND (${predicate}))`;
  const alone = (kind: string, value: string) => `EXISTS (
    SELECT 1 FROM ${HOLDERS} h WHERE h.identity_kind=${kind} AND h.identity_value=${value}
      AND h.contact_id=${contact} AND NOT EXISTS (
        SELECT 1 FROM ${HOLDERS} other WHERE other.identity_kind=h.identity_kind
          AND other.identity_value=h.identity_value AND other.contact_id<>h.contact_id))`;
  const contactParty = (role: string) =>
    party(`party.self=0 AND party.role ${role} AND ${alone('party.identity_kind', 'party.identity_value')}`);
  const self = (role: string) => party(`party.self=1 AND party.role ${role}`);
  const sender = "= 'sender'";
  const recipient = "IN ('to','cc','bcc')";
  const mailExchange = `(
    (${contactParty(sender)} AND ${self(recipient)}) OR (${self(sender)} AND ${contactParty(recipient)})
  )`;
  const localChat = (source: 'imessage' | 'whatsapp', native: 'chat_guid' | 'chat_jid') => `EXISTS (
    SELECT 1 FROM ${source}_messages m WHERE m.record_id=r.id AND m.account_id=r.account_id AND (
      m.direction='outgoing' OR ${contactParty(sender)}
    ) AND EXISTS (
      SELECT 1 FROM ${source}_chat_members member WHERE member.account_id=m.account_id AND member.${native}=m.${native}
        AND ${alone('member.kind', 'lower(trim(member.value))')}
    ) AND EXISTS (
      SELECT 1 FROM ${source}_message_participants owner WHERE owner.record_id=m.record_id AND owner.is_self=1
    ))`;
  const slackMember = (userId: string) => alone("'handle'", `lower('slack:'||m.team_id||':'||${userId})`);
  return `NOT EXISTS (
    SELECT 1 FROM source_record_lifecycle removed
    WHERE removed.record_id=r.id AND removed.state='deleted-from-brief'
  ) AND CASE r.kind
    WHEN 'gmail' THEN ${mailExchange} AND NOT EXISTS(
      SELECT 1 FROM gmail_messages draft WHERE draft.record_id=r.id AND draft.provider_draft=1
    )
    WHEN 'outlook-mail' THEN ${mailExchange} AND NOT EXISTS(
      SELECT 1 FROM outlook_mail_messages draft WHERE draft.record_id=r.id AND draft.provider_draft=1
    )
    WHEN 'apple-mail' THEN ${mailExchange}
    WHEN 'whatsapp' THEN ${localChat('whatsapp', 'chat_jid')}
    WHEN 'imessage' THEN ${localChat('imessage', 'chat_guid')}
    WHEN 'slack' THEN EXISTS (
      SELECT 1 FROM slack_messages m LEFT JOIN slack_conversations chat
        ON chat.account_id=m.account_id AND chat.conversation_id=m.conversation_id
      WHERE m.record_id=r.id AND m.account_id=r.account_id AND m.system=0
        AND (m.direction='outgoing' OR ${contactParty(sender)})
        AND (
          (m.conversation_kind='im' AND ${slackMember('chat.dm_user_id')})
          OR EXISTS (SELECT 1 FROM json_each(chat.member_ids_json) roster WHERE ${slackMember('roster.value')})
          OR (chat.member_ids_json IS NULL AND m.conversation_kind IN ('im','mpim')
            AND EXISTS (SELECT 1 FROM json_each(m.members_json) member
              WHERE ${slackMember("json_extract(member.value,'$.userId')")}))
        )
        AND (
          (m.conversation_kind IN ('im','mpim') AND (${self(sender)} OR ${self(recipient)}))
          OR chat.is_member=1
        ))
    ELSE 0 END`;
}

/** The display predicate for a source-specific query that starts at a message row. */
export function contactExchangeRecordSql(db: Db, recordId: string, contact: string): string {
  return `EXISTS (SELECT 1 FROM source_records r JOIN source_connections c ON c.account_id=r.account_id
    WHERE r.id=${recordId} AND ${sourceEligibleSql('r', 'c', 'active', db)} AND ${contactExchangeSql(contact)})`;
}
const ELIGIBLE_MARK = '/*eligible*/';
const withEligibility = (db: Db, sql: string): string => {
  // A Contact's history shows records of the accounts in the mode (add-account-modes D4).
  const mode = accountModeInlineSql(db, 'r.account_id');
  return sql.replace(ELIGIBLE_MARK, `${sourceEligibleSql('r', 'c', 'active', db)}${mode ? ` AND ${mode}` : ''}`);
};

/**
 * A Contact's history, newest first, 50 or so records at a time. Each row
 * carries what its conversation shows (contactConversation.ts). `sources`
 * narrows it to those sources; the cursor carries the Contact and the sources,
 * so a cursor from another filter is refused (MalformedCursorError).
 */
export function listContactInteractions(
  db: Db,
  requestedId: string,
  opts: { limit: number; cursor?: string; sources?: readonly ContactInteractionSource[]; scope?: ContactHistoryScope },
): ContactInteractionPage {
  // A Contact that merged away resolves to the survivor, so a link or citation
  // that predates the merge still opens a history.
  const contactId = resolveContactId(db, requestedId);
  const limit = Math.min(100, Math.max(1, Math.trunc(opts.limit)));
  const sources = [...new Set(opts.sources ?? [])].sort();
  const scope: ListScope = {
    contactId,
    ...(sources.length ? { sources } : {}),
    ...(opts.scope === 'exchanges' ? { contactExchanges: true } : {}),
  };
  let afterTime = Number.MAX_SAFE_INTEGER,
    afterId = '\uffff';
  if (opts.cursor) {
    const parsed = decodeScopedListCursor(opts.cursor);
    if (!sameListScope(parsed.scope, scope)) throw new MalformedCursorError(opts.cursor);
    afterTime = parsed.timestamp;
    afterId = parsed.id;
  }
  // History follows the Contact's identities, so a card-less person has one and
  // a Contact holding two addresses reads as one ordered stream.
  const rows = stmt(
    db,
    withEligibility(
      db,
      `SELECT r.id,COALESCE(MAX(p.source_timestamp),-1) sort_time,r.kind,r.account_id
   ${historySql(sources.length, opts.scope)}
   GROUP BY r.id
   HAVING sort_time<? OR (sort_time=? AND r.id<?)
   ORDER BY sort_time DESC,r.id DESC LIMIT ?`,
    ),
  ).all(contactId, ...sources, afterTime, afterTime, afterId, limit + 1) as HistoryRow[];
  const pageRows = rows.slice(0, limit);
  const items: ContactInteraction[] = pageRows.flatMap((row) => {
    const record = stmt(db, 'SELECT * FROM source_records WHERE id=?').get(row.id) as SourceRecord | undefined;
    if (!record) return [];
    const read = readRetrievalSource(db, record);
    if (!read) return [];
    // An identity belongs to one Contact, or to several when it is shared; the
    // raw value stays readable either way, beside the one holder's name or the
    // shared identity's label.
    const parties = (
      stmt(
        db,
        `SELECT p.ordinal,p.role,p.kind,p.value,p.self,p.resource,p.identity_kind,p.identity_value,
    (SELECT COUNT(*) FROM ${HOLDERS} i
      WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value) match_count,
    (SELECT COUNT(*) FROM ${HOLDERS} i
      WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value AND i.contact_id=?) this_contact,
    (SELECT i.contact_id FROM ${HOLDERS} i
      WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value LIMIT 1) contact_id,
    (SELECT c.display_name FROM ${HOLDERS} i JOIN contacts c ON c.id=i.contact_id
      WHERE i.identity_kind=p.identity_kind AND i.identity_value=p.identity_value LIMIT 1) contact_name
    FROM source_participant_identifiers p WHERE p.record_id=? AND p.source_revision=? ORDER BY p.ordinal`,
      ).all(contactId, row.id, record.revision) as PartyRow[]
    ).map((p) => {
      const person = p.self !== 1 && p.resource !== 1;
      const shared =
        person && p.match_count > 1 && p.identity_kind && p.identity_value
          ? sharedIdentity(db, { kind: p.identity_kind, value: p.identity_value })
          : null;
      return {
        role: p.role,
        kind: p.kind,
        value: p.value,
        self: p.self === 1,
        resource: p.resource === 1,
        matchCount: p.match_count,
        matchedHere: p.this_contact > 0,
        name: !person ? null : shared ? (shared.label ?? p.value) : p.contact_name,
        contactId: person && p.match_count === 1 ? p.contact_id : null,
        ...(shared ? { shared } : {}),
      };
    });
    return [
      {
        recordId: row.id,
        accountId: row.account_id,
        source: row.kind,
        timestamp: read.timestamp,
        allDay: isAllDayMetadata(read.metadata),
        title: read.title,
        preview: read.preview,
        parties,
        ...conversationFacts(db, read, parties),
      },
    ];
  });
  // A chat row draws no reaction chips; it carries its record's own requests for its pending and failure lines.
  const chatIds = items.filter((item) => item.source === 'slack' || item.source === 'whatsapp').map((i) => i.recordId);
  const requests = chatIds.length ? reactionRequestsFor(db, chatIds) : new Map<string, ReactionRequestRow[]>();
  for (const item of items) {
    const rows = requests.get(item.recordId);
    if (rows?.length) item.reactionRequests = rows.map(reactionRequestNote);
  }
  const last = pageRows.at(-1);
  return {
    items,
    nextCursor:
      rows.length > limit && last ? encodeScopedListCursor({ timestamp: last.sort_time, id: last.id, scope }) : null,
  };
}

/**
 * The whole text a history row's excerpt was cut from (conversationExcerpt),
 * for "Show more". Only a record of this Contact's history that is eligible
 * now answers; any other id reads as null.
 */
/** Whether the record is in the Contact's history now (the conversation's own eligibility). */
export function contactHasRecord(db: Db, requestedId: string, recordId: string, scope?: ContactHistoryScope): boolean {
  const contactId = resolveContactId(db, requestedId);
  return (
    stmt(db, withEligibility(db, `SELECT r.id ${historySql(0, scope)} AND r.id=? LIMIT 1`)).get(contactId, recordId) !==
    undefined
  );
}

export function contactInteractionText(
  db: Db,
  requestedId: string,
  recordId: string,
  scope?: ContactHistoryScope,
): ContactInteractionText | null {
  if (!contactHasRecord(db, requestedId, recordId, scope)) return null;
  const record = stmt(db, 'SELECT * FROM source_records WHERE id=?').get(recordId) as SourceRecord | undefined;
  const read = record ? readRetrievalSource(db, record) : undefined;
  if (!read) return null;
  const emoji = read.source === 'slack' ? slackRecordEmoji(db, read.accountId, read.body) : undefined;
  return { text: read.body, bodyStatus: read.bodyStatus, ...(emoji ? { emoji } : {}) };
}

/** A Contact's records per source, counted as its history and item count count them. */
export function contactSourceCounts(db: Db, requestedId: string, scope?: ContactHistoryScope): ContactSourceCounts {
  const contactId = resolveContactId(db, requestedId);
  const rows = stmt(
    db,
    withEligibility(db, `SELECT r.kind,COUNT(DISTINCT r.id) n ${historySql(0, scope)} GROUP BY r.kind`),
  ).all(contactId) as Array<{ kind: ContactInteractionSource; n: number }>;
  const counts: ContactSourceCounts = {};
  for (const row of rows) counts[row.kind] = row.n;
  return counts;
}
