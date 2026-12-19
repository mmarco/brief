/**
 * A cited Teams message in the Ask thread pane (unify-teams-shared-surfaces D5): its held window, drawn with the shared
 * ChatMessageView, and a link that opens the conversation or the thread in Chat. The citation ID stays the one Ask
 * handed out; main resolves it to the conversation of the shared reads. Ask offers the shared message actions only: no
 * Teams action owner is in reach here, so nothing here can edit, delete, react or star in Teams.
 */
import { useEffect, useRef } from 'react';
import { conversationHref } from '../../../../shared/web/chat';
import type { TeamsCitationTarget } from '../../../../shared/web/askThreadReader';
import { DrilldownLink } from '../NavigationLink';
import { ChatMessageView } from '../chat/ChatMessageView';
import { ChatSourceLogo } from '../chat/ChatSourceLogo';
import { messageRunPosition } from '../chat/messageRuns';

export function TeamsCitedThread({ target: t }: { target: TeamsCitationTarget }): JSX.Element {
  const href = conversationHref(t.conversationRef, t.recordId, t.parent ?? undefined);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'center' });
  }, [t.recordId]);
  return (
    <section className="chat-history teams-citation" aria-label="Teams conversation">
      <header className="chat-page-header chat-conversation-header">
        <div className="chat-conversation-header__identity">
          <h1>{t.parent ? 'Thread' : t.name}</h1>
          <p className="chat-conversation-header__source">
            <ChatSourceLogo source="teams" size={16} />
            {t.parent ? t.name + ' · ' : ''}Microsoft Teams
          </p>
        </div>
        <DrilldownLink to={href}>Open discussion</DrilldownLink>
      </header>
      {t.history.map((message, index) => (
        <div
          key={message.id}
          ref={message.id === t.recordId ? ref : null}
          aria-current={message.id === t.recordId || undefined}
        >
          <ChatMessageView
            message={message}
            current={message.id === t.recordId}
            inThread={!!t.parent}
            runPosition={messageRunPosition(t.history, index, t.recordId)}
          />
          {message.id === t.recordId && <small>Cited message</small>}
        </div>
      ))}
    </section>
  );
}
