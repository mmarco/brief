import { brief } from '../lib/brief.js';
import { useEffect, useState } from 'react';
import { MarkdownViewer } from '../components/markdown/MarkdownViewer.js';
import { bodyDialect } from '../../../shared/web/sourceBody/index.js';
import { useLocation, useParams } from 'react-router-dom';
import { DrilldownLink as Link, RootLink } from '../components/NavigationLink.js';
import { useNavigationNavigate, useOptionalNavigationHistory } from '../lib/navigationHistoryContext.js';
import type { ContextItem } from '../../../shared/web/types.js';
import { contactOfSlackCard, contentHref, sourceRecordHref } from '../lib/openContent.js';
import { formatRecordDate } from '../lib/listDate.js';
import { citationDestinationHref, resolveAskCitationInbox, savedCopyHref } from '../lib/askCitationInbox.js';
import { purgeReaches, purgedItem, useSourceEvidencePurged } from '../lib/sourceEvidencePurge.js';
import { SourcePurgedView, SourceRecordDelete } from '../components/SourceRecordDelete.js';
import { SOURCE_STATUS_LABELS, SourceStatusNote } from '../components/SourceStatus.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from '../components/contentSourceStyles.js';

const recordOf = (item: ContextItem): { recordId: string; accountId: string | null } => {
  const reference = item.reference ?? item.entry.reference;
  return { recordId: reference?.recordId ?? item.contentId, accountId: reference?.accountId || null };
};

function liveHref(item: ContextItem): string {
  const reference = item.reference ?? item.entry.reference;
  if (reference?.kind === 'source') {
    if (reference.source === 'teams') return citationDestinationHref(item);
    return sourceRecordHref(reference.source, reference.recordId, reference.accountId);
  }
  return contentHref(item.contentId);
}

/**
 * A saved Slack copy's live source: a profile card opens its Contact (it has
 * no Content detail, D117), a message its Content detail. The copy does not
 * say which it is, so main is asked whether a Contact holds it as a card.
 */
function useLiveHref(item: ContextItem | null): string | null {
  const reference = item ? (item.reference ?? item.entry.reference) : undefined;
  const slackId = reference?.kind === 'source' && reference.source === 'slack' ? reference.recordId : null;
  const [card, setCard] = useState<{ id: string; href: string | null } | null>(null);
  useEffect(() => {
    if (!slackId) return;
    let live = true;
    void contactOfSlackCard(slackId)
      .then((href) => {
        if (live) setCard({ id: slackId, href });
      })
      .catch(() => {
        if (live) setCard({ id: slackId, href: null });
      });
    return () => {
      live = false;
    };
  }, [slackId]);
  if (!item) return null;
  return slackId && card?.id === slackId && card.href ? card.href : liveHref(item);
}

/** A citation opens the exact copy used by its answer. The live source is a
 * separate optional link, since deletion or reimport can change it later. */
