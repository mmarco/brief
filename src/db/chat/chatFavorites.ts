import { createHash } from 'node:crypto';
import type { Db } from '../index';
export function isContactChatFavorite(db: Db, id: string): boolean {
  return !!db.prepare("SELECT 1 FROM chat_favorites WHERE id=? AND kind='contact'").get(id);
}
import {
  isChatSource,
  type ChatFavorite,
  type ChatFavoriteTarget,
  type ChatFavoritesPage,
  type ChatFavoritesRequest,
} from '../../shared/web/chat';
import type { InboxConversationRef } from '../../shared/web/inboxConversations';
import { chatContactLabel, chatScopeAccounts, setChatFavorite } from './chatLocalState';
import { conversationStarOptOutSql } from './conversationStarOptOuts';
import { chatLimit, conversationKey } from './chatConversations';
import { chatDescriptor, type ChatDescriptor } from './chatLabels';
import { decodeChatCursor, encodeChatCursor } from '../_cursor';
import { cleanText } from '../source/inspectionHelpers';
import { resolveContactId } from '../contacts/contactClustering';
import { isContactFavorite, sourceFavoriteContactIds } from '../contacts/contactGroups';

interface FavoriteRow {
  id: string;
  kind: 'conversation' | 'contact' | 'search';
  source: 'slack' | 'whatsapp' | 'imessage';
  account_id: string;
  conversation_id: string;
  contact_id: string;
  query: string;
  search_contact_id: string | null;
  created_at: number;
}
const favoriteKind = (kind: ChatDescriptor['kind']): NonNullable<ChatFavorite['conversationKind']> =>
  kind === 'im' ? 'direct' : kind === 'mpim' ? 'group' : kind;
