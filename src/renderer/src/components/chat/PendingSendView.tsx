import type { ReactNode } from 'react';
import { formatRecordDate } from '../../lib/listDate';
import type { ConversationSend } from '../../lib/useConversationSends';
import { Avatar } from '../Avatar';

/**
 * One part of a send from Brief that is not in the imported history yet (messaging-polish D4). It shows in the row
 * layout of a sent message, at its dispatch time, with its delivery state under it. The imported message replaces it.
 */
export function PendingSendView({ send, sendState }: { send: ConversationSend; sendState?: ReactNode }): JSX.Element {
  // Slack shows the time beside the name, as an imported Slack message does.
  const inlineTime = send.source === 'slack';
  const time = (
    <time
      className={inlineTime ? undefined : 'chat-message__time'}
      dateTime={new Date(send.dispatchedAt).toISOString()}
      title={formatRecordDate(send.dispatchedAt, false)}
    >
      {new Date(send.dispatchedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
    </time>
  );
  return (
    <article
      className={`chat-message chat-message--${send.source} chat-message--outgoing chat-message--single chat-message--pending`}
      tabIndex={-1}
      data-chat-send={send.partId}
      aria-label={`Me · ${formatRecordDate(send.dispatchedAt, false)}`}
    >
      <span className="chat-message__avatar" aria-hidden="true">
        <Avatar name="M E" nameKnown uri={null} round />
      </span>
      <div className="chat-message__content">
        <header>
          <strong>
            <span>Me</span>
          </strong>
          {inlineTime && time}
        </header>
        <div className="chat-message__bubble">
          {send.text !== null ? (
            <p className="chat-message__pending-text">{send.text}</p>
          ) : send.filename !== null ? (
            <p className="chat-message__pending-file">{send.filename}</p>
          ) : null}
        </div>
        {!inlineTime && time}
        {sendState}
      </div>
    </article>
  );
}
