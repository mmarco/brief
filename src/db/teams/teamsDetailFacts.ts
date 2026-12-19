/**
 * The facts of a Teams message that Content and Chat show (unify-teams-shared-surfaces D5): the verified author, the
 * acquired reactions and the named files. They come from the stored payload and the conversation's held members only.
 */
import type { Db } from '../index';
import type { TeamsDetail } from '../../shared/web/sourceInspection';
import { cleanText } from '../source/inspectionHelpers';
import { visibleTeamsContactId } from './teamsContacts';
import { stmt } from '../statements';
import { decodeTeamsMessage } from './store';

type Facts = Pick<TeamsDetail, 'participants' | 'reactions' | 'files'>;

/** The held member ids of the account's own outgoing messages: the only evidence of the user's own member id. */
export function teamsOwnMembers(db: Db, accountId: string): Set<string> {
  return new Set(
    db
      .prepare(
        "SELECT DISTINCT json_extract(payload,'$.message.author') FROM teams_messages WHERE account_id=? AND direction='outgoing' AND payload IS NOT NULL",
      )
      .pluck()
      .all(accountId) as string[],
  );
}

export function teamsDetailFacts(
  db: Db,
  row: {
    accountId: string;
    conversation: string;
    payload: string | null;
    direction: 'incoming' | 'outgoing';
    timestamp: number;
  },
  /** Read only when a reaction needs it: the user's own member ids. */
  own: () => ReadonlySet<string>,
): Facts {
  if (row.payload === null) return { participants: [], reactions: [], files: [] };
  const message = decodeTeamsMessage(row.payload);
  const mine = message.reactions.length ? own() : new Set<string>();
  const name = db.prepare('SELECT name FROM teams_members WHERE account_id=? AND conversation=? AND member=?').pluck();
  const memberName = (member: string): string | null => {
    const held = name.get(row.accountId, row.conversation, member) as string | undefined;
    return held ? cleanText(held) : null;
  };
  const email =
    row.direction === 'incoming'
      ? (stmt(db, 'SELECT email FROM teams_verified_emails WHERE account_id=? AND conversation=? AND member=?')
          .pluck()
          .get(row.accountId, row.conversation, message.author) as string | undefined)
      : undefined;
  const contactId = visibleTeamsContactId(db, email ?? null);
  return {
    participants: [
      {
        role: 'sender',
        self: row.direction === 'outgoing',
        name: row.direction === 'outgoing' ? null : memberName(message.author),
        address: message.author,
        contact: contactId ? { id: contactId, name: null, verified: false } : null,
      },
    ],
    reactions: message.reactions.map((reaction) => {
      const self = mine.has(reaction.actor);
      return {
        emoji: cleanText(reaction.emoji),
        sender: self ? 'Me' : (memberName(reaction.actor) ?? 'Unknown person'),
        self,
        contact: null,
        timestamp: row.timestamp,
      };
    }),
    files: message.files.map((file) => ({ id: file.id, name: cleanText(file.name) })),
  };
}
