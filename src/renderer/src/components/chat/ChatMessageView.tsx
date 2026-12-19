import { RecordImportIssues } from '../content-detail/ImportIssueView';
import { ContactOrigin } from '../NavigationLink';
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext.js';
import { conversationHref, type ChatMessage } from '../../../../shared/web/chat';
import { PartyName, type AttachmentAction } from '../content-detail/DetailParts';
import { unresolvedChatParty, unresolvedQuotedSender } from '../content-detail/unresolvedParty';
import { ContentBody } from '../content/ContentBody';
import { ContentMedia, TimelineMedia } from '../content-detail/ContentMedia';
import { SlackFiles } from '../content-detail/SlackDetail';
import { MessageReactions } from '../content-detail/MessageReactions';
import { WhatsappAttachments } from '../content-detail/WhatsappDetail';
import { omitWhatsappEmptyBody } from '../content-detail/whatsappBody';
import { MessageAttachments } from '../content-detail/MessageDetail';
import { contactName } from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { Avatar } from '../Avatar';
import { formatRecordDate } from '../../lib/listDate';
import { SOURCE_STATUS_LABELS } from '../SourceStatus';
import { ChatMessageActions } from './ChatMessageActions';
import { ChatDiscussionDisclosure } from './ChatDiscussionDisclosure';
import { SlackThreadSummary } from './SlackThreadSummary';
import { AttachmentActionProvider } from '../content-detail/AttachmentActions';
import type { MessageRunPosition } from './messageRuns';
import { AlbumGrid, albumCaption } from './AlbumGrid';
import '../../styles/source-readers.css';
import { useOptionalChatState } from '../../lib/chatState';
import { useTeamsMessageParts } from './TeamsMessageEntry';
import { useMessageReactionsChanged } from '../../lib/useMessageReaction';
import { useSlackFileViews } from '../../lib/useSlackFileViews';
export function ChatMessageView({
  message,
  current = false,
  inThread = false,
  threadField = false,
  displayed = true,
  feed = false,
  inboxContext = false,
  actionLayout = 'overlay',
  discussion,
  renderDiscussion,
  onReadChoice,
  runPosition = 'single',
  dayStart = false,
  onReactionsChanged,
  onOpenRecord,
  onOpenThread,
  threadSummary,
  reactionAvailability,
  timelineBody,
  displaySender,
  deferMedia = false,
  sendState,
  album,
}: {
  onReadChoice?: (id: string) => void | ((saved: boolean) => void);
  message: ChatMessage;
  current?: boolean;
  inThread?: boolean;
  /**
   * The host is a Thread that shows its own reply field (the Inbox Thread, the Slack thread pane). A Slack reply there
   * has no Reply control. An expanded discussion inside a conversation history has no such field and keeps Reply.
   */
  threadField?: boolean;
  displayed?: boolean;
  feed?: boolean;
  inboxContext?: boolean;
  actionLayout?: 'overlay' | 'inbox' | 'contact';
  discussion?: { held: number; reported: number | null; incomplete: boolean } | undefined;
  renderDiscussion?: ((parentId: string) => ReactNode) | undefined;
  runPosition?: MessageRunPosition;
  dayStart?: boolean;
  /** Reads this message again after a change of its reaction requests; Chat's own refresh when absent. */
  onReactionsChanged?: (() => void) | undefined;
  onOpenRecord?: ((recordId: string) => void) | undefined;
  onOpenThread?: ((recordId: string, trigger: HTMLButtonElement) => void) | undefined;
  threadSummary?: { held: number; people: string[]; lastReplyAt: number | null } | undefined;
  reactionAvailability?: 'unchecked' | undefined;
  timelineBody?: ReactNode;
  displaySender?: string | undefined;
  deferMedia?: boolean | undefined;
  /** The delivery state of the user's send that this imported message is (messaging-polish D4), shown under it. */
  sendState?: ReactNode;
  /**
   * The loaded members of the WhatsApp album that this row draws (messaging-polish D3), this message first, and their
   * loaded HD copies by member id. The row shows one sender line, one album grid and the caption once. Each member keeps
   * its own actions on its tile; the row has no actions of its own.
   */
  album?: { members: readonly ChatMessage[]; hdCopies?: ReadonlyMap<string, ChatMessage> | undefined } | undefined;
}): JSX.Element {
  const chatState = useOptionalChatState(),
    refresh = onReactionsChanged ?? chatState?.refresh ?? (() => undefined),
    navigate = useNavigationNavigate('drilldown'),
    [error, setError] = useState(''),
    d = message.detail,
    sender = d?.participants.find((p) => p.role === 'sender'),
    // A message without a detail reads by its source's rule; a deleted message's retained text reads the same way.
    dialect = bodyDialect(message.conversation.source, d?.bodyFormat),
    // A Slack message's saved custom emoji; Chat, the Chat thread pane and the Inbox reader all show it here.
    emoji = d?.source === 'slack' ? d.emoji : undefined;
  // A live Slack or WhatsApp record carries its availability from main; a frozen copy or iMessage has none
  // (add-emoji-reactions-and-picker D6).
  const reactionOf = (detail: ChatMessage['detail']) =>
    reactionAvailability ??
    (detail && detail.source !== 'imessage' && detail.source !== 'teams' ? detail.canReact : undefined);
  const canReact = reactionOf(d);
  // An album row needs 2 or more loaded WhatsApp members; a deleted lead shows as itself.
  const albumRow =
    album && album.members.length > 1 && d?.source === 'whatsapp' && !message.deleted ? album : undefined;
  const captionMember = albumRow ? albumCaption(albumRow.members) : undefined;
  useMessageReactionsChanged(
    message.conversation.source === 'imessage' ? null : message.id,
    onReactionsChanged ?? refresh,
  );
  useSlackFileViews(d?.source === 'slack' ? d.attachments : null, current && displayed);
  const inlineLayout = actionLayout === 'inbox' || actionLayout === 'contact' || (inThread && inboxContext);
  // The Teams action owner's part of the shared toolbar; null for every other source.
  const teams = useTeamsMessageParts(message, inlineLayout);
  const avatarContact =
    sender?.contact ??
    (message.direction === 'incoming' && message.who?.kind === 'person' ? message.who.contact : null);
  const recordedName = sender && 'name' in sender && typeof sender.name === 'string' ? sender.name : null;
  const incomingName = displaySender || recordedName || sender?.address || message.who?.sender || message.who?.name;
  const senderName = message.direction === 'outgoing' ? (displaySender ?? 'Me') : (incomingName ?? 'Unknown sender');
  const avatarName =
    contactName(avatarContact) ||
    recordedName ||
    (message.direction === 'outgoing' ? 'M E' : incomingName && /\s/.test(incomingName) ? incomingName : '');
  const avatarUri =
    avatarContact && message.who?.contact?.id === avatarContact.id ? message.who.contact.avatarUri : null;
  const inlineActions = actionLayout === 'inbox';
  const contactActions = actionLayout === 'contact';
  const compactReply = inThread && inboxContext && message.conversation.source !== 'whatsapp';
  const outgoingBubble =
    message.direction === 'outgoing' &&
    (message.conversation.source === 'imessage' || message.conversation.source === 'whatsapp');
  const actionsAfterBody = compactReply || (inlineActions && !outgoingBubble);
  // A floating Inbox toolbar rises half its height above the row (float-inbox-message-toolbar). Near or above the top
  // of the history that half would be cut, so the row keeps the toolbar inside, at the row's visible top. Measured when
  // the pointer or focus arrives and again on each scroll while it stays; reset when both leave.
  const [actionsTop, setActionsTop] = useState<number | null>(null);
  const engaged = useRef<{ row: HTMLElement; scroller: HTMLElement; measure: () => void } | null>(null);
  const release = useCallback(() => {
    engaged.current?.scroller.removeEventListener('scroll', engaged.current.measure);
    engaged.current = null;
  }, []);
  useEffect(() => release, [release]);
  const engageActions = (event: { currentTarget: HTMLElement }): void => {
    if (!inlineActions || compactReply || engaged.current) return;
    const row = event.currentTarget;
    let scroller = row.closest<HTMLElement>('[data-virtuoso-scroller]') ?? row.parentElement;
    while (
      scroller &&
      !scroller.matches('[data-virtuoso-scroller]') &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement;
    if (!scroller) return;
    const view = scroller;
    const measure = (): void => {
      const height =
        row.querySelector<HTMLElement>('.chat-message__content > .chat-message-actions')?.offsetHeight ?? 0;
      const bounds = row.getBoundingClientRect(),
        gap = bounds.top - view.getBoundingClientRect().top;
      setActionsTop(gap >= height / 2 ? null : Math.max(0, Math.min(-gap, bounds.height - height)));
    };
    engaged.current = { row, scroller: view, measure };
    view.addEventListener('scroll', measure, { passive: true });
    measure();
  };
  const leaveActions = (event: { currentTarget: HTMLElement; relatedTarget: EventTarget | null }): void => {
    const row = event.currentTarget;
    if (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)) return;
    // The pointer can leave while focus stays, and focus can leave while the pointer stays.
    if (row.matches(':hover') || row.contains(document.activeElement)) return;
    release();
    // An open menu keeps its toolbar where it is until the next visit.
    if (!row.querySelector('[data-menu-open]')) setActionsTop(null);
  };
  const continuation = !compactReply && (runPosition === 'middle' || runPosition === 'last');
  const inlineTime = compactReply || message.conversation.source === 'slack';
  const editedAt = d && 'editedAt' in d ? d.editedAt : null;
  const bodyFirst =
    contactActions &&
    (outgoingBubble || (continuation && !(inlineTime && editedAt !== null) && !(d?.source === 'slack' && d.system)));
  const action = useCallback(
    (id: string, action: AttachmentAction): void => {
      void (action === 'save-copy' ? brief().saveSourceFileCopy(id) : brief().attachmentAction(id, action))
        .then(refresh)
        .catch(() => setError('File action failed. Retry or review this source in Settings.'));
    },
    [refresh],
  );
  const quote = async (): Promise<void> => {
    if (!message.parentId) return;
    try {
      const id = await brief().chatNativeRecord(message.conversation, message.parentId);
      if (id) navigate(conversationHref(message.conversation, id));
      else setError('The quoted message is outside the imported history.');
    } catch {
      setError('The quoted message is unavailable.');
    }
  };
  /** One album member's own actions, on its tile and in the album viewer. */
  const memberActions = (member: ChatMessage): ReactNode => (
    <ChatMessageActions
      timestamp={member.timestamp}
      localDelete={{}}
      recordId={member.id}
      expected={member.conversation}
      unavailable={member.deleted}
      onReadChoice={onReadChoice}
      density="compact"
      canReact={reactionOf(member.detail)}
      onOpenRecord={onOpenRecord}
      copyText={member.deleted || member.abbreviated ? null : member.bodyMd}
    />
  );
  const actions = albumRow ? null : (
    <ChatMessageActions
      timestamp={message.timestamp}
      localDelete={{}}
      recordId={message.id}
      expected={message.conversation}
      unavailable={message.deleted}
      onReadChoice={onReadChoice}
      density={contactActions ? 'mini' : inlineActions || compactReply ? 'compact' : 'default'}
      canReact={canReact}
      onOpenRecord={onOpenRecord}
      // A Slack reply in its Thread: the Thread field is the reply target (refine-dock-citations-and-inbox-controls D5).
      // Slack gives a thread's original message its own id as parent, so a reply is a message whose parent is another.
      threadReply={
        threadField &&
        message.conversation.source === 'slack' &&
        message.parentId !== null &&
        message.parentId !== message.nativeId
      }
      // The text Brief holds, as it is. A deleted message offers none, and neither does a long message whose body
      // this read cut short: a partial copy would pass as the whole text (its full record has Copy message).
      copyText={message.deleted || message.abbreviated ? null : message.bodyMd}
      sourceReact={teams?.react}
      sourceMenuItems={teams?.menuItems}
    />
  );
  return (
    <AttachmentActionProvider key={message.id}>
      {dayStart && (
        <div className="reader-chat-day">
          <time dateTime={new Date(message.timestamp).toISOString()}>
            {new Date(message.timestamp).toLocaleDateString(undefined, {
              weekday: inboxContext && message.conversation.source === 'imessage' ? 'short' : 'long',
              month: 'short',
              day: 'numeric',
            })}
          </time>
        </div>
      )}
      <ContactOrigin.Provider value={d ?? message.conversation}>
        <article
          className={`chat-message chat-action-message chat-message--${message.conversation.source} chat-message--${message.direction} chat-message--${compactReply ? 'single' : runPosition}${current ? ' chat-message--current' : ''}${message.unread ? ' chat-message--unread' : ''}${compactReply ? ' chat-message--compact-reply' : inlineActions ? ' chat-message--inline-actions' : contactActions ? ' chat-message--contact-actions' : ''}${actionsTop !== null ? ' chat-message--actions-inside' : ''}`}
          style={
            actionsTop !== null ? ({ '--chat-message-actions-top': `${actionsTop}px` } as CSSProperties) : undefined
          }
          onMouseEnter={engageActions}
          onFocus={engageActions}
          onMouseLeave={leaveActions}
          onBlur={leaveActions}
          tabIndex={-1}
          data-chat-record={message.id}
          aria-label={`${senderName} · ${formatRecordDate(message.timestamp, false)}`}
        >
          <span
            className={continuation ? 'chat-message__avatar-continuation' : 'chat-message__avatar'}
            aria-hidden="true"
          >
            <Avatar name={avatarName} nameKnown={!!avatarName} uri={avatarUri} round={!compactReply} />
          </span>
          <div className="chat-message__content" data-contact-body-first={bodyFirst || undefined}>
            {!compactReply && actionLayout === 'overlay' && actions}
            <header className={bodyFirst ? 'brief-visually-hidden' : undefined}>
              <strong className={continuation ? 'brief-visually-hidden' : undefined}>
                {message.direction === 'outgoing' ? (
                  <span title={d?.participants.find((p) => p.self)?.address}>{senderName}</span>
                ) : (
                  <PartyName
                    text={senderName}
                    contact={
                      sender?.contact ??
                      (message.who?.kind === 'group' ? message.who.senderContact : message.who?.contact)
                    }
                    shared={
                      sender?.shared ?? (message.who?.kind === 'group' ? message.who.senderShared : message.who?.shared)
                    }
                    unresolved={d ? unresolvedChatParty(d, sender) : undefined}
                  />
                )}
              </strong>
              {inlineTime && (
                <time
                  className={continuation ? 'brief-visually-hidden' : undefined}
                  dateTime={new Date(message.timestamp).toISOString()}
                  title={formatRecordDate(message.timestamp, false)}
                >
                  {new Date(message.timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
                </time>
              )}
              {inlineTime && editedAt !== null && <span title={formatRecordDate(editedAt, false)}>Edited</span>}
              {d?.source === 'imessage' && d.chat?.service && (
                <span className="brief-visually-hidden">{d.chat.service}</span>
              )}
              {d?.source === 'slack' && d.system && <span>Slack notice</span>}
            </header>
            {!compactReply &&
              d &&
              d.source !== 'slack' &&
              (editedAt !== null || (d.source === 'whatsapp' && d.forwarded)) && (
                <div className="chat-message__flags">
                  {editedAt !== null && <span title={formatRecordDate(editedAt, false)}>Edited</span>}
                  {d.source === 'whatsapp' && d.forwarded && <span>Forwarded</span>}
                </div>
              )}
            {!compactReply && (contactActions || (inlineActions && outgoingBubble)) && actions}
            <div className="chat-message__bubble">
              {message.deleted ? (
                <>
                  <p className="chat-message__deleted">
                    {SOURCE_STATUS_LABELS['deleted-at-source']}
                    {d?.source === 'whatsapp' && d.deleted ? ` · ${formatRecordDate(d.deleted.at, false)}` : ''}.{' '}
                    {message.bodyMd !== null
                      ? 'Below is what Brief imported before the deletion.'
                      : 'Brief had not kept its text or files when it was deleted.'}
                  </p>
                  {/* What Brief retained (text only here; its files open from the record in Content). */}
                  {message.bodyMd !== null ? (
                    <ContentBody bodyMd={message.bodyMd} status="ok" dialect={dialect} emoji={emoji} />
                  ) : null}
                </>
              ) : (
                <>
                  {d?.source === 'whatsapp' && d.quoted && (
                    <blockquote className="chat-message__quote">
                      <p>
                        <span className="chat-message__quote-prefix">Replying to </span>
                        {d.quoted.sender ? (
                          <PartyName
                            text={d.quoted.sender}
                            contact={d.quoted.senderContact}
                            unresolved={unresolvedQuotedSender(d)}
                          />
                        ) : (
                          'a message'
                        )}
                      </p>
                      <button className="linklike" onClick={() => void quote()}>
                        {d.quoted.preview ?? 'Quoted message not held in Brief'}
                      </button>
                    </blockquote>
                  )}
                  {albumRow ? (
                    <AlbumGrid
                      members={albumRow.members}
                      hdCopies={albumRow.hdCopies}
                      caption={
                        captionMember ? (
                          <ContentBody
                            bodyMd={captionMember.bodyMd}
                            status="ok"
                            dialect={bodyDialect('whatsapp', captionMember.detail?.bodyFormat)}
                          />
                        ) : null
                      }
                      renderActions={memberActions}
                      reactable={(member) => reactionOf(member.detail) !== undefined}
                      onReactionsChanged={onReactionsChanged ?? refresh}
                      onAttachment={action}
                    />
                  ) : timelineBody === undefined &&
                    !(
                      d?.source === 'whatsapp' && omitWhatsappEmptyBody(message.bodyMd, d.bodyStatus, d.attachments)
                    ) ? (
                    <ContentBody
                      bodyMd={message.bodyMd}
                      status={d?.bodyStatus ?? 'ok'}
                      dialect={dialect}
                      emoji={emoji}
                    />
                  ) : (
                    timelineBody
                  )}
                  {!albumRow && timelineBody === undefined && message.abbreviated && (
                    <p className="chat-message__abbreviated">
                      Long message abbreviated.{' '}
                      <Link to={`/content/${encodeURIComponent(message.id)}`}>Open full record</Link>
                    </p>
                  )}
                  {!albumRow &&
                    d &&
                    d.source !== 'teams' &&
                    d.attachments.length > 0 &&
                    displayed &&
                    (!deferMedia && !inThread && !feed && (!inboxContext || current) ? (
                      <ContentMedia
                        onAttachment={action}
                        compact
                        whatsapp={d.source === 'whatsapp'}
                        recordId={message.id}
                        accountId={message.conversation.accountId}
                        fileState={JSON.stringify(d.attachments)}
                      />
                    ) : (
                      <TimelineMedia
                        onAttachment={action}
                        key={message.id}
                        whatsapp={d.source === 'whatsapp'}
                        files={d.attachments}
                        recordId={message.id}
                        accountId={message.conversation.accountId}
                        fileState={JSON.stringify(d.attachments)}
                      />
                    ))}
                  {albumRow
                    ? albumRow.members.map((member) =>
                        member.detail ? (
                          <RecordImportIssues key={`import:${member.id}`} detail={member.detail} />
                        ) : null,
                      )
                    : d && <RecordImportIssues key={`import:${message.id}`} detail={d} />}
                  {d && !albumRow ? <MessageReactions detail={d} reactable={canReact !== undefined} /> : null}
                  {albumRow || (!displayed && !inboxContext) ? null : d?.source === 'slack' ? (
                    <SlackFiles
                      attachments={d.attachments}
                      enabled={d.enabled}
                      onAttachment={action}
                      onOpenExternal={(uri) => void brief().openExternal(uri)}
                    />
                  ) : d?.source === 'whatsapp' ? (
                    <WhatsappAttachments
                      attachments={d.attachments}
                      enabled={d.enabled && d.deleted === null}
                      onAttachment={action}
                    />
                  ) : d?.source === 'imessage' ? (
                    <MessageAttachments attachments={d.attachments} enabled={d.enabled} onAttachment={action} />
                  ) : (
                    teams?.files
                  )}
                </>
              )}
            </div>
            {actionsAfterBody && actions}
            {teams?.overlay}
            {!inlineTime && (runPosition === 'single' || runPosition === 'last') && (
              <time
                className="chat-message__time"
                dateTime={new Date(message.timestamp).toISOString()}
                title={formatRecordDate(message.timestamp, false)}
              >
                {new Date(message.timestamp).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
              </time>
            )}
            {sendState}
            {!inThread &&
              !inboxContext &&
              !feed &&
              (onOpenThread && message.conversation.source === 'slack' && threadSummary?.held ? (
                <SlackThreadSummary
                  summary={threadSummary}
                  count={threadSummary.held}
                  onOpen={(trigger) => onOpenThread(message.id, trigger)}
                />
              ) : (
                <ChatDiscussionDisclosure
                  message={message}
                  discussion={discussion}
                  renderDiscussion={renderDiscussion}
                />
              ))}
            {error && <p role="alert">{error}</p>}
          </div>
        </article>
      </ContactOrigin.Provider>
    </AttachmentActionProvider>
  );
}
