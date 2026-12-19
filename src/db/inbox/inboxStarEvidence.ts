/**
 * What makes an Inbox conversation starred, per source (inbox-filters; consolidate-inbox-filters Decision 5): a source
 * star (Gmail STARRED, Apple Mail's and Outlook's flags, a starred Slack conversation, a WhatsApp starred message), a Brief
 * conversation star (a chat favorite, a mail star) or an exact-message star (complete-uat-ws03-chat-threads-stars D5:
 * the message's effective star, whose one owner is src/db/stars/messageStars.ts). SQL over alias `m`, binding `@account`.
 *
 * unify-inbox-stars D1: this is the one effective conversation star. A source star that a Brief-local "not starred"
 * choice hides (a `starred=0` message star on Apple Mail or WhatsApp, a conversation opt-out on Slack) does not list the
 * conversation, is not an origin and is not counted.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { InboxSource } from '../../shared/web/sourceInspection';
import type { StarOrigin } from '../../shared/web/inboxConversations';
import {
  INBOX_HISTORY_INDEX,
  INBOX_NATIVE_COLUMN,
  INBOX_TABLE,
  inboxHeldWhere,
  inboxIdentitySql,
  type InboxAccount,
  type InboxFilter,
} from './inboxMembership';
import { mailStarSql } from './inboxMailStars';
import {
  effectiveStarredRecordsSql,
  hiddenProviderStarRecordsSql,
  messageStarRowsSql,
  providerOwnStarSql,
} from '../stars/messageStars';
import { conversationStarOptOutSql } from '../chat/conversationStarOptOuts';
import { UNREAD_SQL } from './recordReadState';

/**
 * The held messages a star may count on: inboxHeldWhere, less a WhatsApp message retained Deleted at source. Its
 * tombstone keeps a live registry row, and the Starred filter replaces the INBOX_WHERE that hides it everywhere else,
 * so a retained record's star shows on that record only, never in Starred (complete-uat-ws03 D9; BUG-006).
 */
export function starHeldWhere(source: InboxSource, alias = 'm'): string {
  return `${inboxHeldWhere(source, alias)}${source === 'whatsapp' ? ` AND ${alias}.deleted_at IS NULL` : ''}`;
}

/** The origin a source's own star is reported as; Messages has no stars of its own. */
export const SOURCE_STAR_ORIGIN: Record<InboxSource, StarOrigin | null> = {
  gmail: 'gmail',
  'apple-mail': 'apple-mail',
  'outlook-mail': 'outlook-mail',
  imessage: null,
  whatsapp: 'whatsapp',
  slack: 'slack',
  // Teams stars are Brief choices only: Brief does not import Teams stars.
  teams: null,
};

const favorites = (source: InboxSource): string =>
  `SELECT f.conversation_id FROM chat_favorites f WHERE f.kind='conversation' AND f.source='${source}' AND f.account_id=@account`;

/**
 * Record ids under `@account` whose effective message star is on (complete-uat-ws03 D5, D8; unify-inbox-stars D2): a
 * Brief choice, else the provider's own star (Gmail's STARRED label, Outlook's flag on a held message, Apple Mail's flag,
 * a WhatsApp starred message). For `IN (...)` beside the caller's own liveness, account and group filters only: it may
 * repeat an id or name a record that is no longer live.
 */
export function starredMessageRecordsSql(source: InboxSource): string {
  return effectiveStarredRecordsSql(source);
}

/**
 * The Starred view's eligibility. Every source is record-driven: it lists its starred record ids and keeps SQLite off
 * the account's time index. A conversation star (a chat favorite, a starred Slack conversation, a Brief mail thread
 * star) lists every held message of its conversation, from the conversation's own history index, so opening the row
 * selects its latest message; an exact-message star lists that message alone, so opening it selects the latest
 * starred message. Each id list is used only inside `IN (...)` with the caller's own liveness and account filters
 * (mailStarSql may repeat an id or name a record that is no longer live).
 */
export function starredFilter(source: InboxSource, unread = false): InboxFilter {
  const filter = starredEligibility(source);
  return unread
    ? { ...filter, where: `${filter.where} AND ${unreadStarredConversationSql(source, filter.where!)}` }
    : filter;
}

/**
 * Starred narrowed to unread (move-unread-starred-to-filters D2), at the conversation level: a starred conversation
 * stays when one of its held messages is unread by UNREAD_SQL, whether or not that message carries the star or is an
 * Inbox member. The set is uncorrelated, so SQLite reads it once per statement: the starred conversations of the
 * account (from `starred`, the eligibility over `m`), then for each one a seek of its own history index
 * (INBOX_HISTORY_INDEX) that stops at its first unread held message. It never walks the account's rows.
 */
