import type { Db } from '../index';
import { normalizeIdentifier } from '../../shared/node/identifiers';
import { contactHiddenSql } from '../contacts/contactProfiles';
import { stmt } from '../statements';
import { getSourceRecord } from '../source/sourceRecords';
import { enqueueProjection } from '../source/sourceProjection';
import { TEAMS_ACCOUNT } from './teamsAccountSql';

/** Use the same unique holder rule for participant lists and shared message readers. */
export function visibleTeamsContactId(db: Db, email: string | null): string | null {
  if (!email) return null;
  const holders = stmt(
    db,
    `SELECT h.contact_id,h.shared,${contactHiddenSql('c')} AS hidden
    FROM contact_identity_holders h JOIN contacts c ON c.id=h.contact_id
    WHERE h.identity_kind='email' AND h.identity_value=? ORDER BY h.contact_id LIMIT 2`,
  );

  const contacts = holders.all(email) as Array<{ contact_id: string; shared: number; hidden: number }>;
  return contacts.length === 1 && contacts[0]!.shared === 0 && contacts[0]!.hidden === 0
    ? contacts[0]!.contact_id
    : null;
}

/** A held member or message author is observed evidence. No page currently proves a complete roster. */
export function observedTeamsParticipants(
  db: Db,
  accountKey: string,
  conversation: string,
): {
  members: Array<{ nativeId: string; name: string; contactId: string | null; verified: boolean }>;
  complete: false;
} {
  const rows = db
    .prepare(
      `SELECT m.member AS nativeId,m.name,v.email FROM teams_members m
    JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation AND c.accessible=1
    LEFT JOIN teams_verified_emails v ON v.account_id=m.account_id AND v.conversation=m.conversation AND v.member=m.member
    WHERE m.account_id=${TEAMS_ACCOUNT} AND m.conversation=? ORDER BY m.member`,
    )
    .all(accountKey, conversation) as Array<{ nativeId: string; name: string; email: string | null }>;
  const authors = db
    .prepare(
      `SELECT DISTINCT json_extract(m.payload,'$.message.author') AS nativeId
    FROM teams_messages m JOIN teams_conversations c USING(account_id,conversation)
    WHERE m.account_id=${TEAMS_ACCOUNT} AND m.conversation=? AND c.accessible=1 AND m.payload IS NOT NULL
    AND json_type(m.payload,'$.message.author')='text'`,
    )
    .all(accountKey, conversation) as Array<{ nativeId: string }>;
  const seen = new Set(rows.map((row) => row.nativeId));
  for (const author of authors) {
    if (!seen.has(author.nativeId)) rows.push({ nativeId: author.nativeId, name: 'Unknown participant', email: null });
  }
  rows.sort((a, b) => a.nativeId.localeCompare(b.nativeId));
  return {
    members: rows.map((row) => {
      return {
        nativeId: row.nativeId,
        name: row.name === row.nativeId ? 'Unknown participant' : row.name,
        contactId: visibleTeamsContactId(db, row.email),
        verified: row.email !== null,
      };
    }),
    complete: false,
  };
}

/** The verified email of each member of one held conversation, by native ID. */
export function verifiedTeamsEmails(db: Db, accountId: string, conversation: string): Map<string, string> {
  const rows = stmt(db, 'SELECT member,email FROM teams_verified_emails WHERE account_id=? AND conversation=?').all(
    accountId,
    conversation,
  ) as Array<{ member: string; email: string }>;
  return new Map(rows.map((row) => [row.member, row.email]));
}

/**
 * A member's verified email changed: queue held messages of that conversation for projection again, the way a changed
 * record is queued, so the Contact projection reads their parties anew (teamsMessageParties). A channel queues the
 * messages of that author only. A chat (`member` null) queues every message, because each member is a party of each.
 */
export function reprojectTeamsAuthor(db: Db, accountId: string, conversation: string, member: string | null): void {
  const generation = (
    stmt(db, 'SELECT generation FROM source_connections WHERE account_id=?').get(accountId) as
      { generation: number } | undefined
  )?.generation;
  if (generation === undefined) return;
  const records = (
    member === null
      ? stmt(
          db,
          'SELECT record_id FROM teams_messages WHERE account_id=? AND conversation=? AND payload IS NOT NULL',
        ).all(accountId, conversation)
      : stmt(
          db,
          `SELECT record_id FROM teams_messages WHERE account_id=? AND conversation=? AND payload IS NOT NULL
           AND json_extract(payload,'$.message.author')=?`,
        ).all(accountId, conversation, member)
  ) as Array<{ record_id: string }>;
  for (const { record_id } of records) {
    const record = getSourceRecord(db, record_id);
    if (record) enqueueProjection(db, record, generation);
  }
}

/** Call only after the Teams page proves this native ID and email in the held tenant. */
export function recordTeamsVerifiedEmail(
  db: Db,
  accountKey: string,
  conversation: string,
  nativeId: string,
  email: string,
): void {
  const normalized = normalizeIdentifier('email', email, 'US');
  if (!normalized) throw Error('teams-invalid-email');
  const held = db
    .prepare(
      `SELECT 1 FROM teams_members m JOIN teams_conversations c
    ON c.account_id=m.account_id AND c.conversation=m.conversation AND c.accessible=1
    JOIN source_accounts s ON s.id=m.account_id
    JOIN microsoft_accounts a ON a.account_key=s.account_key AND a.account_type='work'
    WHERE m.account_id=${TEAMS_ACCOUNT} AND m.conversation=? AND m.member=?`,
    )
    .get(accountKey, conversation, nativeId);
  if (!held) throw Error('teams-member-missing');
  db.prepare(
    `INSERT INTO teams_verified_emails(account_id,conversation,member,email) VALUES(${TEAMS_ACCOUNT},?,?,?)
    ON CONFLICT(account_id,conversation,member) DO UPDATE SET email=excluded.email`,
  ).run(accountKey, conversation, nativeId, normalized);
}
