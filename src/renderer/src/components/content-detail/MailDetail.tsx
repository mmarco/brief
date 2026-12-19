import { Button } from '../ui/button';
import { rendererRevealLabel } from '../../lib/platform';
/**
 * Mail details. Gmail, Apple Mail and Outlook Mail share mail's parts (From/To/Cc/Bcc and
 * downloaded attachments) but each view shows its own source facts: Gmail's
 * labels, Apple Mail's mailbox and flags, Outlook's folder, flag, categories and cloud links.
 */
import { createContext, useContext, useId, useState } from 'react';
import { ContentMedia } from './ContentMedia';
import { MailAttachmentChips, type MailChip } from './MailAttachmentChips';
import { attachmentFilenameAction, useAttachmentActions } from './AttachmentActions';
import type {
  AppleMailDetail,
  GmailDetail,
  MailAttachment,
  MailParticipant,
  OutlookMailDetail,
} from '../../../../shared/web/sourceInspection';
import { bodyDialect, type BodyDialect } from '../../../../shared/web/sourceBody/index.js';
import { ContentBody } from '../content/ContentBody.js';
import { InboxReplyLayout } from '../inbox/InboxReplyLayout';
import { DetailHeader, ImportDetails, OpenInSource, type OnAttachment, type PartyRow } from './DetailParts';
import { EmailOriginalView } from '../content/EmailOriginalView.js';
import type { ContentBodyStatus } from '../../../../shared/web/types.js';
import { ReceiverParties } from './ReceiverParties';
import { unresolvedIdentity } from './unresolvedParty';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';

const ROLE: Record<MailParticipant['role'], string> = { sender: 'From', to: 'To', cc: 'Cc', bcc: 'Bcc' };
/** Only the selected message in a live thread delegates its envelope to the shared frame. */
export const MailEnvelopeInHeaderContext = createContext<boolean | null>(null);
const mailParties = (participants: MailParticipant[], source: SourceKind | undefined): PartyRow[] =>
  participants.map((p) => [
    ROLE[p.role],
    {
      text: [p.name, p.address].filter(Boolean).join(' · '),
      contact: p.contact,
      shared: p.shared,
      unresolved: source ? unresolvedIdentity(source, p.address, p.name) : undefined,
    },
  ]);

/** What a file's state reads as on its chip, before the source's own explanation. */
const CHIP_STATE: Partial<Record<MailAttachment['state'], string>> = {
  'not-downloaded': 'Not downloaded.',
  failed: 'Download failed.',
  missing: 'File missing.',
  cancelled: 'Download cancelled.',
  pending: 'Waiting to download.',
  'on-demand': 'Available to download.',
  downloading: 'Downloading.',
};

/**
 * Local copies of mail parts: each is downloaded, and Apple Mail may need Mail to fetch a part first. One row of chips
 * (unify-inbox-reader-headers D4); this owner keeps which actions and which explanation each state has.
 */
export function MailAttachments({
  attachments,
  enabled,
  onAttachment,
}: {
  attachments: MailAttachment[];
  enabled: boolean;
  onAttachment: OnAttachment;
}): JSX.Element | null {
  const attachmentOwner = useAttachmentActions();
  if (!attachments.length) return null;
  const chips = attachments.map((a): MailChip => {
    const ready = a.state === 'downloaded';
    const filename = a.filename || 'Unnamed attachment';
    const recoverable = ['failed', 'missing', 'cancelled', 'not-downloaded'].includes(a.state);
    const transferring = a.state === 'pending' || a.state === 'downloading';
    const notice = a.error
      ? a.state === 'not-downloaded'
        ? 'Download this attachment in Mail, then Retry.'
        : a.error === 'mail-body-envelope-limit'
          ? `Too large to show in Brief; ${rendererRevealLabel()} to open it.`
          : a.error
      : null;
    const state = ready ? null : (CHIP_STATE[a.state] ?? `File is ${a.state}.`);
    const filenameAction = attachmentFilenameAction(attachmentOwner, a.id, a.filename, a.mimeType, a.state, ready, () =>
      onAttachment(a.id, 'reveal'),
    );
    return {
      id: a.id,
      filename,
      mimeType: a.mimeType,
      size: a.size ?? a.bytes,
      ready,
      open: {
        ...filenameAction,
        // The shared text points "below"; on a chip, Reveal is in the menu beside the name.
        unavailableReason: ready
          ? "PDF preview is preparing or unavailable here. Reveal is in this file's menu."
          : filenameAction.unavailableReason,
      },
      menu: ready
        ? [
            { key: 'reveal', label: rendererRevealLabel(), onClick: () => onAttachment(a.id, 'reveal') },
            { key: 'save-copy', label: 'Save a copy', onClick: () => onAttachment(a.id, 'save-copy') },
          ]
        : [],
      recovery:
        a.state === 'on-demand'
          ? {
              key: 'fetch',
              icon: 'download',
              label: enabled ? 'Download' : 'Reconnect to download',
              disabled: !enabled,
              onClick: () => onAttachment(a.id, 'fetch'),
            }
          : recoverable
            ? {
                key: 'retry',
                icon: 'refresh',
                label: enabled
                  ? a.error === 'attachment-auto-size-limit'
                    ? 'Download'
                    : 'Retry download'
                  : 'Reconnect to retry',
                disabled: !enabled,
                onClick: () => onAttachment(a.id, 'retry'),
              }
            : transferring
              ? { key: 'cancel', icon: 'close', label: 'Cancel download', onClick: () => onAttachment(a.id, 'cancel') }
              : null,
      explanation: [state, notice].filter(Boolean).join(' ') || null,
      progress: a.state === 'downloading' ? 'Downloading…' : null,
    };
  });
  return <MailAttachmentChips chips={chips} />;
}

