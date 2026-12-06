/**
 * The emoji picker's data from main (add-emoji-reactions-and-picker D7): the recent list in the preferences and the
 * custom emoji of one Slack account. EmojiPicker itself reads nothing, so the component gallery shows it without IPC.
 * A composer or a reaction control reads these hooks and passes the result to the picker.
 */
import { useCallback, useEffect, useState } from 'react';
import type { SlackEmojiListItem } from '../../../../shared/web/sourceEmoji.js';
import { RECENT_EMOJI_LIMIT, type RecentEmoji } from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import type { PickedEmoji } from './EmojiPicker';

const sameEntry = (a: RecentEmoji, b: RecentEmoji): boolean =>
  'char' in a
    ? 'char' in b && a.char === b.char
    : 'custom' in b && a.custom === b.custom && a.accountId === b.accountId;

/**
 * The recent list, newest first, and `record` for a choice. A custom choice is recorded with its account; without an
 * account it is not recorded. Recording shows at once and is saved by main, which keeps the limit. With `enabled`
 * false the list is not read yet: a composer reads it when its picker first opens.
 */
export function useRecentEmoji(enabled = true): {
  recent: readonly RecentEmoji[];
  record(picked: PickedEmoji, accountId?: string): void;
} {
  const [recent, setRecent] = useState<readonly RecentEmoji[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    brief()
      .getRecentEmoji()
      .then(
        (list) => live && setRecent(list),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [enabled]);
  const record = useCallback((picked: PickedEmoji, accountId?: string): void => {
    const entry: RecentEmoji | null =
      'char' in picked ? { char: picked.char } : accountId ? { custom: picked.custom, accountId } : null;
    if (!entry) return;
    setRecent((list) => [entry, ...list.filter((item) => !sameEntry(item, entry))].slice(0, RECENT_EMOJI_LIMIT));
    brief()
      .addRecentEmoji(entry)
      .then(setRecent, () => undefined);
  }, []);
  return { recent, record };
}

/** The custom emoji of one Slack account, or undefined while unread, on a failed read and without an account. */
export function useSlackEmojiCatalog(accountId: string | undefined): readonly SlackEmojiListItem[] | undefined {
  const [catalog, setCatalog] = useState<{ accountId: string; items: readonly SlackEmojiListItem[] } | null>(null);
  useEffect(() => {
    if (!accountId) return;
    let live = true;
    brief()
      .slackEmojiCatalog({ accountId })
      .then(
        (items) => live && setCatalog({ accountId, items }),
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [accountId]);
  // A catalog read for another account never shows in this account's picker.
  return accountId && catalog?.accountId === accountId ? catalog.items : undefined;
}