function unreadStarredConversationSql(source: InboxSource, starred: string): string {
  const table = INBOX_TABLE[source],
    native = INBOX_NATIVE_COLUMN[source],
    held = starHeldWhere(source);
  return `${inboxIdentitySql(source)} IN (SELECT g.identity FROM (SELECT DISTINCT ${inboxIdentitySql(source)} identity
      FROM ${table} m WHERE +m.account_id=@account AND ${starred} AND ${held}) g
    WHERE EXISTS (SELECT 1 FROM ${table} m INDEXED BY ${INBOX_HISTORY_INDEX[source]}
        WHERE m.account_id=@account AND m.${native}=g.identity AND ${held} AND ${UNREAD_SQL[source]}=1)
      OR EXISTS (SELECT 1 FROM ${table} m WHERE m.record_id=g.identity AND +m.account_id=@account
        AND nullif(m.${native},'') IS NULL AND ${held} AND ${UNREAD_SQL[source]}=1))`;
}

/** The Starred view's eligibility, every held message of a starred conversation or a starred message. */
function starredEligibility(source: InboxSource): InboxFilter {
  const messages = starredMessageRecordsSql(source);
  switch (source) {
    case 'gmail':
    case 'apple-mail':
    case 'outlook-mail':
      // Outlook: the caller's held filter keeps Deleted Items out of a Brief thread star.
      return {
        unread: false,
        accountUnindexed: true,
        where: `m.record_id IN (${messages} UNION ALL ${mailStarSql(source)})`,
      };
    case 'whatsapp':
      return {
        unread: false,
        accountUnindexed: true,
        // A WhatsApp tombstone keeps a live registry row: Inbox's own rule, which this replaces, hides it (BUG-006).
        where: `m.deleted_at IS NULL AND m.record_id IN (${messages}
          UNION ALL SELECT w.record_id FROM chat_favorites f JOIN whatsapp_messages w INDEXED BY whatsapp_chat_history
            ON w.account_id=f.account_id AND w.chat_jid=f.conversation_id WHERE f.kind='conversation' AND f.source='whatsapp' AND f.account_id=@account)`,
      };
    case 'imessage':
      return {
        unread: false,
        accountUnindexed: true,
        where: `m.record_id IN (SELECT c.record_id FROM imessage_messages c INDEXED BY imessage_chat_history
            WHERE c.account_id=@account AND c.chat_guid IN (${favorites('imessage')})
          UNION ALL ${messages})`,
      };
    case 'teams':
      return {
        unread: false,
        accountUnindexed: true,
        where: `m.record_id IN (SELECT c.record_id FROM teams_messages c INDEXED BY teams_chat_history
            WHERE c.account_id=@account AND c.conversation IN (${favorites('teams')})
          UNION ALL ${messages})`,
      };
    case 'slack':
      return {
        unread: false,
        accountUnindexed: true,
        where: `m.record_id IN (SELECT c.record_id FROM slack_messages c INDEXED BY slack_chat_history
            WHERE c.account_id=@account AND c.conversation_id IN (SELECT ss.conversation_id FROM slack_conversations ss
              WHERE ss.account_id=@account AND ss.starred=1 AND NOT ${conversationStarOptOutSql('slack', 'ss.account_id', 'ss.conversation_id')}
              UNION ${favorites('slack')})
          UNION ALL ${messages})`,
      };
  }
}

const isNative = "j.value->>0='native'";

/** A held message of group j (kind `j.value->>0`, identity `j.value->>1`) satisfying `flag`. */
function inGroup(source: InboxSource, flag: string): string {
  const table = INBOX_TABLE[source],
    native = INBOX_NATIVE_COLUMN[source];
  return `CASE j.value->>0 WHEN 'record' THEN EXISTS (SELECT 1 FROM ${table} m WHERE m.record_id=j.value->>1 AND ${flag} AND ${starHeldWhere(source)})
    ELSE EXISTS (SELECT 1 FROM ${table} m WHERE m.account_id=@account AND m.${native}=j.value->>1 AND ${flag} AND ${starHeldWhere(source)}) END`;
}

/**
 * A held message of group j whose record id is in `records` (an uncorrelated id list under `@account`), sought from the
 * list: a group's few message stars, never every message of a long conversation.
 */
function groupHolds(source: InboxSource, records: string): string {
  return `EXISTS (SELECT 1 FROM ${INBOX_TABLE[source]} m WHERE m.record_id IN (${records})
    AND CASE j.value->>0 WHEN 'record' THEN m.record_id=j.value->>1 ELSE m.account_id=@account AND m.${INBOX_NATIVE_COLUMN[source]}=j.value->>1 END
    AND ${starHeldWhere(source)})`;
}

