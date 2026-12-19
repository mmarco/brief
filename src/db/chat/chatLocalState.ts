/** Local Chat choices. No provider stars/subscriptions or legacy Ask rows are written here. */
import { accountsInMode } from '../accountMode';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { getSourceAccount, getSourceConnection, phaseHidden, type SourceAccount } from '../source/sourceAccounts';
import { resolveContactId } from '../contacts/contactClustering';
import { contactFavoriteHoldersSql, hasSourceContactFavorite } from '../contacts/contactGroups';
import { cleanText } from '../source/inspectionHelpers';
import { CHAT_ADAPTERS } from './adapters/index';
import {
  CHAT_SOURCES,
  isChatSource,
  validConversationRef,
  type ChatFavoriteTarget,
  type ChatNavigationChoice,
  type ChatNavigationState,
  type ChatScope,
  type ChatSource,
  type SourceConversationRef,
  type SourceDiscussionRef,
} from '../../shared/web/chat';
import { conversationStarOptOutSql } from './conversationStarOptOuts';

// The read-side SQL lives in a leaf module the Inbox star reads import; it stays exported here for Chat callers.
export { conversationStarOptOutSql };

export function requireChatAccount(db: Db, source: ChatSource, accountId: string): SourceAccount {
  const account = getSourceAccount(db, accountId);
  if (account.source !== source || !isChatSource(source)) throw new Error('invalid-chat-account');
  if (phaseHidden(getSourceConnection(db, accountId).phase)) throw new Error('chat-account-removing');
  return account;
}
export function requireConversation(db: Db, ref: SourceConversationRef): void {
  const account = requireChatAccount(db, ref.source, ref.accountId);
  if (!validConversationRef(ref, account)) throw new Error('invalid-chat-conversation');
  const { catalogTable: table, catalogNative: column } = CHAT_ADAPTERS[ref.source];
  if (
    !db
      .prepare(`SELECT 1 FROM ${table} WHERE account_id=? AND ${column}=?`)
      .get(ref.accountId, ref.nativeConversationId)
  )
    throw new Error('chat-conversation-missing');
}
export function chatScopeAccounts(db: Db, scope: ChatScope): Array<SourceAccount & { source: ChatSource }> {
  if (!Array.isArray(scope.sources) || !Array.isArray(scope.accountIds) || scope.sources.some((s) => !isChatSource(s)))
    throw new Error('invalid-chat-scope');
  if (
    scope.sources.length > CHAT_SOURCES.length ||
    scope.accountIds.length > 100 ||
    scope.accountIds.some((id) => typeof id !== 'string' || !id || id.length > 512)
  )
    throw new Error('invalid-chat-scope');
  for (const id of scope.accountIds)
    if (!isChatSource(getSourceAccount(db, id).source)) throw new Error('invalid-chat-account');
  if (!scope.sources.length) return [];
  // The account mode shows whole accounts (add-account-modes D4): every Chat read takes its accounts from here.
  const shown = accountsInMode(db);
  return (
    db
      .prepare(
        `SELECT a.* FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN (${scope.sources.map(() => '?').join(',')}) AND c.phase NOT IN ('disconnecting','deleting')
    ${scope.accountIds.length ? `AND a.id IN (${scope.accountIds.map(() => '?').join(',')})` : ''} ORDER BY a.source,a.id`,
      )
      .all(...scope.sources, ...scope.accountIds) as SourceAccount[]
  ).filter((a): a is SourceAccount & { source: ChatSource } => isChatSource(a.source) && (!shown || shown.has(a.id)));
}
const arrayOfStrings = (raw: string): string[] => {
  try {
    const a: unknown = JSON.parse(raw);
    return Array.isArray(a) ? a.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
};
/**
 * The one rule for a Chat choice (fix-chat-hidden-accounts D2, D3), used by the read and the save. A hidden id stays
 * only for an account of a selected source; a source whose accounts are all hidden is deselected with its ids, so
 * the selector never shows a source that lists nothing. `accountIds` is the read scope: empty while nothing is hidden.
 */
function resolveChatNavigation(db: Db, choice: ChatNavigationChoice): ChatNavigationState {
  const requested = new Set(choice.hiddenAccountIds);
  const sources: ChatSource[] = [],
    hidden: string[] = [],
    shown: string[] = [];
  for (const source of new Set(choice.sources)) {
    const ids = chatScopeAccounts(db, { sources: [source], accountIds: [] }).map((a) => a.id);
    const sourceHidden = ids.filter((id) => requested.has(id));
    if (ids.length && sourceHidden.length === ids.length) continue;
    sources.push(source);
    hidden.push(...sourceHidden);
    shown.push(...ids.filter((id) => !requested.has(id)));
  }
  return {
    mode: choice.mode,
    sources,
    accountIds: hidden.length ? shown.sort() : [],
    hiddenAccountIds: hidden.sort(),
  };
}
export function getChatNavigation(db: Db): ChatNavigationState {
  const row = db
    .prepare('SELECT mode,sources_json,hidden_accounts_json FROM chat_navigation_state WHERE singleton=1')
    .get() as { mode: 'chat' | 'brief'; sources_json: string; hidden_accounts_json: string } | undefined;
  if (!row) return { mode: 'brief', sources: [...CHAT_SOURCES], accountIds: [], hiddenAccountIds: [] };
  return resolveChatNavigation(db, {
    mode: row.mode,
    // An earlier profile saved its Teams visibility as a 'teams' entry here: it reads as Teams selected.
    sources: arrayOfStrings(row.sources_json).filter(isChatSource),
    hiddenAccountIds: arrayOfStrings(row.hidden_accounts_json),
  });
}
export function setChatNavigation(db: Db, choice: ChatNavigationChoice): ChatNavigationState {
  if (choice.mode !== 'chat' && choice.mode !== 'brief') throw new Error('invalid-chat-mode');
  if (
    !Array.isArray(choice.sources) ||
    !Array.isArray(choice.hiddenAccountIds) ||
    choice.sources.length > CHAT_SOURCES.length ||
    choice.sources.some((s) => !isChatSource(s)) ||
    choice.hiddenAccountIds.length > 100 ||
    choice.hiddenAccountIds.some((id) => typeof id !== 'string' || !id || id.length > 512)
  )
    throw new Error('invalid-chat-scope');
  const next = resolveChatNavigation(db, choice);
  db.prepare(
    `INSERT INTO chat_navigation_state(singleton,mode,sources_json,hidden_accounts_json) VALUES(1,?,?,?)
    ON CONFLICT(singleton) DO UPDATE
    SET mode=excluded.mode,sources_json=excluded.sources_json,hidden_accounts_json=excluded.hidden_accounts_json`,
  ).run(next.mode, JSON.stringify(next.sources), JSON.stringify(next.hiddenAccountIds));
  return next;
}
export function setChatFollow(db: Db, ref: SourceDiscussionRef, followed: boolean, now: number): void {
  requireConversation(db, ref);
  const adapter = CHAT_ADAPTERS[ref.source];
  if (!adapter.discussionSupported || !ref.parentId || ref.parentId.length > 512)
    throw new Error('chat-discussion-unsupported');
  const held = adapter.followHeld(db, ref, ref.parentId);
  if (!held) throw new Error('chat-discussion-missing');
  db.prepare(
    `INSERT INTO chat_follow_overrides VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,conversation_id,parent_id)
    DO UPDATE SET followed=excluded.followed,updated_at=excluded.updated_at`,
  ).run(ref.accountId, ref.source, ref.nativeConversationId, ref.parentId, Number(followed), now);
}
export function chatFollowOverride(db: Db, ref: SourceDiscussionRef): boolean | null {
  const row = db
    .prepare(
      'SELECT followed FROM chat_follow_overrides WHERE account_id=? AND source=? AND conversation_id=? AND parent_id=?',
    )
    .get(ref.accountId, ref.source, ref.nativeConversationId, ref.parentId) as { followed: number } | undefined;
  return row ? row.followed === 1 : null;
}

export function canonicalFavorite(db: Db, target: ChatFavoriteTarget): { key: string; target: ChatFavoriteTarget } {
  if (target.kind === 'conversation') {
    requireConversation(db, target.conversation);
    return {
      key: JSON.stringify([
        'conversation',
        target.conversation.source,
        target.conversation.accountId,
        target.conversation.nativeConversationId,
      ]),
      target,
    };
  }
  if (target.kind === 'contact') {
    const contactId = resolveContactId(db, target.contactId);
    if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId)) throw new Error('chat-contact-missing');
    return { key: JSON.stringify(['contact', contactId]), target: { kind: 'contact', contactId } };
  }
  if (target.kind !== 'search' || (!target.query.trim() && !target.contactId) || target.query.length > 4096)
    throw new Error('invalid-chat-favorite');
  if (!target.contactId) return { key: JSON.stringify(['search', target.query]), target };
  const contactId = resolveContactId(db, target.contactId);
  return { key: JSON.stringify(['search', target.query, contactId]), target: { ...target, contactId } };
}
export function searchFavoriteKeys(db: Db, query: string, contactId: string): string[] {
  return (
    db
      .prepare(
        `SELECT target_key FROM chat_favorites WHERE kind='search' AND query=?
    AND search_contact_id IN (${contactFavoriteHoldersSql('?')})`,
      )
      .all(query, contactId) as { target_key: string }[]
  ).map(({ target_key }) => target_key);
}

