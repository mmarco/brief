import { MessageMediaStrip, type MessageMediaFile } from './MessageMediaStrip';
import { Button } from '../ui/button';
import { rendererRevealLabel } from '../../lib/platform';
import { brief } from '../../lib/brief.js';
import { Component, lazy, Suspense, useState, useEffect, useRef, type ReactNode, useMemo } from 'react';
import { useAttachmentActions } from './AttachmentActions';
import { useContentMedia } from '../../lib/useContentMedia';

const MediaGallery = lazy(() => import('./MediaGallery'));
/** Keep an unavailable local viewer chunk or library failure out of the text reader. */
export class MediaErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? (
      <p role="status">Media viewer unavailable. File details and Reveal remain below.</p>
    ) : (
      this.props.children
    );
  }
}
interface Props {
  onAttachment?: import('./DetailParts').OnAttachment | undefined;
  recordId: string;
  accountId: string | null;
  fileState: string;
  compact?: boolean;
  whatsapp?: boolean;
  selectedFileId?: string;
  onReveal?: ((id: string) => void) | undefined;
  /** Attachments the original email view already shows in place (native-email-rendering D12): not repeated here. */
  hiddenAttachmentIds?: readonly string[] | undefined;
}
/** Local files a viewer may hold: private copies, and Obsidian vault files read in place (D104). */
const LOCAL = ['copied', 'downloaded', 'available'];
/** Why an Obsidian embed is not shown, with the note's text still readable. */
const VAULT_STATE: Record<string, string> = {
  'note-removed': 'not shown: this note is no longer in the vault.',
  'vault-unavailable': 'not shown: the vault is not available to Brief right now.',
  disconnected: 'not shown: this vault is disconnected, and Brief keeps no copy of its files.',
  changed: 'changed since the last check; it shows again after the next check.',
  unreadable: 'not shown: Brief could not read this file.',
};
export function ContentMedia(props: Props): JSX.Element | null {
  return props.accountId ? <LocalContentMedia {...props} accountId={props.accountId} /> : null;
}
/** Histories acquire full media authority only after the user opens a visible preview. */
export function TimelineMedia({ files, ...props }: Props & { files: readonly MessageMediaFile[] }): JSX.Element {
  const [selected, setSelected] = useState<string | null>(null);
  return selected ? (
    <>
      <ContentMedia {...props} selectedFileId={selected} />
      <Button size="compact" variant="ghost" onClick={() => setSelected(null)}>
        Close preview
      </Button>
    </>
  ) : (
    <MessageMediaStrip
      accountId={props.accountId}
      onAttachment={props.onAttachment}
      recordId={props.recordId}
      whatsapp={props.whatsapp ?? false}
      files={files.filter((file) => /^(image|video|audio)\//.test(file.mimeType ?? ''))}
      onPreview={setSelected}
    />
  );
}
function LocalContentMedia({
  recordId,
  accountId,
  fileState,
  onReveal,
  onAttachment,
  hiddenAttachmentIds,
  compact,
  whatsapp,
  selectedFileId,
}: Props & { accountId: string }): JSX.Element | null {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<{ owner: string; message: string } | null>(null);
  const { manifest, loading, error } = useContentMedia(recordId, accountId, fileState);
  const matching =
    manifest?.recordId === recordId && manifest.accountId === accountId && !loading && !error ? manifest : null;
  const hidden = hiddenAttachmentIds?.join('\n') ?? '';
  const currentManifest = useMemo(
    () =>
      matching && hidden
        ? { ...matching, attachments: matching.attachments.filter((a) => !hidden.split('\n').includes(a.id)) }
        : matching,
    [matching, hidden],
  );
  const owner = JSON.stringify([recordId, accountId, currentManifest?.grantId, currentManifest?.revision]);
  const currentOwner = useRef(owner);
  const pdfRequest = useRef(0);
  currentOwner.current = owner;
  const openPdf = (file: { id: string; filename: string }): void => {
    if (!currentManifest || currentOwner.current !== owner) return;
    const ticket = ++pdfRequest.current;
    setPdfError(null);
    void brief()
      .openContentPdf(currentManifest.grantId, file.id)
      .then((opened) => {
        if (!opened && currentOwner.current === owner && pdfRequest.current === ticket)
          setPdfError({
            owner,
            message: `${file.filename}: PDF preview unavailable or exceeds the 256 MiB display limit. Use Reveal below.`,
          });
      })
      .catch(() => {
        if (currentOwner.current === owner && pdfRequest.current === ticket)
          setPdfError({ owner, message: `${file.filename}: PDF viewer unavailable. Use Reveal below.` });
      });
  };
  const attachmentOwner = useAttachmentActions();
  useEffect(() => {
    if (!currentManifest) return;
    const actions = new Map<string, () => void>();
    for (const file of currentManifest.attachments) {
      if (file.kind !== 'pdf' || file.preview !== 'unprepared') continue;
      actions.set(file.id, () => openPdf(file));
    }
    return attachmentOwner?.register(actions);
  }, [currentManifest, attachmentOwner?.register]);
  if (loading)
    return (
      <p className="muted" role="status">
        Preparing local media…
      </p>
    );
  if (error) return <p role="status">Media preview unavailable. File details and Reveal remain below.</p>;
  if (!currentManifest?.attachments.length) return null;
  const mediaFiles = currentManifest.attachments.filter(
    (file) => file.kind !== 'pdf' && (file.url || file.preview === 'unprepared'),
  );
  const chosen = mediaFiles.find((file) => file.id === (selectedFileId ?? expandedId));
  if (selectedFileId && !chosen) return null;
  const unsupported = currentManifest.attachments.filter(
    (a) => a.kind === 'unsupported' && a.preview !== 'unprepared' && LOCAL.includes(a.state),
  );
  return (
    <section className="content-media" aria-label="Local attachment media" data-testid="content-media">
      {compact && !chosen && mediaFiles.length > 0 ? (
        <MessageMediaStrip
          recordId={recordId}
          accountId={accountId}
          onAttachment={onAttachment}
          files={mediaFiles}
          onPreview={setExpandedId}
          whatsapp={whatsapp ?? false}
        />
      ) : null}
      {mediaFiles.length > 0 && (!compact || chosen) ? (
        <MediaErrorBoundary key={currentManifest.recordId}>
          <Suspense fallback={<p role="status">Loading media viewer…</p>}>
            <MediaGallery manifest={chosen ? { ...currentManifest, attachments: [chosen] } : currentManifest} />
            {compact && chosen && !selectedFileId ? (
              <Button variant="ghost" size="compact" onClick={() => setExpandedId(null)}>
                Close preview
              </Button>
            ) : null}
          </Suspense>
        </MediaErrorBoundary>
      ) : null}
      {currentManifest.attachments
        .filter((a) => a.kind === 'pdf' && a.preview === 'unprepared')
        .map((a) => (
          <p key={a.id} className="content-media__pdf-open">
            <Button variant="secondary" size="compact" type="button" onClick={() => openPdf(a)}>
              View PDF: {a.filename}
            </Button>
          </p>
        ))}
      {pdfError?.owner === owner ? <p role="status">{pdfError.message}</p> : null}
      {unsupported.map((a) =>
        onReveal ? (
          <p className="muted" key={a.id}>
            {a.filename}: this format cannot be displayed in Brief.{' '}
            <Button
              variant="secondary"
              type="button"
              onClick={() => onReveal(a.id)}
              data-testid={`reveal-embed-${a.filename}`}
            >
              {rendererRevealLabel()}
            </Button>
          </p>
        ) : (
          <p className="muted" key={a.id}>
            {a.filename}: this format cannot be displayed in Brief. Use {rendererRevealLabel()} below.
          </p>
        ),
      )}
      {currentManifest.attachments
        .filter((a) => a.kind !== 'unsupported' && !a.url && a.preview !== 'unprepared' && LOCAL.includes(a.state))
        .map((a) => (
          <p role="status" key={a.id}>
            {a.filename}: {a.message ?? 'local preview unavailable. File details and Reveal remain below.'}
          </p>
        ))}
      {currentManifest.attachments
        .filter((a) => VAULT_STATE[a.state])
        .map((a) => (
          <p role="status" key={a.id} data-testid={`embed-state-${a.filename}`}>
            {a.filename}: {VAULT_STATE[a.state]}
          </p>
        ))}
    </section>
  );
}
