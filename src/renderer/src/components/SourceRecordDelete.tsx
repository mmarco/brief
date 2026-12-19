/**
 * Delete from Brief (retain-deleted-source-records, content-inspection "Explicit local record deletion is
 * understandable"): the one control every Content reader and Ask version viewer uses to remove an imported record's
 * retained content from Brief. Opening it reads the scope through the readonly preview (stored IDs only); confirming
 * sends only the record ID and the preview's token to main, whose one owner accepts it and tells every window to drop
 * the record's evidence. A record that changed since the preview asks for confirmation of the refreshed scope. Cancel
 * changes nothing and returns focus to the trigger. Nothing is ever deleted at the source.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { brief } from '../lib/brief.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import type { RecordDeletePreview, RecordPurgeJob, RecordPurgeProgress } from '../../../shared/web/sourceLifecycle.js';
import { Icon } from './ui/Icon';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Button, IconButton } from './ui/button.js';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from './contentSourceStyles.js';
import '../styles/source-record-delete.css';

const sourceLabel = (source: string): string =>
  (SOURCE_STYLES[source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label;
const plural = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** What the confirmation says, for one previewed scope. Pure, for tests. */
export function deleteConfirmationCopy(preview: RecordDeletePreview): { scope: string; stays: string[] } {
  const parts = [
    `all retained versions of this record (${plural(preview.versionCount, 'retained version')})`,
    preview.ownedFileCount ? `${plural(preview.ownedFileCount, 'file')} Brief copied` : null,
    `the Ask source evidence that came from it${preview.evidenceCount ? ` (${plural(preview.evidenceCount, 'saved evidence copy')})` : ''}`,
  ].filter((p): p is string => p !== null);
  const last = parts.pop()!;
  return {
    scope: `Brief removes ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`,
    stays: [
      `The original in ${sourceLabel(preview.source)} is unchanged; Brief never deletes at the source.`,
      'Saved questions and answers remain, including any quotations in them. Their citations will show Deleted from Brief.',
      'Text already sent to an Ask provider, and backups or exports outside Brief, are not recalled.',
    ],
  };
}

type Phase =
  | { kind: 'closed' }
  | { kind: 'loading' }
  | { kind: 'ready'; preview: RecordDeletePreview; refreshed: boolean }
  | { kind: 'gone' }
  | { kind: 'failed'; message: string };

/** Fixed user copy for a failure: never the raw IPC or Electron message. */
const PREVIEW_FAILED = 'Brief could not check what it holds for this record. Try again.';
const DELETE_FAILED = 'Brief could not delete this record. Nothing was removed. Try again.';