export function setChatFavorite(db: Db, requested: ChatFavoriteTarget, favorite: boolean, now: number): void {
  db.transaction(() => {
    const { key, target } = canonicalFavorite(db, requested);
    if (target.kind === 'contact') {
      const holders = contactFavoriteHoldersSql('?');
      if (favorite) {
        db.prepare(`DELETE FROM contact_favorite_opt_outs WHERE contact_id IN (${holders})`).run(target.contactId);
        db.prepare(
          `DELETE FROM chat_favorites WHERE kind='contact' AND contact_id IN (${holders}) AND contact_id<>?`,
        ).run(target.contactId, target.contactId);
      } else {
        db.prepare(`DELETE FROM chat_favorites WHERE kind='contact' AND contact_id IN (${holders})`).run(
          target.contactId,
        );
        if (hasSourceContactFavorite(db, target.contactId))
          db.prepare(
            `INSERT INTO contact_favorite_opt_outs(contact_id,chosen_at) VALUES(?,?)
             ON CONFLICT(contact_id) DO UPDATE SET chosen_at=excluded.chosen_at`,
          ).run(target.contactId, now);
        return;
      }
    }
    // unify-inbox-stars D4: Remove favorite on a conversation Slack starred records the Brief-local opt-out, so the
    // Slack origin leaves Favorites too; Add favorite deletes it, so the Slack origin returns beside the local one.
    const slack = target.kind === 'conversation' && target.conversation.source === 'slack' ? target.conversation : null;
    if (target.kind === 'search' && target.contactId) {
      const existing = searchFavoriteKeys(db, target.query, target.contactId);
      if (favorite && existing.length) return;
      if (!favorite) {
        for (const oldKey of existing) db.prepare('DELETE FROM chat_favorites WHERE target_key=?').run(oldKey);
        return;
      }
      if (!db.prepare('SELECT 1 FROM contacts WHERE id=?').get(target.contactId))
        throw new Error('chat-contact-missing');
    }
    if (!favorite) {
      db.prepare('DELETE FROM chat_favorites WHERE target_key=?').run(key);
      if (slack && slackConversationStarred(db, slack.accountId, slack.nativeConversationId))
        setConversationStarOptOut(db, { ...slack, source: 'slack' }, true, now);
      return;
    }
    if (slack) setConversationStarOptOut(db, { ...slack, source: 'slack' }, false, now);
    db.prepare(
      `INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,contact_id,query,created_at)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(target_key) DO UPDATE SET created_at=excluded.created_at
    WHERE excluded.kind='contact' AND excluded.created_at>chat_favorites.created_at`,
    ).run(
      randomUUID(),
      key,
      target.kind,
      target.kind === 'conversation' ? target.conversation.accountId : null,
      target.kind === 'conversation' ? target.conversation.source : null,
      target.kind === 'conversation' ? target.conversation.nativeConversationId : null,
      target.kind === 'contact' ? target.contactId : null,
      target.kind === 'search' ? target.query : null,
      now,
    );
    if (target.kind === 'search' && target.contactId)
      db.prepare('UPDATE chat_favorites SET search_contact_id=? WHERE target_key=?').run(target.contactId, key);
  }).immediate();
}
/**
 * unify-inbox-stars D3: the Brief-local "not starred" choice on a conversation that the source starred. Only Slack has
 * a conversation-level source star. The choice stays until the user stars the conversation again in Brief; a source
 * check never removes it (D5). An account pending deletion refuses a new choice. A repeated set writes nothing (the
 * first `chosen_at` stays), so it does not move the account's Inbox revision.
 */
