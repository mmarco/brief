import { rendererRevealLabel } from '../../lib/platform';
/**
 * A WhatsApp detail (add-whatsapp-source): the chat, who sent it and who it
 * went to (the user shown as Me, each party with the name WhatsApp shows the
 * user beside the number or handle), the quoted message, reactions and media
 * downloads. A deleted message (D89) shows who deleted it and when; one
 * deleted at source after Brief kept versions also shows the text, caption,
 * reactions and attachment facts Brief imported before (retain-deleted-source-records),
 * and one deleted earlier has none of them.
 *
 * On-demand media and expired media transfer only after a user action.
 */
import { ContentMedia } from './ContentMedia';
import { omitWhatsappEmptyBody } from './whatsappBody';
import { ReaderAttachmentRow } from './ReaderAttachmentRow';
import { attachmentFilenameAction, useAttachmentActions } from './AttachmentActions';
import {
  contactName,
  type WhatsappAttachmentItem,
  type WhatsappDetail,
  type WhatsappDetailParty,
} from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { DetailHeader, ImportDetails, PartyName, type OnAttachment, type PartyRow } from './DetailParts';
import { ReceiverParties } from './ReceiverParties';
import { unresolvedChatParty, unresolvedQuotedSender } from './unresolvedParty';
import { MessageReactions } from './MessageReactions';
import { useMessageReactionsChanged } from '../../lib/useMessageReaction';
import { formatRecordDate } from '../../lib/listDate.js';

const party = (detail: WhatsappDetail, p: WhatsappDetailParty): PartyRow => [
  p.role === 'sender' ? 'From' : 'To',
  p.self
    ? { text: 'Me', hint: p.address || null }
    : {
        text: p.name ? `${p.name} · ${p.address}` : p.address,
        contact: p.contact,
        shared: p.shared,
        unresolved: unresolvedChatParty(detail, p),
      },
];

const UNAVAILABLE: Record<string, string> = {
  'whatsapp-media-over-limit': 'Larger than WhatsApp allows Brief to download (100 MiB).',
  'whatsapp-media-expired':
    'WhatsApp no longer serves this file. Choose Recover media to ask your linked phone for a copy.',
  'whatsapp-media-not-on-phone': 'Your phone no longer has this file.',
  'whatsapp-media-not-downloadable': 'WhatsApp gave no download for this file.',
};
const FAILED: Record<string, string> = {
  'whatsapp-phone-no-response': 'Your phone did not answer. Check that it is online, then retry.',
  'whatsapp-store-locked': 'Brief was busy syncing WhatsApp. This file downloads with the next check.',
  'whatsapp-unreachable': 'WhatsApp could not be reached. This file downloads with the next check.',
};
/** The user can download these files or ask the linked phone to recover expired media. */
const fetchable = (a: WhatsappAttachmentItem): boolean =>
  a.state === 'on-demand' || (a.state === 'unavailable' && a.error === 'whatsapp-media-expired');
/** No Retry: nothing can download it. */
const final = (a: WhatsappAttachmentItem): boolean =>
  a.error === 'whatsapp-media-over-limit' || a.error === 'whatsapp-media-not-on-phone';
const MEDIA: Record<string, string> = {
  image: 'Photo',
  video: 'Video',
  gif: 'GIF',
  audio: 'Voice or audio',
  document: 'Document',
  sticker: 'Sticker',
};

export function WhatsappAttachments({
  attachments,
  enabled,
  onAttachment,
}: {
  attachments: WhatsappAttachmentItem[];
  enabled: boolean;
  onAttachment: OnAttachment;
}): JSX.Element | null {
  const attachmentOwner = useAttachmentActions();
  if (!attachments.length) return null;
  return (
    <section>
      <h2>Media</h2>
      <ul className="content-inspector__attachments" data-testid="whatsapp-media">
        {attachments.map((a) => (
          <ReaderAttachmentRow
            key={a.id}
            attachmentId={a.id}
            filename={a.filename || MEDIA[a.mediaType] || a.mediaType}
            size={a.size}
            mimeType={a.mimeType || a.mediaType}
            bytes={a.bytes}
            state={a.state}
            filenameAction={attachmentFilenameAction(
              attachmentOwner,
              a.id,
              a.filename,
              a.mimeType || a.mediaType,
              a.state,
              a.state === 'downloaded',
              () => onAttachment(a.id, 'reveal'),
            )}
            feedback={
              <>
                {a.state === 'on-demand' ? (
                  <p>{enabled ? 'Download this media when you need it.' : 'Reconnect to download this media.'}</p>
                ) : null}
                {a.state === 'unavailable' ? (
                  <p>{(a.error && UNAVAILABLE[a.error]) ?? 'Not available from WhatsApp.'}</p>
                ) : a.error ? (
                  <p>{FAILED[a.error] ?? a.error}</p>
                ) : null}
              </>
            }
            actions={[
              ...(a.state === 'downloaded'
                ? [
                    { key: 'reveal', label: rendererRevealLabel(), onClick: () => onAttachment(a.id, 'reveal') },
                    { key: 'save-copy', label: 'Save a copy', onClick: () => onAttachment(a.id, 'save-copy') },
                  ]
                : []),
              ...(fetchable(a)
                ? [
                    {
                      key: 'download',
                      label: a.state === 'on-demand' ? 'Download' : 'Recover media',
                      disabled: !enabled,
                      onClick: () => onAttachment(a.id, 'fetch'),
                    },
                  ]
                : []),
              ...(['failed', 'missing', 'cancelled', 'unavailable'].includes(a.state) && !final(a) && !fetchable(a)
                ? [
                    {
                      key: 'retry',
                      label: enabled ? 'Retry download' : 'Reconnect to retry',
                      disabled: !enabled,
                      onClick: () => onAttachment(a.id, 'retry'),
                    },
                  ]
                : []),
              ...(a.state === 'pending' || a.state === 'downloading'
                ? [{ key: 'cancel', label: 'Cancel download', onClick: () => onAttachment(a.id, 'cancel') }]
                : []),
            ]}
            progress={a.state === 'downloading' ? 'Downloading…' : undefined}
          />
        ))}
      </ul>
    </section>
  );
}