type DeleteProps = { recordId: string; title?: string | null | undefined; onAccepted?: (job: RecordPurgeJob) => void };
export function SourceRecordDelete(props: DeleteProps): JSX.Element {
  return <RecordMore key={props.recordId} {...props} />;
}
function RecordMore(props: DeleteProps) {
  const deletion = useRecordDelete(props);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton variant="ghost" label="Show more" data-testid="record-more" ref={deletion.triggerRef}>
            <Icon name="more_horiz" size={16} />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={deletion.onMenuClose}>
          {deletion.item}
        </DropdownMenuContent>
      </DropdownMenu>
      {deletion.dialog}
    </>
  );
}
export function useRecordDelete(
  { recordId, onAccepted, title }: DeleteProps,
  externalTrigger?: React.RefObject<HTMLButtonElement | null>,
) {
  const [phase, setPhase] = useState<Phase>({ kind: 'closed' });
  const [busy, setBusy] = useState(false);
  const ticket = useRef(0);
  const localTrigger = useRef<HTMLButtonElement>(null);
  const triggerRef = externalTrigger ?? localTrigger;
  const opening = useRef(false);
  useEffect(
    () => () => {
      ticket.current++;
    },
    [],
  );
  const load = useCallback(
    async (refreshed: boolean): Promise<void> => {
      const mine = ++ticket.current;
      if (!refreshed) setPhase({ kind: 'loading' });
      try {
        const preview = await brief().sourceRecordDeletePreview({ recordId });
        if (mine !== ticket.current) return;
        setPhase(preview ? { kind: 'ready', preview, refreshed } : { kind: 'gone' });
      } catch {
        if (mine === ticket.current) setPhase({ kind: 'failed', message: PREVIEW_FAILED });
      }
    },
    [recordId],
  );
  const confirm = async (preview: RecordDeletePreview): Promise<void> => {
    const mine = ticket.current;
    setBusy(true);
    try {
      const job = await brief().sourceRecordDelete({ recordId: preview.recordId, token: preview.token });
      if (mine !== ticket.current) return;
      ticket.current++;
      setPhase({ kind: 'closed' });
      onAccepted?.(job);
    } catch (error) {
      if (mine !== ticket.current) return;
      // The record changed after the preview (a new version, a copy landing, a source deletion): show the new scope.
      if (/stale-delete-preview/.test(errorText(error))) await load(true);
      else setPhase({ kind: 'failed', message: DELETE_FAILED });
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    ticket.current++;
    setPhase({ kind: 'closed' });
  };
  const dialog = (
    <RecordDeleteDialog
      phase={phase}
      busy={busy}
      title={title}
      triggerRef={triggerRef}
      confirm={confirm}
      load={load}
      close={close}
    />
  );
  const item = (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        style={{ color: 'var(--brief-brand-text)' }}
        data-testid="source-record-delete"
        onSelect={() => {
          opening.current = true;
          void load(false);
        }}
      >
        <Icon name="delete" size={16} />
        Delete from Brief
      </DropdownMenuItem>
    </>
  );
  const onMenuClose = (event: Event) => {
    if (opening.current) {
      opening.current = false;
      event.preventDefault();
    }
  };
  return { dialog, item, triggerRef: localTrigger, onMenuClose };
}

function RecordDeleteDialog({
  phase,
  busy,
  title,
  triggerRef,
  confirm,
  load,
  close,
}: {
  phase: Phase;
  busy: boolean;
  title: DeleteProps['title'];
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  confirm: (preview: RecordDeletePreview) => Promise<void>;
  load: (refreshed: boolean) => Promise<void>;
  close: () => void;
}) {
  const copy = phase.kind === 'ready' ? deleteConfirmationCopy(phase.preview) : null;
  const named = title?.trim();
  return (
    <Dialog
      open={phase.kind !== 'closed'}
      onOpenChange={(next) => {
        if (busy) return;
        if (next) void load(false);
        else {
          close();
        }
      }}
    >
      <DialogContent
        className="source-record-delete"
        role="alertdialog"
        data-testid="source-record-delete-dialog"
        onCloseAutoFocus={(event) => {
          // Cancel returns to the surviving trigger; after acceptance the host moves focus to its stable target.
          event.preventDefault();
          triggerRef.current?.focus({ preventScroll: true });
        }}
      >
        <DialogTitle className="source-record-delete__title">
          {named ? `Delete “${named}” from Brief?` : 'Delete this record from Brief?'}
        </DialogTitle>
        {phase.kind === 'ready' ? (
          <>
            <DialogDescription className="source-record-delete__identity" data-testid="source-record-delete-identity">
              {sourceLabel(phase.preview.source)}
              {phase.preview.accountLabel ? ` · ${phase.preview.accountLabel}` : ''}
            </DialogDescription>
            {phase.refreshed ? (
              <p role="alert" className="source-record-delete__notice">
                This record changed since you opened this. Review what Brief will remove now, then confirm again.
              </p>
            ) : null}
            <p className="source-record-delete__scope" data-testid="source-record-delete-scope">
              {copy!.scope}
            </p>
            <ul className="source-record-delete__stays">
              {copy!.stays.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </>
        ) : phase.kind === 'loading' ? (
          <DialogDescription role="status">Checking what Brief holds for this record…</DialogDescription>
        ) : phase.kind === 'gone' ? (
          <DialogDescription role="status">
            This record is no longer in Brief. Nothing is left to delete.
          </DialogDescription>
        ) : phase.kind === 'failed' ? (
          <DialogDescription role="alert">{phase.message}</DialogDescription>
        ) : null}
        <div className="source-record-delete__actions">
          <DialogClose asChild>
            <Button variant="secondary" disabled={busy}>
              Cancel
            </Button>
          </DialogClose>
          {phase.kind === 'ready' ? (
            <Button
              disabled={busy}
              data-testid="source-record-delete-confirm"
              onClick={() => void confirm(phase.preview)}
            >
              Delete from Brief
            </Button>
          ) : phase.kind === 'failed' ? (
            <Button variant="secondary" onClick={() => void load(false)}>
              Try again
            </Button>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** The cleanup's honest state, as one sentence. Pure, for tests. */
export function purgeProgressText(progress: RecordPurgeProgress): string {
  if (progress.status === 'complete')
    return 'Its retained versions, the files Brief copied and its Ask source evidence are gone from this Mac.';
  if (progress.status === 'failed')
    return 'Brief no longer shows or uses it, but removing its files from this Mac failed.';
  return 'Brief no longer shows or uses it; removing its retained content from this Mac is still in progress.';
}

/**
 * A record's Delete from Brief cleanup (content-free readback): pending, failed with Retry, or complete. Renders
 * nothing for a record Brief never deleted.
 */
export function SourceRecordPurgeStatus({
  recordId,
  fallback = null,
  heading = 2,
}: {
  recordId: string;
  /**
   * The "Deleted from Brief" heading's level: 1 when this is the page's own view (the Content page), 2 inside an
   * embedded host; false when the host already titles the view (`SourcePurgedView`).
   */
  heading?: 1 | 2 | false | undefined;
  /** Shown once the readback finds no Delete from Brief for this record. */
  fallback?: ReactNode;
}): JSX.Element | null {
  const [progress, setProgress] = useState<{ recordId: string; value: RecordPurgeProgress | null } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [retryFailed, setRetryFailed] = useState(false);
  const ticket = useRef(0);
  const read = useCallback(
    (lane: 'foreground' | 'background' = 'foreground') => {
      const mine = ++ticket.current;
      void Promise.resolve()
        .then(() => (lane === 'background' ? brief('background') : brief()).sourceRecordPurgeProgress({ recordId }))
        .then((value) => {
          if (mine === ticket.current) setProgress({ recordId, value });
        })
        .catch(() => {
          if (mine === ticket.current) setProgress((old) => old ?? { recordId, value: null });
        });
    },
    [recordId],
  );
  useEffect(() => {
    read();
    return () => {
      ticket.current++;
    };
  }, [read]);
  // The job announces its account when a run settles; any change is a cheap, content-free re-read.
  useSourceDataChanged(useCallback(() => read('background'), [read]));
  const loaded = progress?.recordId === recordId;
  const value = loaded ? progress.value : null;
  if (!value) return loaded ? <>{fallback}</> : null;
  const retry = async (): Promise<void> => {
    setRetrying(true);
    setRetryFailed(false);
    try {
      await brief().retrySourceRecordPurge({ jobId: value.jobId });
    } catch {
      setRetryFailed(true);
    } finally {
      setRetrying(false);
      read();
    }
  };
  return (
    <section
      className="source-record-purge"
      aria-label={heading ? undefined : 'Cleanup in Brief'}
      aria-labelledby={heading ? `purge-${recordId}` : undefined}
      data-testid="source-record-purge"
    >
      {heading === 1 ? (
        <h1 id={`purge-${recordId}`} tabIndex={-1} className="source-record-purge__title">
          Deleted from Brief
        </h1>
      ) : heading === 2 ? (
        <h2 id={`purge-${recordId}`} tabIndex={-1} className="source-record-purge__title">
          Deleted from Brief
        </h2>
      ) : null}
      <p
        role={value.status === 'failed' ? 'alert' : 'status'}
        data-testid="source-record-purge-status"
        data-status={value.status}
      >
        {purgeProgressText(value)}
      </p>
      {value.status === 'failed' ? (
        <p>
          <Button variant="secondary" size="compact" disabled={retrying} onClick={() => void retry()}>
            Retry cleanup
          </Button>
          {retryFailed ? <span role="alert"> Retry could not start. Try again.</span> : null}
        </p>
      ) : null}
    </section>
  );
}

/**
 * A host's view of a record the moment it is Deleted from Brief (its own Delete or one accepted in another window): the
 * "Deleted from Brief" heading renders synchronously with the purged state, and owns the focus move. The Delete control
 * that had focus is gone with the content (and the broadcast may arrive before the confirmation's reply), so when focus
 * was left on the page body or on a removed node, it lands on this heading. The cleanup readback follows beneath it.
 */
export function SourcePurgedView({
  recordId,
  level,
  children,
}: {
  recordId: string;
  /** 1 on a page whose own view this is; 2 inside an embedded host. */
  level: 1 | 2;
  /** What the host adds under the heading (a saved copy's identity, for example). */
  children?: ReactNode;
}): JSX.Element {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) headingRef.current?.focus({ preventScroll: true });
  }, [recordId]);
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <section className="source-record-purged" aria-labelledby={`purged-${recordId}`} data-testid="source-record-purged">
      <Heading id={`purged-${recordId}`} ref={headingRef} tabIndex={-1} className="source-record-purge__title">
        Deleted from Brief
      </Heading>
      {children}
      <SourceRecordPurgeStatus
        recordId={recordId}
        heading={false}
        fallback={<p className="source-record-purge__note">Its retained content is no longer in Brief.</p>}
      />
    </section>
  );
}