export function SavedSourcePage(): JSX.Element {
  const { chatId, itemId } = useParams<{ chatId: string; itemId: string }>();
  const location = useLocation();
  const navigate = useNavigationNavigate('update');
  const navigationHistory = useOptionalNavigationHistory();
  const openInbox = new URLSearchParams(location.search).get('open') === 'inbox';
  const routeKey = `${chatId ?? ''}\0${itemId ?? ''}\0${openInbox ? 'inbox' : 'copy'}`;
  const [result, setResult] = useState<{
    key: string;
    item: ContextItem | null;
    error: string;
    inboxUnavailable: boolean;
  } | null>(null);
  const [reread, setReread] = useState(0);
  // Delete from Brief accepted in any window: the copy's content leaves the view at once (no late reply can restore
  // it: the read below is re-run and an older one is dropped), then the page reads the copy again.
  useSourceEvidencePurged((change) => {
    const item = result?.key === routeKey ? result.item : null;
    if (!item) return;
    const { recordId, accountId } = recordOf(item);
    if (!purgeReaches(change, recordId, accountId)) return;
    setResult({ key: routeKey, item: purgedItem(item), error: '', inboxUnavailable: false });
    setReread((n) => n + 1);
  });
  useEffect(() => {
    if (!chatId || !itemId) {
      setResult({ key: routeKey, item: null, error: 'Saved source unavailable', inboxUnavailable: false });
      return;
    }
    let live = true;
    void brief()
      .getChat(chatId)
      .then(async (chat) => {
        if (!live) return;
        const found = chat?.items.find((candidate) => candidate.id === itemId) ?? null;
        setResult({
          key: routeKey,
          item: found,
          error: found ? '' : 'Saved source unavailable',
          inboxUnavailable: false,
        });
        // Deleted from Brief has no live thread and no saved-copy fallback: the page says so instead.
        if (!found || !openInbox || found.lifecycle === 'deleted-from-brief') return;
        try {
          const destination = await resolveAskCitationInbox(found);
          if (!live) return;
          navigate(destination.href, { replace: true });
        } catch {
          if (live) setResult({ key: routeKey, item: found, error: '', inboxUnavailable: true });
        }
      })
      .catch(() => {
        if (live) setResult({ key: routeKey, item: null, error: 'Saved source unavailable', inboxUnavailable: false });
      });
    return () => {
      live = false;
    };
  }, [chatId, itemId, routeKey, openInbox, navigate, reread]);
  const live = useLiveHref(!openInbox && result?.key === routeKey ? result.item : null);
  useEffect(() => {
    const purged = result?.key === routeKey && result.item?.lifecycle === 'deleted-from-brief';
    const title = purged
      ? SOURCE_STATUS_LABELS['deleted-from-brief']
      : result?.key === routeKey
        ? result.item?.entry.title
        : null;
    if (title) navigationHistory?.setLabel(title);
  }, [result, routeKey, navigationHistory?.setLabel]);
  if (result?.key !== routeKey)
    return (
      <main className="page">
        <p>Loading saved source…</p>
      </main>
    );
  if (result.error)
    return (
      <main className="page">
        <p role="alert">{result.error}</p>
      </main>
    );
  const item = result.item;
  if (!item)
    return (
      <main className="page">
        <p>Loading saved source…</p>
      </main>
    );
  const sourceLabel = (SOURCE_STYLES[item.entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label;
  if (item.lifecycle === 'deleted-from-brief')
    return (
      <main className="page page--saved-source" data-testid="saved-source-purged">
        {!navigationHistory?.back && <RootLink to={`/ask/${encodeURIComponent(item.chatId)}`}>Back to chat</RootLink>}
        {/* The heading renders with the purged state and takes the focus the removed Delete control had. */}
        <SourcePurgedView recordId={recordOf(item).recordId} level={1}>
          <p>Saved source copy · {sourceLabel}</p>
          <p>
            The source content of this citation is no longer in Brief. The answer’s own words, including any quotations,
            are unchanged.
          </p>
        </SourcePurgedView>
      </main>
    );
  if (openInbox)
    return result.inboxUnavailable ? (
      <main className="page">
        <p role="alert">This thread could not be opened.</p>
        <p>
          <Link to={savedCopyHref(item)}>Open saved copy</Link>
        </p>
      </main>
    ) : (
      <main className="page">
        <p>Opening thread in Ask…</p>
      </main>
    );
  return (
    <main className="page page--saved-source">
      {!navigationHistory?.back && <RootLink to={`/ask/${encodeURIComponent(item.chatId)}`}>Back to chat</RootLink>}
      <h1>{item.entry.title ?? item.entry.source}</h1>
      <SourceStatusNote status={item.lifecycle} />
      {item.provenance === 'legacy-unverified' ? (
        <p role="note" data-testid="saved-source-legacy">
          Saved before Brief kept source versions. Brief cannot verify its account or revision, so this copy is shown
          only for this citation.
        </p>
      ) : null}
      <p>
        Saved source copy · {item.entry.source} ·{' '}
        {item.entry.timestamp === null
          ? 'Date unknown'
          : formatRecordDate(item.entry.timestamp, item.entry.allDay === true)}
      </p>
      <p data-testid="saved-source-sent-as">
        {item.sentAs === 'snippet'
          ? 'The model saw only this snippet of the record.'
          : 'The model received this whole record.'}
      </p>
      {item.entry.bodyStatus !== 'ok' ? <p>Body status: {item.entry.bodyStatus}</p> : null}
      {item.entry.metadataLines.length ? (
        <ul>
          {item.entry.metadataLines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : null}
      <section aria-label="Saved attachment information">
        <h2>Attachments</h2>
        {item.entry.attachmentFacts ? (
          <>
            <p>Coverage: {item.entry.attachmentFacts.coverage}</p>
            {item.entry.attachmentFacts.attachments.length ? (
              <ul className="saved-source__attachments">
                {item.entry.attachmentFacts.attachments.map((a, index) => (
                  <li key={index}>
                    {a.kind}
                    {a.filename ? ` · ${a.filename}` : ''}
                    {a.mimeType ? ` · ${a.mimeType}` : ''}
                    {a.declaredSize !== null ? ` · ${a.declaredSize} bytes` : ''} · {a.availability}
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {item.entry.attachmentFacts.coverage === 'complete'
                  ? 'No attachments reported.'
                  : 'Attachment coverage is unknown.'}
              </p>
            )}
          </>
        ) : item.entry.attachmentSummary ? (
          <p>
            Source-reported kinds:{' '}
            {item.entry.attachmentSummary.kinds.length ? item.entry.attachmentSummary.kinds.join(', ') : 'none known'} ·
            Coverage: {item.entry.attachmentSummary.coverage}
          </p>
        ) : (
          <p>Attachment information was not saved with this source; coverage is unknown.</p>
        )}
      </section>
      <MarkdownViewer
        className="saved-source__body"
        text={item.entry.bodyMd ?? ''}
        // A copy saved before copies recorded their format keeps the Markdown reading.
        dialect={bodyDialect(item.entry.source, item.entry.bodyFormat)}
      />
      <div className="source-record-actions" role="group" aria-label="Record in Brief">
        <SourceRecordDelete
          recordId={recordOf(item).recordId}
          title={item.entry.title}
          // The purged view owns the focus move once the broadcast lands (it may precede the reply).
          onAccepted={() => undefined}
        />
      </div>
      {item.sourceRemoved ? (
        <p>The live source is no longer available.</p>
      ) : (
        <p>
          <Link to={live ?? liveHref(item)} data-testid="saved-source-live">
            Open current source
          </Link>{' '}
          · It may have changed since this copy was saved. Attachment metadata and actions there are current data; this
          saved copy does not include attachment bytes.
        </p>
      )}
    </main>
  );
}