export const mailTransfersInFlight = (attachments: MailAttachment[]): boolean =>
  attachments.some((a) => a.state === 'pending' || a.state === 'downloading');

import { MailMessageActions, type ReadChoice } from './MailMessageActions';
import { MailComposeActions, useMailComposeUnavailable } from './MailComposeActions';
import { openAnswer } from '../../lib/composeSessions';
import '../../styles/mail-readers.css';
import { httpsLink } from '../../lib/externalLink';

export function MailEnvelope({
  participants,
  actions,
  source,
}: {
  participants: MailParticipant[];
  actions: JSX.Element | null;
  /** The mail source, for the no-Contact preview of a party no Contact holds. */
  source?: SourceKind | undefined;
}): JSX.Element | null {
  const inHeader = useContext(MailEnvelopeInHeaderContext);
  if (inHeader) return null;
  const senders = participants.filter((participant) => participant.role === 'sender');
  const recipients = participants.filter((participant) => participant.role !== 'sender');
  const initial = (senders[0]?.name || senders[0]?.address || '').trim().charAt(0).toLocaleUpperCase();
  return (
    <section className="mail-reader__envelope" aria-label="Message parties">
      <div className="mail-reader__sender">
        {initial && (
          <span className="mail-reader__avatar" aria-hidden="true">
            {initial}
          </span>
        )}
        <ReceiverParties rows={mailParties(senders, source)} />
      </div>
      {recipients.length > 0 && (
        <div className="mail-reader__receivers">
          <ReceiverParties rows={mailParties(recipients, source)} />
        </div>
      )}
      {actions}
    </section>
  );
}

/**
 * A mail body: the original email view when the reader shows a live record and the body is HTML (main decides, and
 * returns none for a text body), with the Markdown body as its fallback. A partial body keeps its notice above.
 */
function MailBody({
  recordId,
  bodyMd,
  status,
  dialect,
  mode,
  onInlineAttachments,
}: {
  recordId: string;
  bodyMd: string | null;
  status: ContentBodyStatus;
  /** How the Markdown fallback reads the stored body (preserve-source-formatting D2). */
  dialect: BodyDialect;
  mode: 'original' | 'markdown';
  onInlineAttachments: (ids: string[]) => void;
}): JSX.Element {
  const markdown = <ContentBody bodyMd={bodyMd} status={status} dialect={dialect} />;
  if (mode !== 'original' || (status !== 'ok' && status !== 'partial')) return markdown;
  return (
    <EmailOriginalView
      key={recordId}
      recordId={recordId}
      fallback={markdown}
      notice={status === 'partial' ? <ContentBody bodyMd={null} status="partial" /> : null}
      onInlineAttachments={onInlineAttachments}
    />
  );
}

interface Props<D> {
  onReadChoice?: ReadChoice | undefined;
  mailActions?: boolean | undefined;
  /**
   * 'original' in a full reader of a live record (native-email-rendering D11a): an HTML body shows as its sender
   * designed it. 'markdown', the default, keeps the Markdown body, so no new caller shows live HTML by accident.
   */
  bodyMode?: 'original' | 'markdown' | undefined;
  detail: D;
  onAttachment: OnAttachment;
  onOpenExternal: (uri: string) => void;
}

function InlineInboxMailReply({ recordId }: { recordId: string }) {
  const layout = useContext(InboxReplyLayout);
  if (!layout || layout.recordId !== recordId) return null;
  return (
    <div
      className="inline-mail-reply"
      ref={(node) => {
        if (node && node.firstChild !== layout.mailHost) node.appendChild(layout.mailHost);
      }}
    />
  );
}

