/**
 * The conversation star owner (unify-inbox-stars D4): Remove star and Star of one Inbox conversation, in the caller's
 * transaction (or its own when there is none). It writes through the existing owners only: the message-star owner
 * (src/db/stars/messageStars.ts), the Chat Favorite (chatFavorites.ts), the Brief mail star (inboxMailStars.ts) and
 * the conversation opt-out (setChatFavorite, chatLocalState.ts). It sends nothing: it returns the record ids whose
 * `message_stars` row is now `saving`, and main hands them to MessageStarSync after the commit.
 *
 * Remove star: the Brief conversation star goes; each held live message of the conversation whose effective star is on
 * gets the "not starred" choice (`saving` on Gmail and Outlook, the local opt-out on Apple Mail and WhatsApp, a deleted
 * row for an Only in Brief star). A Gmail or Outlook draft gets a Brief-local choice, never a provider write. A Slack
 * star of the conversation gets the conversation opt-out. A record retained Deleted at source is not a held live
 * message, so it keeps its own star and is never dispatched.
 *
 * Star: the conversation opt-out goes. A native source (Gmail, Outlook) stars the latest held live message through the
 * message-star owner (never a draft), unless the conversation is already starred; Apple Mail sets the Brief thread
 * mark; a chat source adds its Chat Favorite.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { requireSource } from '../../source/contract';
import { getSourceAccount, getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { isChatSource } from '../../shared/web/chat';
import { isStarSource } from '../../shared/web/messageStars';
import { STAR_CAPABILITY } from '../../shared/web/messageStarCapability';
import { effectiveStarredRecordsSql, setMessageStar } from '../stars/messageStars';
import { conversationFavoriteTarget } from '../chat/chatFavorites';
import { setChatFavorite } from '../chat/chatLocalState';
import { setMailStar } from './inboxMailStars';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE, inboxHeldWhere } from './inboxMembership';
import { starGroupKey, starHeldWhere, starOrigins } from './inboxStarEvidence';

const inTransaction = <T>(db: Db, run: () => T): T => (db.inTransaction ? run() : db.transaction(run).immediate());

/** SQL over the source row `m`: a message of the conversation `@identity` (native key or own record) of `@account`. */
const inConversation = (ref: InboxConversationRef): string =>
  ref.identity.kind === 'native'
    ? `m.account_id=@account AND m.${INBOX_NATIVE_COLUMN[ref.source]}=@identity`
    : 'm.account_id=@account AND m.record_id=@identity';

const params = (ref: InboxConversationRef) => ({ account: ref.accountId, identity: ref.identity.id });

/**
 * The held live messages of the conversation whose effective message star is on (never a retained record), each with
 * whether it is a Gmail or Outlook draft (`provider_draft`; the other sources have no drafts in their table).
 */
function starredMessages(db: Db, ref: InboxConversationRef, native: boolean): Array<{ id: string; draft: number }> {
  return stmt(
    db,
    `SELECT m.record_id id,${native ? 'm.provider_draft' : '0'} draft FROM ${INBOX_TABLE[ref.source]} m
      WHERE m.record_id IN (${effectiveStarredRecordsSql(ref.source)}) AND ${inConversation(ref)} AND ${starHeldWhere(ref.source)}`,
  ).all(params(ref)) as Array<{ id: string; draft: number }>;
}

/**
 * The latest held live message of a Gmail or Outlook conversation that is not a draft, by its history order; null when
 * it holds none. A draft is never the target of Star: it is not a message the provider list shows starred.
 */
function latestMessage(db: Db, ref: InboxConversationRef): string | null {
  return (
    (stmt(
      db,
      `SELECT m.record_id FROM ${INBOX_TABLE[ref.source]} m
        WHERE ${inConversation(ref)} AND ${inboxHeldWhere(ref.source)} AND m.provider_draft=0
        ORDER BY coalesce(m.timestamp,-8640000000000001) DESC,m.record_id DESC LIMIT 1`,
    )
      .pluck()
      .get(params(ref)) as string | undefined) ?? null
  );
}

/**
 * Remove star (`starred` false) or Star (`starred` true) of one conversation (D4). `granted` is whether the account
 * allows star sync: main reads it before its write transaction, as for one message's Star. Refuses an account pending
 * deletion or of another source (`inbox-account-removing`, `account-mismatch`), a chat record singleton's Star
 * (`inbox-star-unsupported`) and a Star with no held message (`inbox-star-target-missing`).
 */
export function setConversationStar(
  db: Db,
  ref: InboxConversationRef,
  starred: boolean,
  now: number,
  granted: boolean,
): { dispatch: string[] } {
  return inTransaction(db, () => {
    requireSource(getSourceAccount(db, ref.accountId).source === ref.source, 'account-mismatch');
    requireSource(!phaseHidden(getSourceConnection(db, ref.accountId).phase), 'inbox-account-removing');
    const native = isStarSource(ref.source) && STAR_CAPABILITY[ref.source] === 'native';
    const dispatch: string[] = [];
    // `provider` false writes a Brief-local choice that is never dispatched (a draft).
    const message = (recordId: string, on: boolean, provider = native): void => {
      if (setMessageStar(db, recordId, on, provider, now, granted).sync === 'saving') dispatch.push(recordId);
    };
    const chat = isChatSource(ref.source) ? conversationFavoriteTarget(ref) : null;
    if (starred) {
      if (isChatSource(ref.source)) {
        if (!chat) throw new Error('inbox-star-unsupported');
        // The Chat Favorite owner also deletes a Slack conversation opt-out.
        setChatFavorite(db, chat, true, now);
      } else if (native) {
        const latest = latestMessage(db, ref);
        requireSource(latest, 'inbox-star-target-missing');
        // Star applies to a conversation that is not starred: one already starred (a message, a Brief thread star) gets
        // no extra star on its latest message.
        const group = starOrigins(db, { id: ref.accountId, source: ref.source }, [
          { kind: ref.identity.kind, identity: ref.identity.id },
        ]).get(starGroupKey(ref.identity.kind, ref.identity.id));
        if (!group?.starred) message(latest, true);
      } else setMailStar(db, ref, true, now);
      return { dispatch };
    }
    // The Chat Favorite owner also records the opt-out of a conversation Slack starred.
    if (chat) setChatFavorite(db, chat, false, now);
    else if (!isChatSource(ref.source)) setMailStar(db, ref, false, now);
    // A draft never gets a provider write: its "not starred" choice stays Brief-local (provider-star rules never touch
    // drafts; a Gmail draft's id also changes on each save).
    for (const { id, draft } of starredMessages(db, ref, native)) message(id, false, native && draft !== 1);
    return { dispatch };
  });
}