export function setConversationStarOptOut(
  db: Db,
  ref: { source: 'slack'; accountId: string; nativeConversationId: string },
  optedOut: boolean,
  now: number,
): void {
  requireConversation(db, ref);
  if (optedOut)
    db.prepare(
      `INSERT INTO conversation_star_opt_outs(account_id,source,conversation_id,chosen_at) VALUES(?,?,?,?)
       ON CONFLICT(account_id,source,conversation_id) DO NOTHING`,
    ).run(ref.accountId, ref.source, ref.nativeConversationId, now);
  else
    db.prepare('DELETE FROM conversation_star_opt_outs WHERE account_id=? AND source=? AND conversation_id=?').run(
      ref.accountId,
      ref.source,
      ref.nativeConversationId,
    );
}
/** Slack's own star of the account's conversation (its catalog row). */
function slackConversationStarred(db: Db, accountId: string, conversationId: string): boolean {
  return !!db
    .prepare('SELECT 1 FROM slack_conversations WHERE account_id=? AND conversation_id=? AND starred=1')
    .get(accountId, conversationId);
}
/**
 * The conversation's effective Favorite (chat-favorites delta): its local Favorite, or Slack's star of the conversation
 * when no Brief-local opt-out hides it.
 */
export function conversationFavoriteSet(db: Db, ref: SourceConversationRef, key: string): boolean {
  if (db.prepare('SELECT 1 FROM chat_favorites WHERE target_key=?').get(key)) return true;
  return (
    ref.source === 'slack' &&
    slackConversationStarred(db, ref.accountId, ref.nativeConversationId) &&
    !db
      .prepare(`SELECT ${conversationStarOptOutSql('slack', '?', '?')} v`)
      .pluck()
      .get(ref.accountId, ref.nativeConversationId)
  );
}
export function removeChatFavorite(db: Db, id: string, now: number): void {
  const row = db.prepare('SELECT kind,source,account_id,conversation_id FROM chat_favorites WHERE id=?').get(id) as
    { kind: string; source: ChatSource; account_id: string; conversation_id: string } | undefined;
  // A conversation Favorite is removed as Remove favorite on its target, so a Slack star of it leaves Favorites too. A
  // conversation no longer in its catalog keeps the plain delete; every other refusal is raised.
  if (row?.kind === 'conversation') {
    const conversation = { source: row.source, accountId: row.account_id, nativeConversationId: row.conversation_id };
    try {
      requireConversation(db, conversation);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'chat-conversation-missing') throw error;
      db.prepare('DELETE FROM chat_favorites WHERE id=?').run(id);
      return;
    }
    setChatFavorite(db, { kind: 'conversation', conversation }, false, now);
    return;
  }
  const contact = db.prepare("SELECT contact_id FROM chat_favorites WHERE id=? AND kind='contact'").pluck().get(id);
  if (typeof contact === 'string') {
    const contactId = resolveContactId(db, contact);
    if (db.prepare('SELECT 1 FROM contacts WHERE id=?').get(contactId)) {
      setChatFavorite(db, { kind: 'contact', contactId }, false, now);
      return;
    }
  }
  db.prepare('DELETE FROM chat_favorites WHERE id=?').run(id);
}
export function chatContactLabel(db: Db, id: string): { id: string; label: string; available: boolean } {
  const current = resolveContactId(db, id);
  const row = db.prepare('SELECT display_name FROM contacts WHERE id=?').get(current) as
    { display_name: string } | undefined;
  return { id: current, label: row ? cleanText(row.display_name) : 'Contact unavailable', available: !!row };
}