/**
 * Each source's star tests of group j, as SQL expressions: its visible source star, its Brief star (the `brief`
 * origin: the conversation's own Brief star or a Brief message star) and its hidden source star (a source star that a
 * Brief-local "not starred" choice hides, unify-inbox-stars D2, D3).
 */
function originSql(source: InboxSource): { star: string; brief: string; hidden: string } {
  const { star, own, hidden } = conversationStarSql(source);
  return { star, hidden, brief: `(${own} OR ${groupHolds(source, messageStarRowsSql('brief'))})` };
}

/**
 * Each source's visible source star, own Brief star (a chat favorite, a Brief mail star) and hidden source star tests
 * of group j. A source star counts only when no Brief-local "not starred" choice hides it.
 */
function conversationStarSql(source: InboxSource): { star: string; own: string; hidden: string } {
  const hiddenMessages = groupHolds(source, hiddenProviderStarRecordsSql(source));
  const favorite = `(${isNative} AND EXISTS (SELECT 1 FROM chat_favorites f WHERE f.kind='conversation' AND f.source='${source}'
    AND f.account_id=@account AND f.conversation_id=j.value->>1))`;
  // A thread's or message's own star, or (dec-mail-star-record-key) a record star on a held message now in the thread.
  const noMessageChoice = 'NOT EXISTS (SELECT 1 FROM message_stars x WHERE x.record_id=m.record_id)';
  const mailBrief = (table: string): string => `(EXISTS (SELECT 1 FROM inbox_mail_stars b WHERE b.account_id=@account
      AND b.identity_kind=j.value->>0 AND b.identity_id=j.value->>1)
    OR (${isNative} AND EXISTS (SELECT 1 FROM inbox_mail_stars b JOIN ${table} m ON m.record_id=b.identity_id
      WHERE b.account_id=@account AND b.identity_kind='record' AND m.thread_id=j.value->>1 AND ${starHeldWhere(source)})))`;
  switch (source) {
    case 'gmail':
      // The provider's own star: its label with no Brief choice pending, or a Synced Brief star.
      return {
        star: inGroup(source, providerOwnStarSql('m.record_id', source, 'm')),
        own: mailBrief('gmail_messages'),
        hidden: hiddenMessages,
      };
    case 'apple-mail':
      // The flag with no Brief choice on the message (D2): a Brief-local unstar hides it, a Brief star is `brief`.
      return {
        star: inGroup(source, providerOwnStarSql('m.record_id', source, 'm')),
        own: mailBrief('apple_mail_messages'),
        hidden: hiddenMessages,
      };
    case 'outlook-mail':
      // inboxHeldWhere keeps Outlook to held folders, so a flag in Deleted Items is no star.
      return {
        star: inGroup(source, providerOwnStarSql('m.record_id', source, 'm')),
        own: mailBrief('outlook_mail_messages'),
        hidden: hiddenMessages,
      };
    case 'whatsapp':
      // From the account's starred messages of the chat (their key's prefix), never every message of a long chat. A
      // message with a Brief choice is not the provider's star (D2): a Brief-local unstar hides it, a Brief star is `brief`.
      return {
        star: `CASE j.value->>0 WHEN 'record' THEN EXISTS (SELECT 1 FROM whatsapp_messages m JOIN whatsapp_starred_messages s
            ON s.account_id=m.account_id AND s.chat_jid=m.chat_jid AND s.msg_id=m.message_id WHERE m.record_id=j.value->>1 AND ${starHeldWhere(source)}
              AND ${noMessageChoice})
          ELSE EXISTS (SELECT 1 FROM whatsapp_starred_messages s JOIN whatsapp_messages m
            ON m.account_id=s.account_id AND m.chat_jid=s.chat_jid AND m.message_id=s.msg_id
            WHERE s.account_id=@account AND s.chat_jid=j.value->>1 AND ${starHeldWhere(source)} AND ${noMessageChoice}) END`,
        own: favorite,
        hidden: hiddenMessages,
      };
    case 'slack': {
      // The conversation's opt-out (D3) hides Slack's star of this account's conversation only.
      const optedOut = conversationStarOptOutSql(source, '@account', 'j.value->>1');
      const starred = `${isNative} AND EXISTS (SELECT 1 FROM slack_conversations c WHERE c.account_id=@account AND c.conversation_id=j.value->>1 AND c.starred=1)`;
      return {
        star: `(${starred} AND NOT ${optedOut})`,
        own: favorite,
        hidden: `(${starred} AND ${optedOut})`,
      };
    }
    case 'imessage':
    case 'teams':
      return { star: '0', own: favorite, hidden: '0' };
  }
}

