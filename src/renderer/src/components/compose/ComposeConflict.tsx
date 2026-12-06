import { useState } from 'react';
import { Button } from '../ui/button';
import './emailCompose.css';

export interface ComposeConflictProps {
  kind: 'changed' | 'unknown';
  hasUnsavedChanges: boolean;
  onLoadProviderVersion: () => void;
  onKeepBriefSeparate: () => void;
  onCheckAgain: () => void;
  busy?: boolean;
}

/** Actions are delegated to main; this view never resolves or retries a mutation by itself. */
export function ComposeConflict({
  kind,
  hasUnsavedChanges,
  onLoadProviderVersion,
  onKeepBriefSeparate,
  onCheckAgain,
  busy = false,
}: ComposeConflictProps): JSX.Element {
  const [confirming, setConfirming] = useState(false);

  if (kind === 'unknown') {
    return (
      <section className="email-compose-conflict" role="status" aria-label="Outcome unknown">
        <h3>Outcome unknown</h3>
        <p>Brief could not confirm what happened. Check the provider again before deciding what to do.</p>
        <Button variant="secondary" disabled={busy} onClick={onCheckAgain}>
          Check again
        </Button>
      </section>
    );
  }

  return (
    <section className="email-compose-conflict" role="alert" aria-label="Draft changed outside Brief">
      <h3>Draft changed outside Brief</h3>
      <p>The provider version and your Brief version are both available. Choose which version to continue with.</p>
      {confirming ? (
        <div className="email-compose-conflict__confirm">
          <p>Loading the provider version will replace your Brief version. Continue?</p>
          <div className="email-compose-conflict__actions">
            <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={onLoadProviderVersion}>
              Replace my changes
            </Button>
          </div>
        </div>
      ) : (
        <div className="email-compose-conflict__actions">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => (hasUnsavedChanges ? setConfirming(true) : onLoadProviderVersion())}
          >
            Load provider version
          </Button>
          <Button disabled={busy} onClick={onKeepBriefSeparate}>
            Keep Brief as separate draft
          </Button>
        </div>
      )}
    </section>
  );
}
