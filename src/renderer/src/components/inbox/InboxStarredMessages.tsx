import { ContactOrigin } from '../NavigationLink';
import { Button, InlineAction } from '../ui/button';
/**
 * A Starred conversation's starred messages (inbox-filters "Starred lists conversations starred in a source or in
 * Brief"; complete-uat-ws03-chat-threads-stars D8): a disclosure naming how many ("1 starred message", "N starred
 * messages") that reads the group's starred messages only when opened, newest first, at most 50 a page
 * (`inboxStarredMessages`). Each message is a button naming its sender, time and a short excerpt, and opens the reader
 * at that exact record. While open, a `stars` change of the conversation's account reads page 1 again.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { InboxConversationRef } from '../../../../shared/web/inboxConversations';
import type { StarredMessageRow } from '../../../../shared/web/messageStars';
import type { InspectionItem } from '../../../../shared/web/sourceInspection';
import { brief } from '../../lib/brief.js';
import { formatListDate } from '../../lib/listDate';
import { Icon } from '../ui/Icon';
import { ContactProfileHover } from '../ContactProfileHover';

export const starredMessagesLabel = (count: number): string =>
  count === 1 ? '1 starred message' : `${count} starred messages`;

/** Who sent it, by the row rule: a group message's writer, the named person, the mail sender, else "Me" for an outgoing one. */
function senderOf(item: InspectionItem): string {
  return (
    item.who?.sender ??
    (item.who && !item.who.to ? item.who.name : null) ??
    item.from ??
    (item.direction === 'outgoing' ? 'Me' : 'Unknown sender')
  );
}

function senderContacts(item: InspectionItem): Array<{ id: string; displayName: string }> {
  const who = item.who;
  if (!who) return [];
  const shared = who.kind === 'group' ? who.senderShared : who.shared;
  if (shared) return shared.holders.map((holder) => ({ id: holder.id, displayName: holder.name }));
  const contact = who.kind === 'group' ? who.senderContact : who.kind === 'person' && !who.to ? who.contact : null;
  return contact ? [{ id: contact.id, displayName: contact.name ?? senderOf(item) }] : [];
}

export function InboxStarredMessages({
  conversation,
  count,
  onOpen,
}: {
  conversation: InboxConversationRef;
  count: number;
  onOpen: (recordId: string) => void;
}): JSX.Element {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<StarredMessageRow[]>([]),
    [next, setNext] = useState<string | null>(null),
    [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  // Only the newest read may settle the list.
  const ticket = useRef(0);
  const listId = useId();
  const load = async (cursor?: string): Promise<void> => {
    const mine = ++ticket.current;
    setStatus('loading');
    try {
      const page = await (cursor
        ? brief().inboxStarredMessages(conversation, cursor)
        : brief().inboxStarredMessages(conversation));
      if (mine !== ticket.current) return;
      setItems((held) => (cursor ? [...held, ...page.items] : page.items));
      setNext(page.nextCursor);
      setStatus('idle');
    } catch {
      if (mine === ticket.current) setStatus('error');
    }
  };
  useEffect(() => {
    if (!open) return;
    const off = brief().onInboxLocalChanged?.((change) => {
      if (change.kind !== 'stars') return;
      if (change.accountIds.length && !change.accountIds.includes(conversation.accountId)) return;
      void load();
    });
    return () => off?.();
  }, [open, conversation]);
  const toggle = (): void => {
    const opening = !open;
    setOpen(opening);
    if (opening) void load();
    else ++ticket.current;
  };
  return (
    <div className="inbox-starred-messages" data-testid="inbox-starred-messages">
      <InlineAction
        size="small"
        className="inbox-starred-messages__toggle"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={toggle}
      >
        <Icon name={open ? 'expand_less' : 'expand_more'} size={18} />
        {starredMessagesLabel(count)}
      </InlineAction>
      {open ? (
        <div id={listId}>
          {items.length ? (
            <ol className="inbox-starred-messages__list" aria-label={starredMessagesLabel(count)}>
              {items.map(({ item }) => (
                <li key={item.id}>
                  {(() => {
                    const contacts = senderContacts(item);
                    return (
                      <ContactOrigin.Provider value={item}>
                        <button
                          type="button"
                          className="inbox-starred-messages__item"
                          data-testid="inbox-starred-message"
                          onClick={() => onOpen(item.id)}
                        >
                          <span className="inbox-starred-messages__head">
                            <strong>
                              {contacts.length ? (
                                <ContactProfileHover contacts={contacts} interactiveChild>
                                  {senderOf(item)}
                                </ContactProfileHover>
                              ) : (
                                senderOf(item)
                              )}
                            </strong>
                            {item.timestamp !== null ? (
                              <time dateTime={new Date(item.timestamp).toISOString()}>
                                {formatListDate(item.timestamp, false, Date.now())}
                              </time>
                            ) : null}
                          </span>
                          <span className="inbox-starred-messages__excerpt">{item.preview}</span>
                        </button>
                        {contacts.length ? (
                          <ContactProfileHover
                            contacts={contacts}
                            label={`View ${senderOf(item)} profile`}
                            className="inbox-starred-messages__profile"
                          >
                            Profile
                          </ContactProfileHover>
                        ) : null}
                      </ContactOrigin.Provider>
                    );
                  })()}
                </li>
              ))}
            </ol>
          ) : null}
          {status === 'loading' ? <p role="status">Loading starred messages…</p> : null}
          {status === 'error' ? (
            <p role="alert">
              Starred messages are unavailable.{' '}
              <Button
                variant="secondary"
                size="compact"
                type="button"
                onClick={() => void load(items.length ? (next ?? undefined) : undefined)}
              >
                Retry
              </Button>
            </p>
          ) : null}
          {status === 'idle' && next ? (
            <InlineAction size="small" className="inbox-starred-messages__more" onClick={() => void load(next)}>
              Show more starred messages
            </InlineAction>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
