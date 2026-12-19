import { useReadDay } from '../../lib/useReadDay';
import { hasReadStatus } from '../../../../shared/web/inboxDateRange';
import { useRecordDelete } from '../SourceRecordDelete';
import { InboxReplyLayout } from '../inbox/InboxReplyLayout';
import { showToast } from '../../lib/openInSource';
import { IconButton, InlineAction } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext.js';
import { CHAT_CAPABILITIES, type SourceConversationRef } from '../../../../shared/web/chat';
import { REACTION_REASON_TEXT, type ReactionAvailability } from '../../../../shared/web/messageReactions';
import { useMessageReaction } from '../../lib/useMessageReaction';
import { ReactionGlyph, ReactionNoteLine, ReactionPicker } from '../content-detail/MessageReactions';
import { messageReplyDestination, messageReplyTarget } from '../../lib/chatMessageActions';
import { ReaderReplyContext } from '../inbox/readerReplyContext';
import { contentHref } from '../../lib/openContent';
import { Icon } from '../ui/Icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import './message-actions.css';
import { MessageStar } from '../stars/MessageStar';
import { isStarSource } from '../../../../shared/web/messageStars';

type Action = 'reply' | 'unread' | 'record' | 'copy';
/** The latest Reply activation across rows: a slower, older one never retargets the reader's reply box. */
let replySequence = 0;
interface Props {
  timestamp?: number | null;
  localDelete?: { title?: string | null | undefined } | undefined;
  recordId: string;
  expected?: Pick<SourceConversationRef, 'source' | 'accountId'> | undefined;
  unavailable?: boolean | undefined;
  density?: 'default' | 'compact' | 'mini';
  onReadChoice?: ((id: string) => void | ((saved: boolean) => void)) | undefined;
  onOpenRecord?: ((id: string) => void) | undefined;
  /**
   * Whether the user can react to this live record (add-emoji-reactions-and-picker D6). A reason makes React
   * unavailable. `unchecked` offers React without an availability read, and main checks the request at the click (a
   * Contact history row). Absent, no React is drawn: a host with no live record has none. Slack and WhatsApp only.
   */
  canReact?: ReactionAvailability | 'unchecked' | undefined;
  /**
   * A Slack reply that its Thread shows: the Thread field already replies in that thread, so the toolbar has no Reply
   * (refine-dock-citations-and-inbox-controls D5).
   */
  threadReply?: boolean | undefined;
  /** The message text Brief holds, as it is. With it, Show more offers Copy message; a message without text has none. */
  copyText?: string | null | undefined;
  /**
   * A source's own action owner in this toolbar (Teams: TeamsMessageEntry.tsx), shown only where CHAT_CAPABILITIES and
   * that owner allow: its Star in place of the shared Star, its React in place of the shared React, and its items at
   * the end of Show more.
   */
  sourceStar?: ReactNode;
  sourceReact?: ReactNode;
  sourceMenuItems?: ReactNode;
}
/** Shared across full messages, bounded previews and Contact history rows. */
export function ChatMessageActions(props: Props): JSX.Element {
  // A record replacement cannot reuse an open portal, pending action or focus owner.
  return <MessageActions key={props.recordId} {...props} />;
}
function MessageActions({
  timestamp,
  localDelete,
  recordId,
  expected,
  unavailable = false,
  density = 'default',
  onReadChoice,
  onOpenRecord,
  canReact,
  threadReply = false,
  copyText,
  sourceStar,
  sourceReact,
  sourceMenuItems,
}: Props): JSX.Element {
  const day = useReadDay();
  const navigate = useNavigationNavigate('drilldown'),
    location = useLocation(),
    inlineInbox = useContext(InboxReplyLayout),
    readerReply = useContext(ReaderReplyContext),
    trigger = useRef<HTMLButtonElement>(null),
    scope = useRef<HTMLElement | null>(null),
    epoch = useRef(0),
    active = useRef(false);
  const deletion = useRecordDelete({ recordId, title: localDelete?.title }, trigger);
  const canDelete = !!localDelete && !unavailable;
  const [open, setOpen] = useState(false),
    [pending, setPending] = useState<Action | null>(null),
    [failed, setFailed] = useState<Action | null>(null),
    [notice, setNotice] = useState<{ action: Action; text: string } | null>(null),
    [picking, setPicking] = useState(false);
  const reaction = useMessageReaction(recordId);
  const reactSource =
    canReact !== undefined &&
    (expected?.source === 'slack' || expected?.source === 'whatsapp') &&
    CHAT_CAPABILITIES[expected.source].reactions
      ? expected.source
      : null;
  const reactBlocked = unavailable
    ? 'This message is unavailable'
    : canReact && canReact !== 'unchecked' && !canReact.ok
      ? REACTION_REASON_TEXT[canReact.reason]
      : null;
  useEffect(() => {
    ++epoch.current;
    active.current = false;
    setOpen(false);
    setPending(null);
    setFailed(null);
    setNotice(null);
    return () => {
      ++epoch.current;
      active.current = false;
    };
  }, [location.key, unavailable]);
  const run = async (action: Action): Promise<void> => {
    if (active.current || (unavailable && action !== 'record' && action !== 'copy')) return;
    active.current = true;
    const ticket = epoch.current;
    setPending(action);
    setFailed(null);
    setNotice(null);
    let settleUnread: void | ((saved: boolean) => void) = undefined;
    try {
      if (action === 'unread') {
        settleUnread = onReadChoice?.(recordId);
        await brief().markChatRecords([recordId], false);
        if (typeof settleUnread === 'function') settleUnread(true);
        if (epoch.current === ticket) setNotice({ action, text: 'Marked unread.' });
      } else if (action === 'reply') {
        if (expected?.source === 'imessage') {
          const result = await brief().openImessageInMessages({ kind: 'reply', recordId });
          if (epoch.current === ticket) setNotice({ action, text: result.instruction });
        } else if (readerReply && readerReply.available?.() !== false) {
          // The shared live reader keeps Reply in its own reply box (improve-inbox-reply-composers D4). A reader that
          // shows no box (the conversation is unavailable) navigates as before.
          const sequence = ++replySequence;
          const reply = await messageReplyTarget(recordId, expected);
          if (epoch.current !== ticket || sequence !== replySequence) return;
          readerReply.setChatTarget(
            reply.whatsappQuote
              ? { parentId: null, quote: reply.whatsappQuote }
              : { parentId: reply.parentId, ...(inlineInbox ? { recordId } : {}) },
          );
          readerReply.focus();
        } else {
          const destination = await messageReplyDestination(recordId, expected);
          if (epoch.current !== ticket) return;
          onOpenRecord?.(recordId);
          navigate(destination.href, {
            state: {
              chatReplyFocus: `${recordId}:${Date.now()}`,
              ...(destination.whatsappQuote ? { whatsappQuote: destination.whatsappQuote } : {}),
            },
          });
        }
      } else if (action === 'copy') {
        // The user's own choice: the held text goes to the clipboard as it is, and nothing is read or marked.
        await navigator.clipboard.writeText(copyText ?? '');
        if (epoch.current === ticket) showToast({ message: 'Message copied.' });
      } else {
        onOpenRecord?.(recordId);
        navigate(contentHref(recordId));
      }
    } catch {
      if (action === 'unread' && typeof settleUnread === 'function') settleUnread(false);
      if (epoch.current === ticket) {
        setFailed(action);
        setNotice({
          action,
          text:
            action === 'unread'
              ? 'Could not mark this message unread.'
              : action === 'copy'
                ? 'Could not copy this message.'
                : 'This message is unavailable.',
        });
      }
    } finally {
      if (epoch.current === ticket) {
        active.current = false;
        setPending(null);
      }
    }
  };
  const disabled = unavailable || pending !== null;
  const compact = density !== 'default';
  const buttonSize = compact ? 'small' : 'default';
  const iconSize = density === 'mini' ? 14 : 16;
  return (
    <>
      <TooltipProvider delayDuration={400}>
        <div
          className="chat-message-actions"
          role="group"
          aria-label="Message actions"
          data-menu-open={open || picking || undefined}
          data-pending={pending || undefined}
          onClick={(event) => event.stopPropagation()}
        >
          {sourceStar ?? (
            <MessageStar
              recordId={recordId}
              source={expected && isStarSource(expected.source) ? expected.source : undefined}
              unavailable={unavailable}
              compact={compact}
              iconSize={iconSize}
            />
          )}
          {sourceReact && !reactSource ? (
            sourceReact
          ) : reactSource ? (
            <Tooltip>
              {reactBlocked ? (
                <TooltipTrigger asChild>
                  <IconButton
                    variant="ghost"
                    size={buttonSize}
                    type="button"
                    label="React"
                    title={reactBlocked}
                    unavailableReason={reactBlocked}
                  >
                    <Icon name="add_reaction" size={iconSize} />
                  </IconButton>
                </TooltipTrigger>
              ) : (
                <ReactionPicker
                  source={reactSource}
                  accountId={expected?.accountId}
                  onOpenChange={setPicking}
                  // The user's own pick: one request with a new request ID. Nothing is sent on reveal or open.
                  onPick={(emoji) => void reaction.react(emoji, 'add')}
                  trigger={
                    <TooltipTrigger asChild>
                      <IconButton
                        variant="ghost"
                        size={buttonSize}
                        type="button"
                        label="React"
                        title="React"
                        disabled={pending !== null}
                      >
                        <Icon name="add_reaction" size={iconSize} />
                      </IconButton>
                    </TooltipTrigger>
                  }
                />
              )}
              <TooltipContent>{reactBlocked ?? 'React'}</TooltipContent>
            </Tooltip>
          ) : null}
          {threadReply ? null : (
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  variant="ghost"
                  size={buttonSize}
                  type="button"
                  label={expected?.source === 'imessage' ? 'Reply in Messages' : 'Reply'}
                  title={
                    unavailable
                      ? 'This message is unavailable'
                      : expected?.source === 'imessage'
                        ? 'Reply in Messages'
                        : 'Reply'
                  }
                  disabled={disabled}
                  onClick={() => void run('reply')}
                >
                  <Icon name="reply" size={iconSize} />
                </IconButton>
              </TooltipTrigger>
              <TooltipContent>{expected?.source === 'imessage' ? 'Reply in Messages' : 'Reply'}</TooltipContent>
            </Tooltip>
          )}
          {hasReadStatus(timestamp, day) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  variant="ghost"
                  size={buttonSize}
                  type="button"
                  className="chat-message-actions__unread"
                  label="Mark unread"
                  title={unavailable ? 'This message is unavailable' : 'Mark unread'}
                  disabled={disabled}
                  onClick={() => void run('unread')}
                >
                  <Icon name="mark_chat_unread" size={iconSize} />
                </IconButton>
              </TooltipTrigger>
              <TooltipContent>Mark unread</TooltipContent>
            </Tooltip>
          )}
          <DropdownMenu
            open={open}
            onOpenChange={(next) => {
              if (next) scope.current = trigger.current?.closest<HTMLElement>('[data-message-action-scope]') ?? null;
              setOpen(next);
            }}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <IconButton
                    variant="ghost"
                    size={buttonSize}
                    ref={trigger}
                    data-testid="record-more"
                    type="button"
                    label="Show more"
                    title="Show more"
                    disabled={pending !== null}
                  >
                    <Icon name="more_horiz" size={iconSize} />
                  </IconButton>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent>Show more</TooltipContent>
            </Tooltip>
            <DropdownMenuContent
              align="end"
              collisionPadding={12}
              className="chat-message-actions__menu"
              onClick={(event) => event.stopPropagation()}
              onCloseAutoFocus={(event) => {
                deletion.onMenuClose(event);
                // A source item that opened its own field (the Teams editor) already moved focus there: keep it.
                const active = document.activeElement;
                if (active instanceof HTMLElement && active !== document.body && !active.closest('[role="menu"]')) {
                  if (active !== trigger.current) event.preventDefault();
                  return;
                }
                if (!trigger.current?.isConnected) {
                  event.preventDefault();
                  if (scope.current?.isConnected) scope.current.focus({ preventScroll: true });
                }
              }}
            >
              <DropdownMenuItem onSelect={() => void run('record')}>
                <Icon name="article" size={18} />
                Open record
              </DropdownMenuItem>
              {copyText ? (
                <DropdownMenuItem onSelect={() => void run('copy')}>
                  <Icon name="content_copy" size={18} />
                  Copy message
                </DropdownMenuItem>
              ) : null}
              {sourceMenuItems}
              {canDelete && deletion.item}
            </DropdownMenuContent>
          </DropdownMenu>
          {canDelete && deletion.dialog}
        </div>
      </TooltipProvider>
      {reaction.refusal && (
        <ReactionNoteLine
          className="chat-message-actions__feedback"
          glyph={<ReactionGlyph emoji={reaction.refusal.emoji} />}
          text={REACTION_REASON_TEXT[reaction.refusal.reason]}
          onDismiss={reaction.clearRefusal}
          alert
        />
      )}
      {pending && pending !== 'copy' && (
        <p className={pending === 'unread' ? 'brief-visually-hidden' : 'chat-message-actions__feedback'} role="status">
          {pending === 'unread' ? 'Marking unread…' : 'Opening message…'}
        </p>
      )}
      {notice && (
        <p
          className={notice.action === 'unread' && !failed ? 'brief-visually-hidden' : 'chat-message-actions__feedback'}
          role={failed ? 'alert' : 'status'}
        >
          {notice.text}
          {failed && (
            <InlineAction
              type="button"

              onClick={(event) => {
                event.stopPropagation();
                void run(failed);
              }}
            >
              Retry
            </InlineAction>
          )}
        </p>
      )}
    </>
  );
}
