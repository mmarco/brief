import { rendererRevealLabel } from '../../lib/platform';
/**
 * An iMessage detail: the chat it belongs to, who sent it and who it went to
 * (the user shown as Me), reactions, and copies of attachments that are on
 * this Mac. There is no subject, no labels and no deep link.
 */
import { ContentMedia } from './ContentMedia';
import { ReaderAttachmentRow } from './ReaderAttachmentRow';
import { attachmentFilenameAction, useAttachmentActions } from './AttachmentActions';
import {
  contactName,
  type ImessageDetail,
  type MessageAttachment,
  type MessageParty,
} from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { failureWhat } from '../../../../shared/web/sourceFailureCopy.js';

const capitalFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
import { DetailHeader, ImportDetails, PartyName, type OnAttachment, type PartyRow } from './DetailParts';
import { ReceiverParties } from './ReceiverParties';
import { unresolvedChatParty } from './unresolvedParty';
import { MessageReactions } from './MessageReactions';

const party = (detail: ImessageDetail, p: MessageParty): PartyRow => [
  p.role === 'sender' ? 'From' : 'To',
  p.self
    ? { text: 'Me', hint: p.address || null }
    : { text: p.address, contact: p.contact, shared: p.shared, unresolved: unresolvedChatParty(detail, p) },
];

/** Copies of Messages originals; `unavailable` means Messages no longer keeps the original on this Mac. */
export function MessageAttachments({
  attachments,
  enabled,
  onAttachment,
}: {
  attachments: MessageAttachment[];
  enabled: boolean;
  onAttachment: OnAttachment;
}): JSX.Element | null {
  const attachmentOwner = useAttachmentActions();
  if (!attachments.length) return null;
  return (
    <section>
      <h2>Attachments</h2>
      <ul className="content-inspector__attachments">
        {attachments.map((a) => (
          <ReaderAttachmentRow
            key={a.id}
            attachmentId={a.id}
            filename={a.filename || 'Unnamed attachment'}
            size={a.size}
            mimeType={a.mimeType}
            bytes={a.bytes}
            state={a.state}
            filenameAction={attachmentFilenameAction(
              attachmentOwner,
              a.id,
              a.filename,
              a.mimeType,
              a.state,
              a.state === 'copied',
              () => onAttachment(a.id, 'reveal'),
            )}
            feedback={
              a.state === 'unavailable' ? (
                <p>Not on this Mac: Messages deleted this attachment or keeps it only in iCloud.</p>
              ) : a.error ? (
                // The copy's failure in the catalog's words, never its code (review S12).
                <p>{capitalFirst(failureWhat(a.error))}.</p>
              ) : null
            }
            actions={[
              ...(a.state === 'copied'
                ? [
                    { key: 'reveal', label: rendererRevealLabel(), onClick: () => onAttachment(a.id, 'reveal') },
                    { key: 'save-copy', label: 'Save a copy', onClick: () => onAttachment(a.id, 'save-copy') },
                  ]
                : []),
              ...(['failed', 'missing', 'cancelled', 'unavailable'].includes(a.state)
                ? [
                    {
                      key: 'retry',
                      label: enabled ? 'Retry copy' : 'Reconnect to retry',
                      disabled: !enabled,
                      onClick: () => onAttachment(a.id, 'retry'),
                    },
                  ]
                : []),
              ...(a.state === 'on-demand'
                ? [
                    {
                      key: 'fetch',
                      label: enabled ? 'Download' : 'Reconnect to download',
                      disabled: !enabled,
                      onClick: () => onAttachment(a.id, 'fetch'),
                    },
                  ]
                : []),
              ...(a.state === 'pending' || a.state === 'copying'
                ? [{ key: 'cancel', label: 'Cancel copy', onClick: () => onAttachment(a.id, 'cancel') }]
                : []),
            ]}
            progress={a.state === 'copying' ? 'Copying…' : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

export const messageTransfersInFlight = (attachments: MessageAttachment[]): boolean =>
  attachments.some((a) => a.state === 'pending' || a.state === 'copying');

export function ImessageDetailView({
  detail,
  onAttachment,
}: {
  detail: ImessageDetail;
  onAttachment: OnAttachment;
}): JSX.Element {
  const chat = detail.chat;
  // A one-to-one chat is its other person's Contact; the handle stays a hover hint.
  const chatName = chat ? chat.name || chat.identifier : null;
  const chatTitle = contactName(chat?.contact) ?? chatName;
  return (
    <article className={`source-reader source-reader--chat source-reader--${detail.direction}`}>
      <DetailHeader
        source="imessage"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={[detail.direction === 'outgoing' ? 'Sent' : 'Received']}
        title={chatTitle || detail.title || '(No title)'}
        timestamp={detail.timestamp}
      />
      <ReceiverParties rows={detail.participants.map((p) => party(detail, p))} />
      {chat ? (
        <p className="content-inspector__chat" data-testid="message-chat">
          <PartyName text={chatName ?? ''} contact={chat.contact} /> · {chat.isGroup ? 'Group' : 'One-to-one'} ·{' '}
          {/* The user's own handle is a hover hint, as on Me. */}
          {chat.receivingHandle ? (
            <span title={`Your handle ${chat.receivingHandle}`}>{chat.service}</span>
          ) : (
            chat.service
          )}
        </p>
      ) : null}
      <ContentBody
        bodyMd={detail.bodyMd}
        status={detail.bodyStatus}
        dialect={bodyDialect(detail.source, detail.bodyFormat)}
      />
      <ContentMedia recordId={detail.id} accountId={detail.accountId} fileState={JSON.stringify(detail.attachments)} />
      {detail.reactions.length ? (
        <section>
          <h2>Reactions</h2>
          <MessageReactions detail={detail} inContent testId="message-reactions" />
        </section>
      ) : null}
      <MessageAttachments attachments={detail.attachments} enabled={detail.enabled} onAttachment={onAttachment} />
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
