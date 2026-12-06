import type { Db } from '../index';
import { page, type ReaderReads } from '../readerReads';
import { requireChatAccount } from '../chat/chatLocalState';
import { slackPickerRows } from './slackConversations';
import { slackEmojiList, type SlackEmojiListItem } from './slackEmoji';

/** The emoji picker's custom emoji of one Slack account (add-emoji-reactions-and-picker D7). */
export function slackEmojiCatalog(db: Db, request: { accountId: string }): SlackEmojiListItem[] {
  requireChatAccount(db, 'slack', request.accountId);
  return slackEmojiList(db, request.accountId);
}

export const slackReads = {
  slackPickerRows: page(slackPickerRows),
  slackEmojiCatalog: page(slackEmojiCatalog),
} satisfies ReaderReads;
