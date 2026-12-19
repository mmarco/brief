import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { ContentMediaManifest } from '../../../../shared/web/contentMedia';
import type { FileEvidence } from '../../../../shared/web/fileIndex';
import type {
  KnowledgeFileAction,
  KnowledgeFileDetail,
  KnowledgeFileKey,
  KnowledgePdfPosition,
  KnowledgePdfState,
  KnowledgeRow,
} from '../../../../shared/web/knowledge';
import { brief } from '../../lib/brief';
import { showToast } from '../../lib/openInSource';
import { rendererRevealLabel } from '../../lib/platform';
import { useContentMedia } from '../../lib/useContentMedia';
import { useSlackFileViews } from '../../lib/useSlackFileViews';
import { MediaErrorBoundary } from '../content-detail/ContentMedia';
import { ConversationReaderFrame } from '../inbox/ConversationReaderFrame';
import { Button, IconButton, InlineAction } from '../ui/button';
import { Icon } from '../ui/Icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';

type SavedPosition = { version: string; position: KnowledgePdfPosition | null };
export interface PageInspection {
  evidence: FileEvidence | null;
  state: string;
  pageCount: number;
  chunks: { field: string; text: string; embedded: boolean }[];
}
export function FileSearchDetails({
  inspection,
  document,
  page,
  pdf,
}: {
  inspection: PageInspection | null | undefined;
  document: FileEvidence | null;
  page: number;
  pdf: boolean;
}): JSX.Element {
  const evidence = inspection?.evidence;
  return (
    <details className="knowledge-file-preview__search-details" data-testid="knowledge-search-details">
      <summary>Search details</summary>
      <div>
        <h3>Document details</h3>
        <p>
          {document?.pageCount ?? inspection?.pageCount ?? 0} pages ·{' '}
          {document?.status ?? inspection?.state ?? 'Not indexed'}
        </p>
        {document?.pageCount && document.pageCount > 100 ? <p>Only the first 100 pages are indexed.</p> : null}
        {document?.model ? <p>Text extraction · {document.model}</p> : null}
        {document?.indexedAt ? <p>Indexed {new Date(document.indexedAt).toLocaleString()}</p> : null}
      </div>
      {pdf ? <h3>Page search details · Page {page}</h3> : <h3>Image search details</h3>}
      {inspection === undefined ? <p role="status">Checking indexed fields…</p> : null}
      {inspection === null ? <p>Search details are unavailable for this file.</p> : null}
      {inspection ? (
        <div>
          <p>
            {inspection.state}
            {evidence?.status && evidence.status !== inspection.state ? ` · ${evidence.status}` : ''}
          </p>
          {inspection.chunks.length ? (
            <ul>
              {inspection.chunks.map((chunk, index) => (
                <li key={`${chunk.field}:${index}`}>
                  <strong>{chunk.field}</strong>: {chunk.text}
                  {chunk.embedded ? ' · text embedded' : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p>No indexed text on this page.</p>
          )}
          {evidence?.visual ? (
            <p>Visual vector: image or page embedding · Nomic Embed Vision v1.5 · {pdf ? 'Page ' + page : 'Image'}</p>
          ) : (
            <p>Visual embedding unavailable</p>
          )}
        </div>
      ) : null}
    </details>
  );
}
const MediaGallery = lazy(() => import('../content-detail/MediaGallery'));

function KnowledgeAttachmentImage({
  keyValue,
  accountId,
  state,
}: {
  keyValue: Extract<KnowledgeFileKey, { kind: 'attachment' }>;
  accountId: string;
  state: string;
}): JSX.Element {
  const { manifest, loading, error } = useContentMedia(keyValue.recordId, accountId, state);
  const current = manifest?.recordId === keyValue.recordId && manifest.accountId === accountId ? manifest : null;
  const selected = current?.attachments.find((file) => file.id === keyValue.attachmentId);
  const preview = selected?.kind === 'image' && (selected.url || selected.preview === 'unprepared');
  return (
    <div className="content-media knowledge-file-preview__image" data-testid="knowledge-image-preview">
      {loading ? <p role="status">Preparing local preview…</p> : null}
      {!loading && (error || !preview) ? (
        <p role="status">
          {selected?.message ?? 'This image cannot be displayed in Brief. Use Reveal in File actions.'}
        </p>
      ) : null}
      {!loading && current && selected && preview ? (
        <MediaErrorBoundary>
          <Suspense fallback={<p role="status">Loading media viewer…</p>}>
            <MediaGallery manifest={{ ...current, attachments: [selected] } satisfies ContentMediaManifest} />
          </Suspense>
        </MediaErrorBoundary>
      ) : null}
    </div>
  );
}

function KnowledgeAddedImage({ id, version, name }: { id: string; version: string; name: string }): JSX.Element {
  const [grant, setGrant] = useState<{ grantId: string; url: string } | null | undefined>();
  const grantRef = useRef<{ grantId: string; url: string } | null>(null);
  useEffect(() => {
    let active = true;
    setGrant(undefined);
    void brief()
      .knowledgeImage({ kind: 'added', id })
      .then(
        (value) => {
          if (active) {
            grantRef.current = value;
            setGrant(value);
          } else if (value)
            void brief()
              .releaseContentMedia(value.grantId)
              .catch(() => undefined);
        },
        () => {
          if (active) setGrant(null);
        },
      );
    return () => {
      active = false;
      if (grantRef.current)
        void brief()
          .releaseContentMedia(grantRef.current.grantId)
          .catch(() => undefined);
      grantRef.current = null;
    };
  }, [id, version]);
  return (
    <div
      className="knowledge-file-preview__image knowledge-file-preview__added-image"
      data-testid="knowledge-image-preview"
    >
      {grant === undefined ? <p role="status">Preparing local preview…</p> : null}
      {grant === null ? (
        <p role="status">This image cannot be displayed in Brief. Use Reveal in File actions.</p>
      ) : null}
      {grant ? (
        <img
          src={grant.url}
          alt={name}
          onError={() => {
            if (grantRef.current)
              void brief()
                .releaseContentMedia(grantRef.current.grantId)
                .catch(() => undefined);
            grantRef.current = null;
            setGrant(null);
          }}
        />
      ) : null}
    </div>
  );
}

const actionLabels: Record<KnowledgeFileAction, string> = {
  'open-pdf': 'Open PDF',
  reveal: rendererRevealLabel(),
  save: 'Save a copy',
  download: 'Download',
  retry: 'Retry download',
  cancel: 'Cancel download',
  remove: 'Remove from Brief',
};

function boundsOf(element: HTMLElement): { x: number; y: number; width: number; height: number } | null {
  const rect = element.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function overlayOpen(): boolean {
  return [
    ...document.querySelectorAll<HTMLElement>('[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"]'),
  ].some((node) => {
    const style = getComputedStyle(node);
    return (
      !node.hidden &&
      !node.closest('[aria-hidden="true"]') &&
      node.dataset.state !== 'closed' &&
      style.display !== 'none' &&
      style.visibility !== 'hidden'
    );
  });
}

export function KnowledgeFilePreview({
  row,
  revision,
  savedPosition,
  matchedPage,
  onPosition,
  onOpenSource,
  messageVisible = false,
  onClose,
  onRemoved,
}: {
  row: KnowledgeRow & { key: KnowledgeFileKey };
  revision: number;
  savedPosition: SavedPosition | undefined;
  matchedPage?: number | null;
  onPosition(value: SavedPosition): void;
  onOpenSource(): void;
  messageVisible?: boolean;
  onClose(): void;
  onRemoved(): void;
}): JSX.Element {
  const keyToken = JSON.stringify(row.key);
  const [detail, setDetail] = useState<KnowledgeFileDetail | null | undefined>();
  const [phase, setPhase] = useState<KnowledgePdfState['phase']>('loading');
  const [busy, setBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [currentPage, setCurrentPage] = useState(matchedPage ?? 1);
  const [pageInspection, setPageInspection] = useState<PageInspection | null | undefined>();
  const [documentEvidence, setDocumentEvidence] = useState<FileEvidence | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const leaseRef = useRef<string | null>(null);
  const pollsRef = useRef(0);
  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  useSlackFileViews(
    row.source === 'slack' && row.key.kind === 'attachment' && detail
      ? [{ id: row.key.attachmentId, state: detail.state ?? '' }]
      : null,
    true,
  );

  useEffect(() => {
    pollsRef.current = 0;
  }, [keyToken]);

  useEffect(() => {
    if (!detail) return;
    let active = true;
    setPageInspection(undefined);
    setDocumentEvidence(null);
    void brief()
      .inspectFilePage(row.key, currentPage)
      .then((value) => {
        if (!active) return;
        setPageInspection(value);
        if (value?.evidence) setDocumentEvidence(value.evidence);
      })
      .catch(() => {
        if (active) setPageInspection(null);
      });
    return () => {
      active = false;
    };
  }, [keyToken, detail?.version, currentPage, revision]);

  useEffect(() => {
    let active = true;
    // The parent keys this viewer by file. Keep the verified host during same-file refreshes.
    void brief()
      .inspectKnowledgeFile(row.key)
      .then(
        (value) => {
          if (active) setDetail(value);
        },
        () => {
          if (active) setDetail(null);
        },
      );
    return () => {
      active = false;
    };
  }, [keyToken, revision, refresh]);

  useEffect(() => {
    if (!detail || !['pending', 'downloading', 'copying'].includes(detail.state ?? '') || pollsRef.current >= 30)
      return;
    const timer = window.setTimeout(() => {
      pollsRef.current += 1;
      setRefresh((value) => value + 1);
    }, 1_500);
    return () => window.clearTimeout(timer);
  }, [detail, keyToken]);

  const recordPosition = useCallback(
    (position: KnowledgePdfPosition | null, version: string) => {
      if (position) onPosition({ version, position });
    },
    [onPosition],
  );

  useEffect(() => {
    if (!detail?.pdf || !hostRef.current) return;
    const host = hostRef.current;
    let active = true;
    let frame = 0;
    let observer: ResizeObserver | null = null;
    let overlayObserver: MutationObserver | null = null;
    const leaseId = crypto.randomUUID();
    leaseRef.current = leaseId;
    setPhase('loading');
    const apply = (event: KnowledgePdfState & { leaseId: string }): void => {
      if (!active || event.leaseId !== leaseId) return;
      setPhase(event.phase);
      if (event.position?.page) setCurrentPage(event.position.page);
      recordPosition(event.position, detail.version);
    };
    const off = brief().onKnowledgeFilePreviewChanged(apply);
    const update = (): void => {
      const bounds = menuOpenRef.current || overlayOpen() ? null : boundsOf(host);
      void brief()
        .updateKnowledgeFilePreview(leaseId, bounds)
        .catch(() => undefined);
    };
    const start = (): void => {
      if (!active) return;
      const bounds = boundsOf(host);
      if (!bounds) {
        frame = requestAnimationFrame(start);
        return;
      }
      const position = matchedPage
        ? { page: matchedPage, scale: 'auto' as const, offset: 0 }
        : savedPosition?.version === detail.version
          ? savedPosition.position
          : null;
      void brief()
        .openKnowledgeFilePreview(row.key, bounds, position, leaseId)
        .then(
          (id) => {
            if (active && id === leaseId) update();
          },
          () => {
            if (active) setPhase('unavailable');
          },
        );
    };
    frame = requestAnimationFrame(start);
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(update);
      observer.observe(host);
    }
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    let lastOverlayOpen = overlayOpen();
    overlayObserver = new MutationObserver(() => {
      const next = overlayOpen();
      if (next === lastOverlayOpen) return;
      lastOverlayOpen = next;
      update();
    });
    overlayObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['role', 'hidden', 'style', 'aria-hidden', 'data-state'],
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      overlayObserver?.disconnect();
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      off();
      leaseRef.current = null;
      void brief()
        .closeKnowledgeFilePreview(leaseId)
        .then(
          (position) => recordPosition(position, detail.version),
          () => undefined,
        );
    };
  }, [keyToken, detail?.pdf, detail?.version]);

  useEffect(() => {
    if (!leaseRef.current) return;
    void brief()
      .updateKnowledgeFilePreview(
        leaseRef.current,
        menuOpen || overlayOpen() ? null : hostRef.current ? boundsOf(hostRef.current) : null,
      )
      .catch(() => undefined);
  }, [menuOpen]);

  const runAction = async (action: KnowledgeFileAction): Promise<void> => {
    if (busy) return;
    if (action === 'remove') {
      if (leaseRef.current)
        await brief()
          .updateKnowledgeFilePreview(leaseRef.current, null)
          .catch(() => undefined);
      if (!window.confirm(`Remove Brief's copy of ${row.title}?`)) {
        if (leaseRef.current && hostRef.current)
          void brief()
            .updateKnowledgeFilePreview(leaseRef.current, boundsOf(hostRef.current))
            .catch(() => undefined);
        return;
      }
    }
    setBusy(true);
    try {
      await brief().knowledgeFileAction(row.key, action);
      if (action === 'remove') onRemoved();
      else setRefresh((value) => value + 1);
    } catch {
      showToast({ message: 'Could not complete this file action.' });
    } finally {
      setBusy(false);
    }
  };
  const hideForMenu = (): void => {
    if (leaseRef.current)
      void brief()
        .updateKnowledgeFilePreview(leaseRef.current, null)
        .catch(() => undefined);
  };

  const actions = detail?.actions ?? [];
  const origin = detail?.origin;
  const size = detail?.row.sizeBytes ?? row.sizeBytes;
  const source = row.source === 'added' ? undefined : row.source;
  const sizeLabel = size != null ? `${Math.max(1, Math.ceil(size / 1024)).toLocaleString()} KB` : null;
  return (
    <ConversationReaderFrame
      title={row.title}
      attachmentSource={row.key.kind === 'attachment'}
      source={source}
      accountLabel={row.accountLabel ?? undefined}
      timestamp={row.timestamp}
      onClose={onClose}
      actions={
        <span className="knowledge-file-preview__actions">
          {actions.includes('open-pdf') ? (
            <Button size="compact" disabled={busy} onClick={() => void runAction('open-pdf')}>
              Open PDF
            </Button>
          ) : null}
          {actions.some((action) => action !== 'open-pdf' && action !== 'download') ? (
            <DropdownMenu onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <IconButton
                  variant="ghost"
                  size="compact"
                  label="File actions"
                  onPointerDown={hideForMenu}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') hideForMenu();
                  }}
                >
                  <Icon name="more_horiz" size={18} />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" aria-label="File actions">
                {actions
                  .filter((action) => action !== 'open-pdf' && action !== 'download')
                  .map((action) => (
                    <DropdownMenuItem key={action} disabled={busy} onSelect={() => void runAction(action)}>
                      {actionLabels[action]}
                    </DropdownMenuItem>
                  ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </span>
      }
    >
      <div
        className="knowledge-file-preview"
        data-testid="knowledge-file-preview"
        role="group"
        aria-label={`File preview: ${row.title}`}
      >
        <div className="knowledge-file-preview__origin" data-testid="knowledge-file-origin">
          {row.key.kind === 'attachment' && origin ? (
            <>
              <strong>{[origin.sender, row.detail, origin.subject, sizeLabel].filter(Boolean).join(' · ')}</strong>
              {!messageVisible && origin.excerpt ? (
                <p className="knowledge-file-preview__excerpt">{origin.excerpt}</p>
              ) : null}
              <InlineAction
                size="small"
                className="reader-source-link"
                aria-label="Open source message"
                onClick={onOpenSource}
              >
                Open source message
              </InlineAction>
            </>
          ) : row.key.kind === 'added' ? (
            <>
              <strong>Added to Brief</strong>
              {sizeLabel ? <span>{sizeLabel}</span> : null}
            </>
          ) : null}
        </div>
        {detail && (detail.pdf || row.fileType === 'image') ? (
          <FileSearchDetails
            inspection={pageInspection}
            document={documentEvidence}
            page={currentPage}
            pdf={!!detail.pdf}
          />
        ) : null}
        {detail === undefined ? (
          <div className="knowledge-file-preview__status" role="status">
            Checking file…
          </div>
        ) : null}
        {detail === null ? (
          <div className="knowledge-file-preview__status" role="alert">
            This file is no longer available here.
          </div>
        ) : null}
        {detail &&
        !detail.pdf &&
        row.key.kind === 'attachment' &&
        row.fileType === 'image' &&
        detail.row.accountId &&
        ['ready', 'downloaded', 'copied'].includes(detail.state ?? '') ? (
          <KnowledgeAttachmentImage keyValue={row.key} accountId={detail.row.accountId} state={detail.state ?? ''} />
        ) : detail &&
          !detail.pdf &&
          row.key.kind === 'added' &&
          row.fileType === 'image' &&
          detail.mime === 'image/png' &&
          detail.state === 'ready' ? (
          <KnowledgeAddedImage id={row.key.id} version={detail.version} name={row.title} />
        ) : detail && !detail.pdf ? (
          <div className="knowledge-file-preview__status" role="status">
            <Icon name="description" size={40} />
            <p>
              {detail.reason ??
                (detail.state === 'downloading' || detail.state === 'copying' || detail.state === 'pending'
                  ? 'Preparing file…'
                  : 'Preview is not available for this file.')}
            </p>
            {actions.includes('download') ? (
              <Button size="compact" disabled={busy} onClick={() => void runAction('download')}>
                Download
              </Button>
            ) : null}
            {detail.progress ? (
              <p>
                {detail.progress.total
                  ? `${Math.round((detail.progress.completed / detail.progress.total) * 100)}%`
                  : `${detail.progress.completed.toLocaleString()} bytes`}
              </p>
            ) : null}
          </div>
        ) : null}
        {detail?.pdf ? (
          <div ref={hostRef} className="knowledge-file-preview__host" data-testid="knowledge-pdf-host">
            {phase === 'loading' ? <p role="status">Loading PDF preview…</p> : null}
            {phase === 'unavailable' ? (
              <p role="alert">PDF preview is unavailable. You can open the file in a separate window.</p>
            ) : null}
          </div>
        ) : null}
      </div>
    </ConversationReaderFrame>
  );
}