export function GmailDetailView({
  detail,
  onAttachment,
  onOpenExternal,
  onReadChoice,
  mailActions = true,
  bodyMode = 'markdown',
}: Props<GmailDetail>): JSX.Element {
  const [inlineShown, setInlineShown] = useState<string[]>([]);
  const envelopeInHeader = useContext(MailEnvelopeInHeaderContext);
  return (
    <article className="source-reader source-reader--mail chat-action-message" data-message-action-scope>
      {!envelopeInHeader && (
        <DetailHeader
          source="gmail"
          accountLabel={detail.accountLabel}
          context={detail.context}
          title={detail.title || '(No title)'}
          timestamp={detail.timestamp}
        />
      )}
      <MailEnvelope
        participants={detail.participants}
        source={detail.source}
        actions={
          mailActions ? (
            <MailMessageActions
              timestamp={detail.timestamp}
              localDelete={{ title: detail.title }}
              recordId={detail.id}
              source="gmail"
              onReadChoice={onReadChoice}
              onReply={(from) => openAnswer(detail.id, 'reply', from)}
            />
          ) : null
        }
      />
      <div className="mail-reader__body">
        <MailBody
          recordId={detail.id}
          bodyMd={detail.bodyMd}
          status={detail.bodyStatus}
          dialect={bodyDialect(detail.source, detail.bodyFormat)}
          mode={bodyMode}
          onInlineAttachments={setInlineShown}
        />
      </div>
      <InlineInboxMailReply recordId={detail.id} />
      <div className="mail-reader__files">
        <ContentMedia
          onAttachment={onAttachment}
          compact={envelopeInHeader !== null}
          recordId={detail.id}
          accountId={detail.accountId}
          fileState={JSON.stringify(detail.attachments)}
          hiddenAttachmentIds={inlineShown}
        />
        <MailAttachments attachments={detail.attachments} enabled={detail.enabled} onAttachment={onAttachment} />
      </div>
      <MailComposeActions
        source="gmail"
        recordId={detail.id}
        account={
          detail.accountId !== null && (detail.accountAddress ?? detail.accountLabel) !== null
            ? { accountId: detail.accountId, address: detail.accountAddress ?? detail.accountLabel ?? '' }
            : undefined
        }
      />
      <OpenInSource uri={detail.deepLinkUri} source="gmail" onOpen={onOpenExternal} />
      <ImportDetails
        fields={
          detail.labels.length
            ? [...detail.fields, { label: 'Labels', value: detail.labels.join(', ') }]
            : detail.fields
        }
      />
    </article>
  );
}

export function AppleMailDetailView({
  detail,
  onAttachment,
  onOpenExternal,
  onReadChoice,
  mailActions = true,
  bodyMode = 'markdown',
}: Props<AppleMailDetail>): JSX.Element {
  const [inlineShown, setInlineShown] = useState<string[]>([]);
  const envelopeInHeader = useContext(MailEnvelopeInHeaderContext);
  // The toolbar Reply follows the same Apple Mail eligibility as the actions below the body.
  const composeUnavailable = useMailComposeUnavailable('apple-mail', detail.accountId);
  return (
    <article className="source-reader source-reader--mail chat-action-message" data-message-action-scope>
      {!envelopeInHeader && (
        <DetailHeader
          source="apple-mail"
          accountLabel={detail.accountLabel}
          context={detail.context}
          title={detail.title || '(No title)'}
          timestamp={detail.timestamp}
        />
      )}
      <MailEnvelope
        participants={detail.participants}
        source={detail.source}
        actions={
          mailActions ? (
            <MailMessageActions
              timestamp={detail.timestamp}
              localDelete={{ title: detail.title }}
              recordId={detail.id}
              source="apple-mail"
              onReadChoice={onReadChoice}
              onReply={composeUnavailable ? undefined : (from) => openAnswer(detail.id, 'reply', from)}
            />
          ) : null
        }
      />
      <div className="mail-reader__body">
        <MailBody
          recordId={detail.id}
          bodyMd={detail.bodyMd}
          status={detail.bodyStatus}
          dialect={bodyDialect(detail.source, detail.bodyFormat)}
          mode={bodyMode}
          onInlineAttachments={setInlineShown}
        />
      </div>
      <InlineInboxMailReply recordId={detail.id} />
      <div className="mail-reader__files">
        <ContentMedia
          onAttachment={onAttachment}
          compact={envelopeInHeader !== null}
          recordId={detail.id}
          accountId={detail.accountId}
          fileState={JSON.stringify(detail.attachments)}
          hiddenAttachmentIds={inlineShown}
        />
        <MailAttachments attachments={detail.attachments} enabled={detail.enabled} onAttachment={onAttachment} />
      </div>
      <MailComposeActions
        source="apple-mail"
        recordId={detail.id}
        account={detail.accountId ? { accountId: detail.accountId, address: detail.accountLabel ?? '' } : undefined}
      />
      <OpenInSource uri={detail.deepLinkUri} source="apple-mail" onOpen={onOpenExternal} />
      <ImportDetails
        fields={[
          ...detail.fields,
          { label: 'Mailbox', value: detail.mailbox ?? 'Not recorded' },
          {
            label: 'Source status',
            value: [detail.read ? 'Read' : 'Unread', detail.flagged ? 'Flagged' : null].filter(Boolean).join(' · '),
          },
        ]}
      />
    </article>
  );
}

