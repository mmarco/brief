import { ContactOrigin } from '../NavigationLink';
import { isMailActionSource } from './MailMessageActions';
import { RootLink as Link } from '../NavigationLink.js';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext.js';
import { useCallback } from 'react';
import { contentHref } from '../../lib/openContent';
import type { InspectedContentState } from '../../lib/useInspectedContent';
import { SourceDetailView } from './SourceDetailView';
import { AttachmentActionProvider } from './AttachmentActions';
import { isChatSource } from '../../../../shared/web/chat';
import { OpenConversation } from '../chat/OpenConversation';
import { ReaderPresentationContext } from './readerPresentation';
import '../../styles/reader.css';
import '../../styles/source-readers.css';
import { ChatMessageActions } from '../chat/ChatMessageActions';
import { SourcePurgedView, SourceRecordDelete, SourceRecordPurgeStatus } from '../SourceRecordDelete';
import { SourceStatusNote } from '../SourceStatus';
import { RecordImportIssues } from './ImportIssueView';

/** Presents a live inspected record in either the Content route or an embedded pane (`embedded`: Inbox's reader, under its source bar). */
export function InspectedContentReader({
  inspection,
  embedded = false,
  onReadChoice,
  mailActions,
  recordId,
}: {
  inspection: InspectedContentState;
  embedded?: boolean | undefined;
  /** The record the route names: after Delete from Brief its cleanup is shown in place of the content. */
  recordId?: string | undefined;
  onReadChoice?: import('./MailMessageActions').ReadChoice | undefined;
  mailActions?: boolean | undefined;
}): JSX.Element {
  const { detail, attachmentAction, openExternal } = inspection;
  const navigate = useNavigationNavigate('drilldown');
  const shownId = recordId ?? detail?.id;
  // A resolved Obsidian link opens its note's live record; Back returns here (D103).
  const openRecord = useCallback((id: string) => navigate(contentHref(id)), [navigate]);
  return (
    <ContactOrigin.Provider value={detail ?? null}>
      <ReaderPresentationContext.Provider value={embedded ? 'embedded' : 'page'}>
        <ReaderStatus inspection={inspection} embedded={embedded} shownId={shownId} />
        {detail?.sourceStatus ? <SourceStatusNote status={detail.sourceStatus} /> : null}
        {detail && !embedded ? <RecordImportIssues key={`import:${detail.id}`} detail={detail} /> : null}
        {detail && <ReaderActions detail={detail} embedded={embedded} onReadChoice={onReadChoice} />}
        {detail ? (
          <AttachmentActionProvider key={detail.id}>
            <SourceDetailView
              detail={detail}
              onReadChoice={onReadChoice}
              mailActions={mailActions}
              // Every record here is live (saved Ask copies render on SavedSourcePage): a full reader (D11a).
              bodyMode="original"
              onAttachment={(attachment, action) => void attachmentAction(attachment, action)}
              onOpenExternal={(uri) => void openExternal(uri)}
              onOpenRecord={openRecord}
              onReactionsChanged={() => void inspection.refresh()}
            />
          </AttachmentActionProvider>
        ) : null}
        {detail && embedded ? <RecordImportIssues key={`import:${detail.id}`} detail={detail} /> : null}
      </ReaderPresentationContext.Provider>
    </ContactOrigin.Provider>
  );
}

function ReaderStatus({
  inspection,
  embedded,
  shownId,
}: {
  inspection: InspectedContentState;
  embedded: boolean;
  shownId: string | undefined;
}) {
  const { loading, error, detail, purged } = inspection;
  if (loading || error)
    return (
      <>
        {loading ? <p role="status">Loading…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {error && detail ? <p role="status">Showing the last loaded record.</p> : null}
      </>
    );
  if (detail) return null;
  const unavailable = (
    <>
      <h1>Content unavailable</h1>
      <p>
        This item was removed, is being deleted, or belongs to a previous import. Reimport the source to inspect its
        records.
      </p>
      <Link to="/content">Browse Content</Link>
    </>
  );

  // A purged record owns focus once the delete broadcast lands.
  if (purged && shownId) return <SourcePurgedView recordId={shownId} level={embedded ? 2 : 1} />;
  if (shownId && !embedded) return <SourceRecordPurgeStatus recordId={shownId} heading={1} fallback={unavailable} />;
  return unavailable;
}

function ReaderActions({
  detail,
  embedded,
  onReadChoice,
}: {
  detail: NonNullable<InspectedContentState['detail']>;
  embedded: boolean;
  onReadChoice: import('./MailMessageActions').ReadChoice | undefined;
}) {
  if (isMailActionSource(detail.source)) return null;
  const source = detail.source;
  const chat = isChatSource(source);
  return (
    <>
      {!chat || embedded ? (
        // Delete from Brief removes Brief's retained copy only; source placeholders (mail's Delete) stay disabled.
        <div className="source-record-actions" role="group" aria-label="Record in Brief">
          {/* The purged view owns the focus move once the broadcast lands (it may precede the reply). */}
          <SourceRecordDelete key={detail.id} recordId={detail.id} title={detail.title} onAccepted={() => undefined} />
        </div>
      ) : null}
      {chat ? (
        <div className="chat-action-message source-reader-actions" data-message-action-scope>
          <OpenConversation recordId={detail.id} />
          {!embedded && (
            <ChatMessageActions
              timestamp={detail.timestamp}
              localDelete={{ title: detail.title }}
              recordId={detail.id}
              onReadChoice={onReadChoice}
              expected={detail.accountId ? { source, accountId: detail.accountId } : undefined}
              canReact={detail.source === 'slack' || detail.source === 'whatsapp' ? detail.canReact : undefined}
              copyText={detail.bodyMd}
            />
          )}
        </div>
      ) : null}
    </>
  );
}