export const whatsappTransfersInFlight = (attachments: WhatsappAttachmentItem[]): boolean =>
  attachments.some((a) => a.state === 'pending' || a.state === 'downloading');

export function WhatsappDetailView({
  detail,
  onAttachment,
  onReactionsChanged,
}: {
  detail: WhatsappDetail;
  onAttachment: OnAttachment;
  /** Reads the record again after main announces a change of its reaction requests. */
  onReactionsChanged?: (() => void) | undefined;
}): JSX.Element {
  // A live record carries its availability from main; a frozen copy has none and gets no reaction control.
  const reactable = detail.canReact !== undefined;
  useMessageReactionsChanged(reactable ? detail.id : null, () => onReactionsChanged?.());
  // A message deleted at source after Brief kept versions shows what Brief imported (retain-deleted-source-records);
  // one deleted earlier has nothing left to show.
  const retained = !detail.deleted || detail.bodyMd !== null;
  const kind = detail.chat.kind === 'group' ? 'Group chat' : 'Direct chat';
  // A direct chat is its other person's Contact; the name WhatsApp shows stays a hover hint.
  const chatName = detail.chat.name || 'Unnamed chat';
  const facts = [
    detail.direction === 'outgoing' ? 'Sent' : 'Received',
    detail.forwarded ? 'Forwarded' : null,
    detail.editedAt !== null ? `Edited ${formatRecordDate(detail.editedAt, false)}` : null,
  ];
  return (
    <article className={`source-reader source-reader--chat source-reader--${detail.direction}`}>
      <DetailHeader
        source="whatsapp"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={facts}
        title={contactName(detail.chat.contact) || detail.chat.name || detail.title || '(No chat name)'}
        timestamp={detail.timestamp}
      />
      <ReceiverParties rows={detail.participants.map((p) => party(detail, p))} />
      <p className="content-inspector__chat" data-testid="whatsapp-chat">
        <PartyName text={chatName} contact={detail.chat.contact} /> · {kind}
      </p>
      {detail.deleted ? (
        <p className="content-inspector__deleted" role="note" data-testid="whatsapp-deleted">
          This message was deleted{' '}
          {detail.deleted.reason === 'sender-deleted'
            ? detail.direction === 'outgoing'
              ? 'by you for everyone'
              : 'by the sender for everyone'
            : detail.deleted.reason === 'deleted-for-me'
              ? 'by you, for you'
              : ''}{' '}
          on {formatRecordDate(detail.deleted.at, false)}.{' '}
          {retained
            ? 'Below is what Brief imported before the deletion.'
            : 'Brief kept who and when; it had not kept the text or files of messages deleted before this version.'}
        </p>
      ) : null}
      {retained ? (
        <>
          {detail.quoted ? (
            <blockquote className="content-inspector__quote" data-testid="whatsapp-quote">
              <p className="muted">
                Replying to{' '}
                {detail.quoted.sender ? (
                  <PartyName
                    text={detail.quoted.sender}
                    contact={detail.quoted.senderContact}
                    unresolved={unresolvedQuotedSender(detail)}
                  />
                ) : (
                  'a message'
                )}
              </p>
              <p>{detail.quoted.preview ?? 'The quoted message is not in Brief.'}</p>
            </blockquote>
          ) : null}
          {!omitWhatsappEmptyBody(detail.bodyMd, detail.bodyStatus, detail.attachments) && (
            <ContentBody
              bodyMd={detail.bodyMd}
              status={detail.bodyStatus}
              dialect={bodyDialect(detail.source, detail.bodyFormat)}
            />
          )}
          <ContentMedia
            whatsapp
            recordId={detail.id}
            accountId={detail.accountId}
            fileState={JSON.stringify(detail.attachments)}
          />
          {detail.reactions.length || (reactable && detail.reactionRequests?.length) ? (
            <section>
              <h2>Reactions</h2>
              <MessageReactions detail={detail} inContent testId="whatsapp-reactions" reactable={reactable} />
            </section>
          ) : null}
          <WhatsappAttachments
            attachments={detail.attachments}
            enabled={detail.enabled && detail.deleted === null}
            onAttachment={onAttachment}
          />
        </>
      ) : null}
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