/** Outlook's cloud links (OneDrive, SharePoint): a name and Open, never a download. */
function MailLinks({
  links,
  onOpenExternal,
}: {
  links: OutlookMailDetail['attachments'];
  onOpenExternal: (uri: string) => void;
}): JSX.Element | null {
  const labelId = useId();
  if (!links.length) return null;
  return (
    <section aria-label="Links">
      <h2>Links</h2>
      <ul className="content-inspector__attachments">
        {links.map((a) => {
          const href = httpsLink(a.link);
          return (
            <li key={a.id}>
              <strong id={`${labelId}-${a.id}`}>{a.filename || 'Unnamed link'}</strong>
              {href ? (
                <Button
                  variant="ghost"
                  size="compact"
                  type="button"
                  aria-describedby={`${labelId}-${a.id}`}
                  onClick={() => onOpenExternal(href)}
                >
                  Open
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function OutlookMailDetailView({
  detail,
  onAttachment,
  onOpenExternal,
  onReadChoice,
  mailActions = true,
  bodyMode = 'markdown',
}: Props<OutlookMailDetail>): JSX.Element {
  const [inlineShown, setInlineShown] = useState<string[]>([]);
  const envelopeInHeader = useContext(MailEnvelopeInHeaderContext);
  const files = detail.attachments.filter((a) => a.kind !== 'reference');
  const links = detail.attachments.filter((a) => a.kind === 'reference');
  return (
    <article className="source-reader source-reader--mail chat-action-message" data-message-action-scope>
      {!envelopeInHeader && (
        <DetailHeader
          source="outlook-mail"
          accountLabel={detail.accountLabel}
          context={detail.context}
          title={detail.title || '(No title)'}
          timestamp={detail.timestamp}
        />
      )}
      {/* Kept by a keep Disconnect (specs/content-inspection "Retained after Disconnect"): said once, and nothing here
          imports. A paused account is not enabled either, but it is still connected, so `retained` decides (main's). */}
      {detail.retained ? (
        <p role="note" className="content-detail__notice" data-testid="outlook-retained">
          Retained from a disconnected account. Brief imports nothing more for it.
        </p>
      ) : null}
      <MailEnvelope
        participants={detail.participants}
        source={detail.source}
        actions={
          mailActions ? (
            <MailMessageActions
              timestamp={detail.timestamp}
              localDelete={{ title: detail.title }}
              recordId={detail.id}
              source="outlook-mail"
              onReadChoice={onReadChoice}
              onReply={(from) => openAnswer(detail.id, 'reply', from)}
            />
          ) : null
        }
      />
      <div className="mail-reader__body">
        <MailBody
          recordId={detail.id}
          bodyMd={detail.bodyMd}
          status={detail.bodyStatus}
          dialect={bodyDialect(detail.source, detail.bodyFormat)}
          mode={bodyMode}
          onInlineAttachments={setInlineShown}
        />
      </div>
      <InlineInboxMailReply recordId={detail.id} />
      <div className="mail-reader__files">
        <ContentMedia
          onAttachment={onAttachment}
          compact={envelopeInHeader !== null}
          recordId={detail.id}
          accountId={detail.accountId}
          fileState={JSON.stringify(files)}
          hiddenAttachmentIds={inlineShown}
        />
        <MailAttachments attachments={files} enabled={detail.enabled} onAttachment={onAttachment} />
        <MailLinks links={links} onOpenExternal={onOpenExternal} />
      </div>
      <MailComposeActions source="outlook-mail" recordId={detail.id} />
      <OpenInSource uri={httpsLink(detail.deepLinkUri)} source="outlook-mail" onOpen={onOpenExternal} />
      <ImportDetails
        fields={[
          ...detail.fields,
          { label: 'Folder', value: detail.folder },
          {
            label: 'Status in Outlook',
            value: [detail.read ? 'Read' : 'Unread', detail.flagged ? 'Flagged' : null].filter(Boolean).join(' · '),
          },
        ]}
      />
    </article>
  );
}
