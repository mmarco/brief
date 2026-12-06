import { useEffect, useId, useRef, useState } from 'react';
import { brief } from '../../lib/brief';
import { ATTENTION_LABELS } from '../../../../shared/web/attention';
import type { ContactSummary } from '../../../../shared/web/types';
import type { NameLinkPreview } from '../../../../shared/web/contactRecognition';
import type { ReviewIdentity } from './ContactNameReview';
import { Button } from '../ui/button';
import '../../styles/contact-name-review.css';

export function ContactNameLinkReview({
  contactId,
  identity,
  onChanged,
  onCancel,
}: {
  contactId: string;
  identity: ReviewIdentity;
  onChanged(id: string): void;
  onCancel(): void;
}): JSX.Element {
  const id = useId(),
    generation = useRef(0),
    input = useRef<HTMLInputElement>(null),
    heading = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState(''),
    [rows, setRows] = useState<ContactSummary[]>([]),
    [preview, setPreview] = useState<NameLinkPreview | null>(null),
    [accepted, setAccepted] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    [sharedIdentity, setSharedIdentity] = useState(false),
    [loading, setLoading] = useState(false);
  useEffect(() => {
    setQuery('');
    setRows([]);
    setPreview(null);
    setAccepted(false);
    setPending(false);
    setError('');
    setSharedIdentity(false);
    input.current?.focus();
    return () => {
      generation.current++;
    };
  }, [contactId, identity.kind, identity.value]);
  useEffect(() => {
    const ticket = ++generation.current;
    setRows([]);
    setError('');
    setLoading(false);
    if (!query.trim()) return;
    setLoading(true);
    void brief()
      .listContactsPage({ limit: 20, filter: 'all', status: 'known', query })
      .then(
        (page) => {
          if (ticket === generation.current) {
            setRows(page.items.filter((row) => row.id !== contactId));
            setLoading(false);
          }
        },
        () => {
          if (ticket === generation.current) {
            setError('Could not find contacts. Change the search to retry.');
            setLoading(false);
          }
        },
      );
  }, [contactId, query]);
  const choose = async (targetId: string): Promise<void> => {
    const ticket = ++generation.current;
    setPending(true);
    setError('');
    setSharedIdentity(false);
    setAccepted(false);
    try {
      const value = await brief().previewContactNameLink(contactId, targetId, identity);
      if (ticket === generation.current) {
        setPreview(value);
      }
    } catch (cause) {
      if (ticket === generation.current) {
        const shared =
          cause instanceof Error &&
          (cause.message === 'shared-identity' || ('code' in cause && cause.code === 'shared-identity'));
        setSharedIdentity(shared);
        setError(
          shared
            ? 'This identity is shared with more than one contact. Manage its holders in Identities before linking it.'
            : 'Could not preview this link. Choose the contact again to retry.',
        );
      }
    } finally {
      if (ticket === generation.current) setPending(false);
    }
  };
  useEffect(() => {
    if (preview) heading.current?.focus();
  }, [preview]);
  const confirm = async (): Promise<void> => {
    if (!preview || pending || (preview.explicitPolicyConflict && !accepted)) return;
    const ticket = ++generation.current;
    setPending(true);
    setError('');
    try {
      const result = await brief().confirmContactNameLink(preview, accepted);
      if (ticket === generation.current) onChanged(result.contactId);
    } catch {
      if (ticket === generation.current) {
        setError('The contact or its attention rule changed. Preview the link again.');
        setPreview(null);
      }
    } finally {
      if (ticket === generation.current) setPending(false);
    }
  };
  return (
    <section
      className="brief-name-review"
      aria-labelledby={`${id}-title`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !pending) {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <h2 id={`${id}-title`} ref={heading} tabIndex={-1}>
        Link to an existing contact
      </h2>
      <p className="brief-cm-meta">{identity.value}</p>
      {preview ? (
        <>
          <p>
            Only <strong>{identity.value}</strong> will move. Other identities and records stay with their current
            holders.
          </p>
          <p>
            Before: <strong>{preview.fromName}</strong> · Needs attention:{' '}
            <strong>{ATTENTION_LABELS[preview.fromAttention.level]}</strong>
          </p>
          <p>
            After: <strong>{preview.targetName}</strong> · Needs attention:{' '}
            <strong>{ATTENTION_LABELS[preview.targetAttention.level]}</strong>
          </p>
          <p>Current evidence for this identity:</p>
          {preview.identityEvidence.length ? (
            <ul>
              {preview.identityEvidence.map((row) => (
                <li key={`${row.source}:${row.accountId}`}>
                  {row.source} · {row.account} · {row.records} {row.records === 1 ? 'record' : 'records'}
                  {row.cards ? ` · ${row.cards} ${row.cards === 1 ? 'card' : 'cards'}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p>No current source records or cards for this identity.</p>
          )}
          {preview.identityEvidenceTruncated ? <p>More source accounts are held; showing the first 20.</p> : null}
          {preview.explicitPolicyConflict ? (
            <label>
              <input
                type="checkbox"
                checked={accepted}
                disabled={pending}
                onChange={(event) => setAccepted(event.target.checked)}
              />{' '}
              Use this contact’s attention setting for this identity
            </label>
          ) : null}
          <div className="brief-name-review__actions">
            <Button disabled={pending || (preview.explicitPolicyConflict && !accepted)} onClick={() => void confirm()}>
              Confirm link
            </Button>
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setPreview(null);
                setAccepted(false);
              }}
            >
              Choose another contact
            </Button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor={`${id}-search`}>Find an existing contact</label>
          <input
            ref={input}
            id={`${id}-search`}
            type="search"
            value={query}
            maxLength={256}
            disabled={pending}
            onChange={(event) => setQuery(event.target.value)}
          />
          {loading ? <p role="status">Finding contacts…</p> : null}
          <ul className="brief-name-review__suggestions">
            {rows.map((row) => (
              <li key={row.id}>
                <Button variant="ghost" disabled={pending} onClick={() => void choose(row.id)}>
                  {row.displayName}
                </Button>
              </li>
            ))}
          </ul>
          {query.trim() && !loading && !rows.length && !error ? (
            <p>No known contacts match. Try another name or identifier.</p>
          ) : null}
        </>
      )}
      {error ? <p role="alert">{error}</p> : null}
      {sharedIdentity ? (
        <Button
          variant="ghost"
          onClick={() => {
            const row = [...document.querySelectorAll<HTMLElement>('[data-testid]')].find(
              (element) => element.getAttribute('data-testid') === `identity-${identity.kind}-${identity.value}`,
            );
            onCancel();
            row?.scrollIntoView?.({ block: 'center' });
            row?.querySelector<HTMLButtonElement>('button')?.focus();
          }}
        >
          Manage holders in Identities
        </Button>
      ) : null}
      <Button variant="ghost" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
    </section>
  );
}
