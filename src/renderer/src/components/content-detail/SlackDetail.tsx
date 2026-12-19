import { InlineAction } from '../ui/button';
import { rendererRevealLabel } from '../../lib/platform';
/**
 * A Slack detail (add-slack-source, content-inspection spec): the
 * conversation (#channel, the DM's other person, the group DM's members), who
 * sent it (the user as Me, a verified Contact by name), the text as Markdown,
 * an edited mark, reactions with counts and who reacted, files with their
 * download state and actions (a linked document opens its own https link),
 * and the reply thread it belongs to: its imported messages around the opened
 * one in order, the opened one marked, with notes for replies before or after
 * the window and when the parent or some replies are outside the import
 * window. "Open in Slack" opens the stored link
 * through main's external-link rule; Brief makes no Slack request for it.
 *
 * On-demand files transfer only after the user selects Download.
 */
import {
  contactName,
  type SlackAttachmentItem,
  type SlackDetail,
  type SlackDetailParty,
} from '../../../../shared/web/sourceInspection';
import { bodyDialect } from '../../../../shared/web/sourceBody';
import { ContentBody } from '../content/ContentBody.js';
import { MessageReactions } from './MessageReactions';
import { useMessageReactionsChanged } from '../../lib/useMessageReaction';
import { ContentMedia } from './ContentMedia';
import { ReaderAttachmentRow } from './ReaderAttachmentRow';
import { attachmentFilenameAction, useAttachmentActions } from './AttachmentActions';
import { DetailHeader, ImportDetails, OpenInSource, PartyName, type OnAttachment, type PartyRow } from './DetailParts';
import { ReceiverParties } from './ReceiverParties';
import { unresolvedChatParty } from './unresolvedParty';
import { formatRecordDate } from '../../lib/listDate.js';
import { httpsLink } from '../../lib/externalLink';
import { useSlackFileViews } from '../../lib/useSlackFileViews';

const party = (detail: SlackDetail, p: SlackDetailParty): PartyRow => [
  p.role === 'sender' ? 'From' : 'To',
  p.self
    ? { text: 'Me', hint: p.address || null }
    : {
        text: p.name ? `${p.name} · ${p.address}` : p.address,
        contact: p.contact,
        shared: p.shared,
        note: p.bot ? 'App' : null,
        unresolved: unresolvedChatParty(detail, p),
      },
];

const KIND: Record<SlackDetail['conversation']['kind'], string> = {
  channel: 'Channel',
  private: 'Private channel',
  im: 'Direct message',
  mpim: 'Group DM',
};

