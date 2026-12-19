/**
 * The Teams source repository (unify-teams-shared-surfaces D3, D4): a Teams message record's typed row in
 * `teams_messages`. The Teams store is the only writer through it; retrieval, Content and retention read through it.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource, validateScope, type TeamsPayload } from '../../source/contract';
import type { SourceRecord } from '../source/sourceRecords';
import type { RetrievalIdentifier } from '../../shared/web/sourceRetrieval';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';

type Row = NormalizedColumns & { payload: string | null };

/** The typed row of a live Teams message record. Its conversation row must exist or is added as accessible. */
export function writeTeamsMessageRow(db: Db, record: SourceRecord, value: StoredSource): void {
  const p = value.payload;
  requireSource(p.source === 'teams' && record.kind === 'teams', 'source-mismatch');
  stmt(
    db,
    `INSERT INTO teams_conversations(account_id,conversation,kind,team_id,name,accessible) VALUES(?,?,?,?,?,1)
     ON CONFLICT(account_id,conversation) DO NOTHING`,
  ).run(record.account_id, p.conversationId, p.conversation.kind, p.conversation.teamId, p.conversation.name);
  upsertColumns(db, 'teams_messages', {
    record_id: record.id,
    account_id: record.account_id,
    conversation: p.conversationId,
    message: p.messageId,
    parent: p.parent,
    timestamp: p.message.sentAt,
    revision: p.teamsRevision,
    direction: p.direction,
    mentions_self: p.mentionsSelf ? 1 : 0,
    context: p.context,
    ...normalizedColumns(value.normalized),
    payload: JSON.stringify(p),
  });
}

export const teamsRepository: SourceRepository = {
  source: 'teams',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, value) {
    writeTeamsMessageRow(db, record, value);
  },
  readStored(db, record) {
    const row = stmt(
      db,
      'SELECT payload,normalized_title,normalized_body,normalized_preview,normalized_status FROM teams_messages WHERE record_id=?',
    ).get(record.id) as Row | undefined;
    if (!row || row.payload === null) return undefined;
    return { payload: JSON.parse(row.payload) as TeamsPayload, normalized: readNormalized(row) };
  },
  remove(db, record) {
    // The citation (and the priority answers keyed by it) goes with the message's content.
    stmt(db, 'DELETE FROM teams_citations WHERE record_id=?').run(record.id);
    stmt(db, 'DELETE FROM teams_messages WHERE record_id=?').run(record.id);
  },
  enumerateScope(db, account, scope, after, limit) {
    return enumerateScopeByTable(db, 'teams_messages', account, scope, after, limit);
  },
};

type VerifiedMember = { member: string; email: string; name: string };
const VERIFIED_MEMBERS = `SELECT v.member,v.email,m.name FROM teams_verified_emails v
  JOIN teams_members m ON m.account_id=v.account_id AND m.conversation=v.conversation AND m.member=v.member
  WHERE v.account_id=? AND v.conversation=?`;

/**
 * The parties of a Teams message for its retrieval read, and so for the shared Contact projection, as the Slack mapper
 * gives them. The sender is a party. In a chat that is not a channel, the other members are `to` parties and, on an
 * incoming message, the user is a `self` recipient; a channel gives its sender only. The user's own address is the
 * work address of the account. Another member is a party only by the email Teams verified for that member in that
 * conversation. A member without one is no party: a native ID or a display name never becomes an identity.
 */
export function teamsMessageParties(db: Db, accountId: string, payload: TeamsPayload): RetrievalIdentifier[] {
  const own = (
    stmt(
      db,
      'SELECT m.address FROM source_accounts s JOIN microsoft_accounts m ON m.account_key=s.account_key WHERE s.id=?',
    ).get(accountId) as { address: string } | undefined
  )?.address;
  const self = (role: 'sender' | 'to'): RetrievalIdentifier[] =>
    own ? [{ role, kind: 'email', value: own, name: null, self: true }] : [];
  const party = (role: 'sender' | 'to', v: VerifiedMember): RetrievalIdentifier => ({
    role,
    kind: 'email',
    value: v.email,
    name: v.name.trim() && v.name !== v.member ? v.name : null,
  });
  const author = payload.message.author;
  const chat = payload.conversation.kind !== 'channel';
  // A channel can hold thousands of members; only a chat reads them all (the primary key covers both reads).
  const verified = chat
    ? (stmt(db, `${VERIFIED_MEMBERS} ORDER BY v.member`).all(accountId, payload.conversationId) as VerifiedMember[])
    : (stmt(db, `${VERIFIED_MEMBERS} AND v.member=?`).all(
        accountId,
        payload.conversationId,
        author,
      ) as VerifiedMember[]);
  const others = chat
    ? verified.filter((v) => v.member !== author && v.email.toLowerCase() !== own?.toLowerCase())
    : [];
  if (payload.direction === 'outgoing') return [...self('sender'), ...others.map((v) => party('to', v))];
  const sender = verified.find((v) => v.member === author);
  return [
    ...(sender ? [party('sender', sender)] : []),
    ...(chat ? self('to') : []),
    ...others.map((v) => party('to', v)),
  ];
}

/**
 * The typed row of a deleted Teams message. The record is deleted in the registry; the row keeps the message's place
 * in its thread (parent, time, provider revision) and no content.
 */
export function writeTeamsTombstoneRow(
  db: Db,
  record: SourceRecord,
  message: { conversation: string; id: string; parent: string | null; sentAt: number; revision: number },
): void {
  requireSource(record.kind === 'teams' && record.state === 'deleted', 'source-mismatch');
  stmt(
    db,
    `INSERT INTO teams_messages(record_id,account_id,conversation,message,parent,timestamp,revision,direction,mentions_self,
       context,normalized_title,normalized_body,normalized_preview,normalized_status,payload)
     VALUES(?,?,?,?,?,?,?,'incoming',0,'work',NULL,'','','source-empty',NULL)
     ON CONFLICT(record_id) DO UPDATE SET revision=excluded.revision,normalized_title=NULL,normalized_body='',
       normalized_preview='',normalized_status='source-empty',payload=NULL`,
  ).run(
    record.id,
    record.account_id,
    message.conversation,
    message.id,
    message.parent,
    message.sentAt,
    message.revision,
  );
}
