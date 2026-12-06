/** Indexed target state for reader controls: no renderer walk over every favorite or thread. */
import type { Db } from '../index';
import type { ChatFavoriteTarget, SourceDiscussionRef } from '../../shared/web/chat';
import {
  canonicalFavorite,
  chatFollowOverride,
  conversationFavoriteSet,
  requireConversation,
  searchFavoriteKeys,
} from './chatLocalState';
import { isContactFavorite } from '../contacts/contactGroups';
import { CHAT_ADAPTERS } from './adapters/index';
export function chatFavoriteState(db: Db, requested: ChatFavoriteTarget): boolean {
  const { key, target } = canonicalFavorite(db, requested);
  if (target.kind === 'contact') return isContactFavorite(db, target.contactId);
  if (target.kind === 'conversation') return conversationFavoriteSet(db, target.conversation, key);
  if (target.contactId) return searchFavoriteKeys(db, target.query, target.contactId).length > 0;
  return !!db.prepare('SELECT 1 FROM chat_favorites WHERE target_key=?').get(key);
}
export function chatDiscussionState(db: Db, ref: SourceDiscussionRef): { parentId: string; followed: boolean } {
  requireConversation(db, ref);
  const adapter = CHAT_ADAPTERS[ref.source];
  if (!adapter.discussionSupported) throw new Error('chat-discussion-unsupported');
  const parentId = adapter.discussionRoot(db, ref, ref.parentId);
  // Slack: whether Threads shows it (WS-03 D3), so the discussion view offers Follow exactly when it is not shown.
  const shown = adapter.threadShown?.(db, { ...ref, parentId });
  if (shown !== undefined) return { parentId, followed: shown };
  const local = chatFollowOverride(db, { ...ref, parentId });
  const provider = adapter.threadSubscribed(db, ref, parentId);
  return { parentId, followed: local ?? !!provider };
}