const UNAVAILABLE: Record<string, string> = {
  'slack-file-not-downloadable': 'Slack has no file to download for this attachment (a link or a post).',
  'slack-file-gone': 'Slack no longer serves this file.',
};
const FAILED: Record<string, string> = {
  'slack-offline': 'Slack could not be reached. This file downloads with the next check.',
  'slack-rate-paused': 'Slack asked Brief to slow down. This file downloads when the pause ends.',
  'slack-invalid-auth': 'Slack ended Brief’s session. Sign in again in Settings to download this file.',
  'slack-helper-missing': 'The Slack helper is not installed, so Brief cannot download files.',
  'slack-helper-stalled': 'The download stopped making progress. Retry to start it again.',
};
/** No Retry: Slack serves no bytes for it. */
const final = (a: SlackAttachmentItem): boolean => a.error === 'slack-file-not-downloadable';
export function SlackFiles({
  attachments,
  enabled,
  onAttachment,
  onOpenExternal,
}: {
  attachments: SlackAttachmentItem[];
  enabled: boolean;
  onAttachment: OnAttachment;
  onOpenExternal: (uri: string) => void;
}): JSX.Element | null {
  const attachmentOwner = useAttachmentActions();
  if (!attachments.length) return null;
  return (
    <section>
      <h2>Files</h2>
      <ul className="content-inspector__attachments" data-testid="slack-files">
        {attachments.map((a) => (
          <ReaderAttachmentRow
            key={a.id}
            attachmentId={a.id}
            filename={a.name || 'Unnamed file'}
            size={a.size}
            mimeType={a.mimeType || a.mode}
            bytes={a.bytes}
            state={a.state}
            filenameAction={attachmentFilenameAction(
              attachmentOwner,
              a.id,
              a.name,
              a.mimeType || a.mode,
              a.state,
              a.state === 'downloaded',
              () => onAttachment(a.id, 'reveal'),
            )}
            feedback={
              <>
                {a.state === 'on-demand' ? (
                  <p>{enabled ? 'Download this file when you need it.' : 'Sign in again to download this file.'}</p>
                ) : null}
                {a.state === 'unavailable' ? (
                  <p>{(a.error && UNAVAILABLE[a.error]) ?? 'Not available from Slack.'}</p>
                ) : a.error && a.error !== 'slack-space-freed' ? (
                  // A code that has no text gives the general text: a code never reaches the page (review S12).
                  <p>{FAILED[a.error] ?? 'Download failed.'}</p>
                ) : null}
              </>
            }
            actions={[
              ...(httpsLink(a.link)
                ? [
                    {
                      key: 'link',
                      label: 'Open link',
                      testId: `slack-file-link-${a.id}`,
                      onClick: () => onOpenExternal(httpsLink(a.link)!),
                    },
                  ]
                : []),
              ...(a.state === 'downloaded'
                ? [
                    { key: 'reveal', label: rendererRevealLabel(), onClick: () => onAttachment(a.id, 'reveal') },
                    { key: 'save-copy', label: 'Save a copy', onClick: () => onAttachment(a.id, 'save-copy') },
                  ]
                : []),
              ...(a.state === 'on-demand'
                ? [
                    {
                      key: 'download',
                      label: 'Download',
                      disabled: !enabled,
                      onClick: () => onAttachment(a.id, 'fetch'),
                    },
                  ]
                : []),
              ...(['failed', 'missing', 'cancelled', 'unavailable'].includes(a.state) && !final(a)
                ? [
                    {
                      key: 'retry',
                      label: enabled ? 'Retry download' : 'Sign in again to retry',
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

export const slackTransfersInFlight = (attachments: SlackAttachmentItem[]): boolean =>
  attachments.some((a) => a.state === 'pending' || a.state === 'downloading');

function Thread({
  thread,
  onOpenRecord,
}: {
  thread: NonNullable<SlackDetail['thread']>;
  onOpenRecord: (recordId: string) => void;
}): JSX.Element {
  return (
    <section aria-labelledby="slack-thread-title" data-testid="slack-thread">
      <h2 id="slack-thread-title">Thread</h2>
      {!thread.parentImported ? (
        <p className="muted" data-testid="slack-thread-parent-missing">
          The message that started this thread is outside the import window.
        </p>
      ) : null}
      {thread.earlier > 0 ? (
        <p className="muted" data-testid="slack-thread-earlier">
          {thread.earlier.toLocaleString()} earlier {thread.earlier === 1 ? 'reply' : 'replies'} not shown here.
        </p>
      ) : null}
      <ol className="slack-thread">
        {thread.items.map((item) => (
          <li
            key={item.id}
            className={`slack-thread__item${item.current ? ' slack-thread__item--current' : ''}`}
            aria-current={item.current ? 'true' : undefined}
            data-testid={`slack-thread-${item.id}`}
          >
            <p className="slack-thread__who">
              <PartyName text={item.sender || 'Unknown sender'} contact={item.contact} /> ·{' '}
              {formatRecordDate(item.timestamp, false)}
              {item.parent ? ' · Started the thread' : ''}
              {item.current ? ' · This message' : ''}
            </p>
            {item.current ? (
              <p>{item.preview || 'No text'}</p>
            ) : (
              <InlineAction type="button" className="slack-thread__open" onClick={() => onOpenRecord(item.id)}>
                {item.preview || 'No text'}
              </InlineAction>
            )}
          </li>
        ))}
      </ol>
      {thread.later > 0 ? (
        <p className="muted" data-testid="slack-thread-later">
          {thread.later.toLocaleString()} later {thread.later === 1 ? 'reply' : 'replies'} not shown here.
        </p>
      ) : null}
      {thread.missingReplies > 0 ? (
        <p className="muted" data-testid="slack-thread-missing">
          {thread.missingReplies.toLocaleString()} {thread.missingReplies === 1 ? 'reply is' : 'replies are'} not in
          Brief: outside the import window, or not imported yet.
        </p>
      ) : null}
    </section>
  );
}

export function SlackDetailView({
  detail,
  onAttachment,
  onOpenExternal,
  onOpenRecord,
  onReactionsChanged,
}: {
  detail: SlackDetail;
  onAttachment: OnAttachment;
  onOpenExternal: (uri: string) => void;
  onOpenRecord: (recordId: string) => void;
  /** Reads the record again after main announces a change of its reaction requests. */
  onReactionsChanged?: (() => void) | undefined;
}): JSX.Element {
  // A live record carries its availability from main; a frozen copy has none and gets no reaction control.
  const reactable = detail.canReact !== undefined;
  useMessageReactionsChanged(reactable ? detail.id : null, () => onReactionsChanged?.());
  useSlackFileViews(detail.attachments, true);
  const c = detail.conversation;
  const place = c.kind === 'im' ? (contactName(c.contact) ?? c.name) : c.name;
  const facts = [
    detail.direction === 'outgoing' ? 'Sent' : 'Received',
    detail.system ? 'Slack notice' : null,
    detail.mentionsSelf ? 'Mentions you' : null,
    detail.editedAt !== null ? `Edited ${formatRecordDate(detail.editedAt, false)}` : null,
  ];
  // Only an https link to Slack leaves Brief; main's external-link rule checks it again.
  const link = httpsLink(detail.deepLinkUri);
  return (
    <article className="source-reader source-reader--slack">
      <DetailHeader
        source="slack"
        accountLabel={detail.accountLabel}
        context={detail.context}
        facts={facts}
        title={place || detail.title || '(No conversation name)'}
        timestamp={detail.timestamp}
      />
      <ReceiverParties rows={detail.participants.map((p) => party(detail, p))} />
      <p className="content-inspector__chat" data-testid="slack-conversation">
        {c.kind === 'im' ? (
          <PartyName text={c.name || 'Unnamed conversation'} contact={c.contact} />
        ) : (
          c.name || 'Unnamed conversation'
        )}{' '}
        · {KIND[c.kind]}
      </p>
      <ContentBody
        bodyMd={detail.bodyMd}
        status={detail.bodyStatus}
        dialect={bodyDialect(detail.source, detail.bodyFormat)}
        emoji={detail.emoji}
      />
      <ContentMedia recordId={detail.id} accountId={detail.accountId} fileState={JSON.stringify(detail.attachments)} />
      {detail.reactions.length || (reactable && detail.reactionRequests?.length) ? (
        <section>
          <h2>Reactions</h2>
          <MessageReactions detail={detail} inContent testId="slack-reactions" reactable={reactable} />
        </section>
      ) : null}
      <SlackFiles
        attachments={detail.attachments}
        enabled={detail.enabled}
        onAttachment={onAttachment}
        onOpenExternal={onOpenExternal}
      />
      {detail.thread ? <Thread thread={detail.thread} onOpenRecord={onOpenRecord} /> : null}
      <OpenInSource uri={link} source="slack" onOpen={onOpenExternal} />
      <ImportDetails fields={detail.fields} />
    </article>
  );
}