/** The key `starOrigins` files a group under. */
export const starGroupKey = (kind: 'native' | 'record', identity: string): string => `${kind}\u0000${identity}`;

/**
 * A group's stars (unify-inbox-stars D1): `stars` are the visible origins (line 3), `starred` is the conversation star
 * control's state (the conversation has a star of any origin), and `hidden` are the source origins that a Brief-local
 * "not starred" choice hides and that no other message of the group still shows (the control's "Still …" status).
 */
export interface GroupStars {
  stars: StarOrigin[];
  starred: boolean;
  hidden: StarOrigin[];
}

/**
 * The page's groups of one account, in one statement: each one's visible source star and Brief star (the `stars` of
 * Inbox rows and reader targets), whether any star is set (their `starred`) and the hidden source origin (their
 * `hiddenStars`). A group with none maps to no stars.
 */
export function starOrigins(
  db: Db,
  account: InboxAccount,
  groups: ReadonlyArray<{ kind: 'native' | 'record'; identity: string }>,
): Map<string, GroupStars> {
  const out = new Map<string, GroupStars>();
  if (!groups.length) return out;
  const { star, brief, hidden } = originSql(account.source),
    origin = SOURCE_STAR_ORIGIN[account.source];
  // db.prepare, like the grouped read it decorates: a page reads it once per account.
  const rows = db
    .prepare(
      `SELECT j.value->>0 kind,j.value->>1 identity,(${star}) star,(${brief}) brief,(${hidden}) hidden FROM json_each(@groups) j`,
    )
    .all({
      account: account.id,
      groups: JSON.stringify(groups.map((g) => [g.kind, g.identity])),
    }) as Array<{ kind: 'native' | 'record'; identity: string; star: number; brief: number; hidden: number }>;
  for (const r of rows)
    out.set(starGroupKey(r.kind, r.identity), {
      stars: [...(r.star && origin ? [origin] : []), ...(r.brief ? (['brief'] as const) : [])],
      starred: r.star === 1 || r.brief === 1,
      hidden: r.hidden && !r.star && origin ? [origin] : [],
    });
  return out;
}

/**
 * The page's groups of one account, in one statement (Starred rows, complete-uat-ws03 D8): how many held messages
 * carry an exact-message star of any origin, and whether one of the group's message stars is Not synced.
 */
export function starredGroupFacts(
  db: Db,
  account: InboxAccount,
  groups: ReadonlyArray<{ kind: 'native' | 'record'; identity: string }>,
): Map<string, { starredMessageCount: number; notSynced: boolean }> {
  const out = new Map<string, { starredMessageCount: number; notSynced: boolean }>();
  if (!groups.length) return out;
  const source = account.source,
    table = INBOX_TABLE[source];
  const inGroup = `CASE j.value->>0 WHEN 'record' THEN m.record_id=j.value->>1 ELSE m.account_id=@account AND m.${INBOX_NATIVE_COLUMN[source]}=j.value->>1 END
    AND ${starHeldWhere(source)}`;
  // db.prepare, like starOrigins: a page reads it once per account.
  const rows = db
    .prepare(
      `WITH starred(record_id) AS MATERIALIZED (${starredMessageRecordsSql(source)})
      SELECT j.value->>0 kind,j.value->>1 identity,
        (SELECT count(DISTINCT m.record_id) FROM starred s CROSS JOIN ${table} m ON m.record_id=s.record_id WHERE ${inGroup}) starredMessageCount,
        ${groupHolds(source, messageStarRowsSql('not-synced'))} notSynced
      FROM json_each(@groups) j`,
    )
    .all({ account: account.id, groups: JSON.stringify(groups.map((g) => [g.kind, g.identity])) }) as Array<{
    kind: 'native' | 'record';
    identity: string;
    starredMessageCount: number;
    notSynced: number;
  }>;
  for (const r of rows)
    out.set(starGroupKey(r.kind, r.identity), {
      starredMessageCount: r.starredMessageCount,
      notSynced: r.notSynced === 1,
    });
  return out;
}

/** Slack stars are known once a catalog pass recorded native preferences (063's preferences_acquired_at). */
export function slackStarsKnown(db: Db, accountId: string): boolean {
  return !!stmt(
    db,
    'SELECT 1 ok FROM slack_conversations WHERE account_id=? AND preferences_acquired_at IS NOT NULL LIMIT 1',
  ).get(accountId);
}
