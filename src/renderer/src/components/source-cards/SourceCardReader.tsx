import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import '../../styles/card-drive-readers.css';
import { SourceRecordDelete } from '../SourceRecordDelete';

interface SourceCardReaderProps {
  source: 'apple-contacts' | 'google-contacts' | 'slack';
  title: string | null;
  accountLabel: string | null;
  contactId: string | null;
  children: ReactNode;
  importFields: Array<{ label: string; value: string }>;
  /** The card's stored record: offers Delete from Brief (its purged view is the page's, `SourcePurgedView`). */
  recordId?: string | undefined;
}

function initials(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  return words.length > 0
    ? `${words[0]?.[0] ?? ''}${words.length > 1 ? (words.at(-1)?.[0] ?? '') : ''}`.toLocaleUpperCase()
    : '';
}

/** Presentation for imported source cards; the pages own association and navigation state. */
export function SourceCardReader({
  source,
  title,
  accountLabel,
  contactId,
  children,
  importFields,
  recordId,
}: SourceCardReaderProps): JSX.Element {
  const sourceName =
    source === 'apple-contacts' ? 'Apple Contacts' : source === 'google-contacts' ? 'Google Contacts' : 'Slack';
  const displayTitle = title?.trim() || 'Unnamed card';
  const avatar = initials(title?.trim() || '');
  return (
    <section
      className="source-card-reader"
      aria-label={`${source === 'apple-contacts' ? 'Apple' : source === 'google-contacts' ? 'Google' : 'Slack'} card detail`}
    >
      <header className="source-card-reader__header">
        <h2>{displayTitle}</h2>
        <p>
          {sourceName}
          {accountLabel ? ` · ${accountLabel}` : ''}
        </p>
      </header>
      {recordId ? (
        // Removes Brief's imported copy of this card only; the card in Contacts is never changed.
        <div className="source-record-actions" role="group" aria-label="Record in Brief">
          <SourceRecordDelete recordId={recordId} title={title} onAccepted={() => undefined} />
        </div>
      ) : null}
      <div className="source-card-reader__identity">
        <div className="source-card-reader__avatar" data-testid="source-card-avatar" aria-hidden="true">
          {avatar || (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <circle cx="12" cy="8" r="3.5" />
              <path d="M4.5 20c.5-4 3-6 7.5-6s7 2 7.5 6" />
            </svg>
          )}
        </div>
        <div className="source-card-reader__summary">{children}</div>
      </div>
      {contactId ? (
        <Link className="source-card-reader__contact" to={`/contact/${encodeURIComponent(contactId)}`}>
          View Contact in Brief
        </Link>
      ) : null}
      <p className="source-card-reader__boundary">
        This source card is shown as imported. Brief keeps its own Contact separately.
      </p>
      <details className="source-card-reader__import">
        <summary>Import details</summary>
        {importFields.length > 0 ? (
          <dl>
            {importFields.map(({ label, value }, i) => (
              <div key={`${label}-${i}`}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p>No additional import details.</p>
        )}
      </details>
    </section>
  );
}
