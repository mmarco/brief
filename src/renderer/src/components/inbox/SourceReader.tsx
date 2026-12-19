import { createPortal } from 'react-dom';
import { InboxReplyLayout, type OpenInboxThread, type SwitchInboxComposer } from './InboxReplyLayout';
import { Button } from '../ui/button';
import { useEffect, useRef, useState } from 'react';
import type { AskContentTarget } from '../../../../shared/web/askThreadReader';
import type {
  ConversationReaderProps,
  InboxReaderProps,
  ReaderConversation,
  ReaderThread,
} from './conversationReaderPort';
import { inboxGroupOf } from '../../../../shared/web/inboxConversations';
import { InboxChatReader } from './InboxChatReader';
import { TeamsConversationScope } from '../chat/teamsChat';
import { TeamsConversationControls } from '../chat/TeamsConversationControls';
import { useOptionalChatState } from '../../lib/chatState';
import { InboxEmailThreadReader } from './InboxEmailThreadReader';
import { ReaderReplyBox } from './ReaderReplyBox';
import { ReaderReplyContext, useReaderReplyHost } from './readerReplyContext';
import { useInspectedContent } from '../../lib/useInspectedContent';
import { InspectedContentReader } from '../content-detail/InspectedContentReader';
import { AppleCardDetail, GoogleCardDetail } from '../source-cards/ImportedCardDetail';
import { SourceCardReader } from '../source-cards/SourceCardReader';

type ContentProps = {
  target: AskContentTarget;
  inspect: ConversationReaderProps['port']['inspect'];
  onHeading: ConversationReaderProps['onHeading'];
};

/** One source dispatcher beneath the shared reader frame; host adapters authorize selections. */
export function SourceReader(props: ConversationReaderProps | InboxReaderProps | ContentProps): JSX.Element {
  if ('target' in props) {
    const card = props.target.card;
    if (card?.source === 'slack')
      return (
        <SourceCardReader
          source="slack"
          recordId={card.detail.id}
          title={card.detail.displayName}
          accountLabel={props.target.accountLabel}
          contactId={card.contactId}
          importFields={[{ label: 'Slack profile ID', value: card.detail.nativeKey }]}
        >
          <section className="source-card-reader__section">
            <h3>Profile details</h3>
            <dl className="source-card-reader__fields">
              {card.detail.fields.map(({ label, value }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </section>
        </SourceCardReader>
      );
    if (card?.source === 'apple-contacts') return <AppleCardDetail selected={card.detail} contactId={card.contactId} />;
    if (card?.source === 'google-contacts')
      return (
        <GoogleCardDetail selected={card.detail} contactId={card.contactId} accountLabel={props.target.accountLabel} />
      );
    return <CurrentContentReader key={props.target.recordId} {...props} />;
  }
  const selection = 'request' in props ? props.request : props.selection;
  // One opening per selection, as the readers key their windows: the box starts afresh with its conversation.
  return (
    <ConversationSourceReader
      key={JSON.stringify([props.sessionKey, selection.recordId, selection.conversation])}
      {...props}
    />
  );
}

/**
 * The live conversation reader (Inbox and Ask's live reader): the history above, the reply box below
 * (improve-inbox-reply-composers D4). Message actions in the history reach the box through ReaderReplyContext. The
 * box's first edit stops the history's target pin.
 */
function ConversationSourceReader(props: ConversationReaderProps | InboxReaderProps): JSX.Element {
  const conversation = 'request' in props ? props.request.conversation! : props.selection.conversation,
    email = inboxGroupOf(conversation.source) === 'email',
    pinStop = useRef<(() => void) | null>(null),
    host = useReaderReplyHost(),
    [opened, setOpened] = useState<ReaderConversation | null>(null),
    [thread, setThread] = useState<ReaderThread | null>(null),
    revision = useOptionalChatState()?.revision ?? 0;
  const [mailHost] = useState(() => document.createElement('div'));
  const switchComposer = useRef<SwitchInboxComposer | null>(null);
  const openThread = useRef<OpenInboxThread | null>(null);
  const inline = 'request' in props;
  const recordId = inline ? props.request.recordId : props.selection.recordId;
  const box =
    email && thread ? (
      <ReaderReplyBox
        conversation={null}
        source={conversation.source}
        live
        thread={thread}
        handleRef={host.handleRef}
        onFirstEdit={() => pinStop.current?.()}
      />
    ) : null;
  return (
    <InboxReplyLayout.Provider value={inline ? { mailHost, recordId, openThread, switchComposer } : null}>
      <ReaderReplyContext.Provider value={host.reply}>
        {/* A Teams conversation reads its Teams facts (actions, grants, the Teams composer) from one scope around the
         * history and the reply box (unify-teams-shared-surfaces 5.6). Other sources pass through. */}
        <TeamsConversationScope
          conversation={{
            source: conversation.source,
            accountId: conversation.accountId,
            nativeConversationId: conversation.identity.id,
          }}
          revision={revision}
        >
          <div className={'conversation-source-reader' + (inline ? ' conversation-source-reader--inline' : '')}>
            {opened?.conversation.source === 'teams' && (
              <div className="conversation-source-reader__teams" data-testid="inbox-teams-controls">
                <TeamsConversationControls conversation={opened.conversation} />
              </div>
            )}
            {email ? (
              <InboxEmailThreadReader {...props} stopRef={pinStop} onThread={setThread} />
            ) : (
              <InboxChatReader {...props} stopRef={pinStop} onConversation={setOpened} />
            )}
            {email
              ? inline
                ? createPortal(box, mailHost)
                : box
              : opened && (
                  <ReaderReplyBox
                    conversation={opened.conversation}
                    source={conversation.source}
                    live
                    threadParent={opened.threadParent}
                    handleRef={host.handleRef}
                    onFirstEdit={() => pinStop.current?.()}
                  />
                )}
          </div>
        </TeamsConversationScope>
      </ReaderReplyContext.Provider>
    </InboxReplyLayout.Provider>
  );
}

function CurrentContentReader({ target, inspect, onHeading }: ContentProps): JSX.Element {
  const inspection = useInspectedContent(target.recordId, 'content', undefined, inspect);
  useEffect(() => {
    const detail = inspection.detail;
    onHeading?.(
      detail
        ? {
            recordId: detail.id,
            title: detail.title?.trim() || 'Content',
            source: detail.source,
            accountLabel: target.accountLabel,
            timestamp: detail.timestamp,
          }
        : null,
    );
  }, [inspection.detail, target.accountLabel]);
  return (
    <div className="content-inspector">
      {inspection.error ? <Button onClick={() => void inspection.refresh()}>Retry content</Button> : null}
      <InspectedContentReader inspection={inspection} recordId={target.recordId} embedded />
    </div>
  );
}
