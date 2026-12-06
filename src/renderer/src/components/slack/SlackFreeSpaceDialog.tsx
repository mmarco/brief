/**
 * Free up space for one Slack workspace (D120): the confirmation names the
 * size and the number of file copies, and nothing is deleted until the user
 * confirms. Messages and metadata stay; each file returns to on demand.
 */
import { Button } from '../ui/button.js';
import { useEffect, useRef } from 'react';
import { freeSpaceQuestion } from './SlackAccountRows.js';

export function SlackFreeSpaceDialog({
  workspace,
  reclaim,
  pending,
  onConfirm,
  onCancel,
}: {
  workspace: string;
  reclaim: { files: number; bytes: number };
  pending: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): JSX.Element {
  const cancelRef = useRef<HTMLButtonElement>(null);
  // Focus moves in once, on open; Settings re-renders this with a new onCancel on every status poll.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);
  const escape = useRef({ onCancel, pending });
  escape.current = { onCancel, pending };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !escape.current.pending) escape.current.onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div
      className="explainer-modal__backdrop"
      role="presentation"
      onClick={() => {
        if (!pending) onCancel();
      }}
      data-testid="slack-free-space-backdrop"
    >
      <div
        className="explainer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="slack-free-space-title"
        onClick={(e) => e.stopPropagation()}
        data-testid="slack-free-space-dialog"
      >
        <h2 id="slack-free-space-title" className="explainer-modal__title">
          Free up space?
        </h2>
        <p className="explainer-modal__body" data-testid="slack-free-space-question">
          {freeSpaceQuestion(reclaim, workspace)}
        </p>
        <p className="explainer-modal__body">
          Only copies of files whose messages are older than 3 months and that you have not opened in Brief for 30 days
          are deleted. Other workspaces and sources are not touched.
        </p>
        <div className="explainer-modal__actions">
          <Button
            type="button"
            ref={cancelRef}
            variant="secondary"
            className="explainer-modal__secondary"
            onClick={onCancel}
            disabled={pending}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="default"
            className="explainer-modal__primary"
            onClick={onConfirm}
            disabled={pending}
            data-testid="slack-free-space-confirm"
          >
            {pending ? 'Working…' : 'Delete copies'}
          </Button>
        </div>
      </div>
    </div>
  );
}
