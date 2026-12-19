import { useCallback, useRef, useState } from 'react';
import type { PeopleReviewItem } from '../../../../shared/web/peopleReview.js';
import { brief } from '../../lib/brief.js';
import { Avatar } from '../Avatar.js';
import { Button } from '../ui/button.js';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels.js';
import { markContactDecisionPending } from '../../lib/pendingContactDecisions.js';
import { useSourceDataChanged } from '../../lib/useSourceDataChanged.js';

type Match = Extract<PeopleReviewItem, { kind: 'name-match' }>;

export function NameMatchCard({
  item,
  onDone,
  onSkip,
  onChanged,
}: {
  item: Match;
  onDone(message: string): void;
  onSkip(): void;
  onChanged(): void;
}): JSX.Element {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const waitingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = item.candidates.filter((entry) => selected.has(entry.contactId));
  const separate = item.candidates.filter((entry) => !selected.has(entry.contactId));
  const survivor = chosen[0];
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (waitingRef.current && change.accountId === 'contacts') {
          waitingRef.current = false;
          onDone(`${chosen.length} contacts merged.`);
        }
      },
      [chosen.length, onDone],
    ),
  );
  const act = async (action: 'merge' | 'dismiss'): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await brief().decideContactNameMatch({
        contactId: item.contactId,
        revision: item.revision,
        action,
        selected: action === 'merge' ? chosen.map((entry) => entry.contactId) : [],
      });
      if (!result.ok) {
        onChanged();
        return;
      }
      if (action === 'merge' && result.pending) {
        waitingRef.current = true;
        markContactDecisionPending(chosen.map((entry) => entry.contactId));
        setWaiting(true);
        return;
      }
      onDone(action === 'merge' ? 'Merge saved. People will regroup when it finishes.' : 'The contacts stay separate.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The decision could not be saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className="brief-name-match" data-testid="review-name-match" aria-label="Review similar contact names">
      <h2 className="brief-review__title">
        {preview ? `Merge these ${chosen.length} contacts?` : 'Which contacts are the same person?'}
      </h2>
      <p className="brief-review__sub">
        {preview
          ? 'Only the selected profiles will combine in Brief.'
          : 'These names are similar. Select only the contacts that belong together.'}
      </p>
      <div className="brief-name-match__rows">
        {item.candidates.map((entry) => {
          const checked = selected.has(entry.contactId);
          return (
            <label
              key={entry.contactId}
              className={`brief-name-match__row${checked && !preview ? ' brief-name-match__row--selected' : ''}`}
              data-preview={preview ? 'true' : undefined}
              data-testid="review-name-match-candidate"
              data-contact-id={entry.contactId}
            >
              {preview ? null : (
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={busy || waiting || (!checked && selected.size >= 50)}
                  onChange={() => {
                    setSelected((before) => {
                      const next = new Set(before);
                      if (next.has(entry.contactId)) next.delete(entry.contactId);
                      else next.add(entry.contactId);
                      return next;
                    });
                  }}
                />
              )}
              <Avatar name={entry.displayName} uri={null} nameKnown size="sm" round />
              <span className="brief-name-match__details">
                <strong>{entry.displayName}</strong>
                <span>{entry.identifier}</span>
                <span>
                  {CONTENT_SOURCE_LABELS[entry.source as keyof typeof CONTENT_SOURCE_LABELS] ?? entry.source} ·{' '}
                  {entry.itemCount.toLocaleString()} {entry.itemCount === 1 ? 'item' : 'items'}
                </span>
              </span>
              <span className="brief-name-match__reason">
                {preview
                  ? entry.contactId === survivor?.contactId
                    ? 'Keeps profile'
                    : checked
                      ? 'Joins profile'
                      : entry.reason
                  : entry.reason}
              </span>
            </label>
          );
        })}
      </div>
      {preview ? (
        <div className="brief-name-match__preview" data-testid="review-name-match-preview-details">
          <h3>What changes</h3>
          <p>
            {survivor?.displayName} keeps their name and saved details. Empty fields take values from the other selected
            contacts. Their local groups and histories combine.
          </p>
          {separate.length ? (
            <p>
              {separate.map((entry) => entry.displayName).join(' and ')} stay separate. Source cards stay unchanged.
            </p>
          ) : null}
        </div>
      ) : null}
      {waiting ? (
        <p role="status" className="brief-people__notice">
          Merge saved. People will regroup when it finishes.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="brief-people__notice">
          {error}
        </p>
      ) : null}
      <div className="brief-name-match__actions">
        {preview ? (
          <>
            <Button variant="secondary" size="compact" disabled={busy || waiting} onClick={() => setPreview(false)}>
              Back
            </Button>
            <Button
              size="compact"
              disabled={busy || waiting}
              data-testid="review-name-match-confirm"
              onClick={() => void act('merge')}
            >
              Merge {chosen.length} contacts
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="secondary"
              size="compact"
              disabled={busy || waiting}
              data-testid="review-name-match-dismiss"
              onClick={() => void act('dismiss')}
            >
              Keep all separate
            </Button>
            <Button
              variant="secondary"
              size="compact"
              disabled={busy || waiting}
              data-testid="review-name-match-skip"
              onClick={onSkip}
            >
              Skip for now
            </Button>
            <Button
              size="compact"
              disabled={busy || waiting || chosen.length < 2}
              data-testid="review-name-match-preview"
              onClick={() => setPreview(true)}
            >
              Review merge · {chosen.length}
            </Button>
            <span className="brief-name-match__hint">
              {chosen.length === 0
                ? 'Select at least 2 contacts'
                : chosen.length === 1
                  ? 'Select one more contact'
                  : chosen.length === 50
                    ? 'Maximum 50 contacts'
                    : ''}
            </span>
          </>
        )}
      </div>
      {!preview ? (
        <p className="brief-review__sub">Names alone never trigger a new merge. Existing merges stay in place.</p>
      ) : null}
    </article>
  );
}