/** Every favorite in the scope, whatever its age or imported history (REV-19), alphabetically, in cursor pages of at most 50. */
export function listChatFavorites(db: Db, request: ChatFavoritesRequest): ChatFavoritesPage {
  const limit = chatLimit(request.limit),
    scope = request.scope ?? { sources: ['slack', 'whatsapp', 'imessage'], accountIds: [] },
    allowed = new Set(chatScopeAccounts(db, scope).map((a) => a.id));
  const cursorScope = `favorites:${JSON.stringify([[...new Set(scope.sources)].sort(), [...new Set(scope.accountIds)].sort()])}`,
    cursor = request.cursor ? decodeChatCursor(request.cursor, cursorScope) : null;
  const collection = new Map<string, ChatFavorite>();
  for (const r of db.prepare('SELECT * FROM chat_favorites ORDER BY created_at DESC,id DESC').all() as FavoriteRow[]) {
    if (r.kind === 'conversation' && !allowed.has(r.account_id)) continue;
    const ref = { source: r.source, accountId: r.account_id, nativeConversationId: r.conversation_id };
    const searchContact = r.kind === 'search' && r.search_contact_id ? chatContactLabel(db, r.search_contact_id) : null;
    const key =
      r.kind === 'conversation'
        ? `conversation:${conversationKey(ref)}`
        : r.kind === 'contact'
          ? `contact:${resolveContactId(db, r.contact_id)}`
          : `search:${searchContact ? JSON.stringify([r.query, searchContact.id]) : r.query}`;
    if (collection.has(key)) continue;
    let favorite: ChatFavorite;
    if (r.kind === 'contact') {
      const current = chatContactLabel(db, r.contact_id);
      if (current.available && !isContactFavorite(db, current.id)) continue;
      favorite = {
        id: key,
        target: { kind: 'contact', contactId: current.id },
        label: current.label,
        available: current.available,
        createdAt: r.created_at,
      };
    } else if (r.kind === 'search')
      favorite = {
        id: key,
        target: { kind: 'search', query: r.query, ...(searchContact ? { contactId: searchContact.id } : {}) },
        label: searchContact
          ? [cleanText(r.query), searchContact.available ? `@${searchContact.label}` : 'Contact unavailable']
              .filter(Boolean)
              .join(' · ')
          : cleanText(r.query),
        available: true,
        createdAt: r.created_at,
      };
    else {
      try {
        const descriptor = chatDescriptor(db, ref);
        favorite = {
          id: key,
          target: { kind: 'conversation', conversation: ref },
          label: descriptor.label,
          conversationKind: favoriteKind(descriptor.kind),
          mute: descriptor.mute,
          available: true,
          createdAt: r.created_at,
        };
      } catch {
        favorite = {
          id: key,
          target: { kind: 'conversation', conversation: ref },
          label: 'Conversation unavailable',
          available: false,
          createdAt: r.created_at,
        };
      }
    }
    collection.set(key, { ...favorite, origins: ['local'], localId: r.id });
  }
  for (const contactId of sourceFavoriteContactIds(db)) {
    const key = `contact:${contactId}`;
    const local = collection.get(key);
    if (local) local.origins = ['local', 'provider'];
    else {
      const { label } = chatContactLabel(db, contactId);
      collection.set(key, {
        id: key,
        target: { kind: 'contact', contactId },
        label,
        available: true,
        origins: ['provider'],
        createdAt: null,
      });
    }
  }
  // gstack-shortcut(dec-chat-native-favorites-deferred): WhatsApp pins/message stars and imsg expose no conversation Favorites membership; see TODOS.md.
  for (const accountId of allowed)
    for (const row of db
      // A Slack star that a Brief-local opt-out hides is no Favorite (unify-inbox-stars D3).
      .prepare(
        `SELECT s.conversation_id FROM slack_conversations s WHERE s.account_id=? AND s.starred=1
          AND NOT ${conversationStarOptOutSql('slack', 's.account_id', 's.conversation_id')}`,
      )
      .all(accountId) as Array<{ conversation_id: string }>) {
      const ref = { source: 'slack' as const, accountId, nativeConversationId: row.conversation_id },
        key = `conversation:${conversationKey(ref)}`,
        local = collection.get(key);
      if (local) {
        local.origins = ['local', 'provider'];
        continue;
      }
      const descriptor = chatDescriptor(db, ref);
      collection.set(key, {
        id: key,
        target: { kind: 'conversation', conversation: ref },
        label: descriptor.label,
        conversationKind: favoriteKind(descriptor.kind),
        mute: descriptor.mute,
        available: true,
        origins: ['provider'],
        createdAt: null,
      });
    }
  const rows = [...collection.values()].sort((a, b) => {
    const left = a.label.toLocaleLowerCase(),
      right = b.label.toLocaleLowerCase();
    return left < right ? -1 : left > right ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(rows.map((r) => [r.id, r.label, r.available, r.origins, r.localId, r.conversationKind])))
    .digest('hex');
  if (cursor && cursor.order !== fingerprint) throw new Error('chat-cursor-stale');
  const position = cursor ? rows.findIndex((r) => r.id === cursor.id) : -1;
  if (cursor && position < 0) throw new Error('invalid-chat-cursor');
  const items = rows.slice(position + 1, position + 1 + limit),
    last = items.at(-1);
  return {
    items,
    total: rows.length,
    nextCursor: rows.length > position + 1 + limit && last ? encodeChatCursor(cursorScope, fingerprint, last.id) : null,
  };
}

/** An Inbox chat conversation's Favorite target: the native conversation id is the Favorite's conversation_id. A record singleton has none. */
export function conversationFavoriteTarget(
  ref: InboxConversationRef,
): Extract<ChatFavoriteTarget, { kind: 'conversation' }> | null {
  if (!isChatSource(ref.source) || ref.identity.kind !== 'native') return null;
  return {
    kind: 'conversation',
    conversation: { source: ref.source, accountId: ref.accountId, nativeConversationId: ref.identity.id },
  };
}

/** Inbox's Brief star on a chat is its local Favorite (chat-favorites delta); setChatFavorite stays the one owner of that choice. */
export function setChatConversationStar(db: Db, ref: InboxConversationRef, starred: boolean, now = Date.now()): void {
  const target = conversationFavoriteTarget(ref);
  if (!target) throw new Error('inbox-star-unsupported');
  setChatFavorite(db, target, starred, now);
}
