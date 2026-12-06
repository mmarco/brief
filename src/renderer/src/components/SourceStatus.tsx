/**
 * The one renderer owner of a source record's lifecycle presentation (retain-deleted-source-records): every list row,
 * reader, Search result, saved copy, citation and Ask activity says "Deleted at source" or "Deleted from Brief" through
 * these, never a second local mapping. A current record says nothing.
 */
import {
  SOURCE_LIFECYCLE_LABELS,
  type SourceLifecycleState,
  type SourceLifecycleStatus,
} from '../../../shared/web/sourceLifecycle.js';
import { formatRecordDate } from '../lib/listDate.js';
import '../styles/source-record-delete.css';

/** The exact user copy for each state. */
export const SOURCE_STATUS_LABELS: Readonly<Record<SourceLifecycleState, string | null>> = Object.freeze({
  current: null,
  ...SOURCE_LIFECYCLE_LABELS,
});

/** What the source reported, as a reader says it (the reason codes source owners record). */
const REASONS: Readonly<Record<string, string>> = Object.freeze({
  'source-deleted': 'The source reported it deleted',
  'absent-from-complete-snapshot': 'No longer in the source’s complete list',
  'missing-from-vault': 'No longer in the vault',
  'sender-deleted': 'Deleted by the sender for everyone',
  'deleted-for-me': 'Deleted for you only',
  deleted: 'Deleted in WhatsApp',
  'drive-access-lost': 'No longer shared with you',
});

type StatusLike = SourceLifecycleStatus | SourceLifecycleState | null | undefined;
const stateOf = (status: StatusLike): SourceLifecycleState =>
  !status ? 'current' : typeof status === 'string' ? status : status.state;

/** The label for a status, or null for a current record. */
export function sourceStatusLabel(status: StatusLike): string | null {
  return SOURCE_STATUS_LABELS[stateOf(status)];
}

/** A Deleted at source or Access lost record's reason and time, when the source reported them ("" when neither). */
export function sourceStatusDetail(status: SourceLifecycleStatus | null | undefined): string {
  if (!status || (status.state !== 'deleted-at-source' && status.state !== 'access-lost')) return '';
  const reason = status.reason ? (REASONS[status.reason] ?? null) : null;
  const at = status.sourceDeletedAt ?? status.observedAt;
  return [reason, at !== null ? formatRecordDate(at, false) : null].filter(Boolean).join(' · ');
}

/** A row's status fact, beside its other badges. Nothing for a current record. */
export function SourceStatusBadge({ status }: { status: StatusLike }): JSX.Element | null {
  const label = sourceStatusLabel(status);
  return label ? (
    <span className="search-row__badge source-status-badge" data-testid="source-status" data-state={stateOf(status)}>
      {label}
    </span>
  ) : null;
}

/**
 * A reader's status notice. Deleted at source keeps what Brief acquired before the deletion, labelled as historical;
 * Access lost (complete-uat-ws05-search-drive, REV-28) keeps what Brief read before the file stopped being shared,
 * for the answers that used it, but no new search or question uses it; Deleted from Brief has no source content left.
 */
export function SourceStatusNote({ status }: { status: StatusLike }): JSX.Element | null {
  const state = stateOf(status);
  const label = SOURCE_STATUS_LABELS[state];
  if (!label) return null;
  const detail = typeof status === 'object' && status ? sourceStatusDetail(status) : '';
  return (
    <p className="source-status-note" role="note" data-testid="source-status-note" data-state={state}>
      <strong>{label}</strong>
      {detail ? ` · ${detail}` : ''}
      {state === 'deleted-at-source'
        ? '. Brief keeps what it imported before the deletion; this is not the source’s current state.'
        : state === 'access-lost'
          ? '. Brief keeps what it read for the answers that used it; new searches and questions leave it out.'
          : '. Its retained content is no longer in Brief.'}
    </p>
  );
}
