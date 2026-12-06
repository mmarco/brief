import { Button } from '../ui/button';
import { useEffect, useRef, useState } from 'react';
import type { SlackSendAttempt } from '../../../../shared/web/slackSend';

export interface SlackResendPreview {
  body: string;
  revision: number;
  nativeConversationId: string;
  parentId: string | null;
  teamId: string;
  editVersion: number;
}

const label = (attempt: SlackSendAttempt): string => {
  switch (attempt.state) {
    case 'prepared':
      return 'Sending';
    case 'waiting':
      return 'Sending · Waiting for workspace';
    case 'dispatching':
      return 'Sending';
    case 'acknowledged':
      return attempt.published ? 'Sent' : 'Sent · Synchronizing history';
    case 'rejected':
      return 'Not sent';
    case 'uncertain':
      return 'Delivery uncertain';
  }
};

export function SlackSendStatus({
  attempts,
  draftId,
  draftRevision,
  draftVersion,
  resendableAttemptId = null,
  busy,
  onRetry,
  onCheck,
  onCancel,
  onPrepareResend,
  onResend,
}: {
  attempts: SlackSendAttempt[];
  draftId: string | null;
  draftRevision: number | null;
  draftVersion: number;
  resendableAttemptId?: string | null;
  busy: boolean;
  onRetry: (attemptId: string) => void;
  onCheck: (attemptId: string) => void;
  onCancel: (attemptId: string) => void;
  onPrepareResend: (attemptId: string) => Promise<SlackResendPreview | null>;
  onResend: (attemptId: string, preview: SlackResendPreview) => void;
}): JSX.Element | null {
  const [confirming, setConfirming] = useState<{ attemptId: string; preview: SlackResendPreview } | null>(null);
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [preparationError, setPreparationError] = useState('');
  const latestVersion = useRef(draftVersion);
  latestVersion.current = draftVersion;
  useEffect(() => {
    if (confirming && confirming.preview.editVersion !== draftVersion) {
      setConfirming(null);
      setRiskAccepted(false);
      setPreparationError('The draft changed. Review the current text before sending again.');
    }
  }, [confirming, draftVersion]);
  const prepare = async (attemptId: string): Promise<void> => {
    setPreparing(true);
    setPreparationError('');
    try {
      const preview = await onPrepareResend(attemptId);
      if (preview && preview.editVersion === latestVersion.current) {
        setConfirming({ attemptId, preview });
        setRiskAccepted(false);
      }
    } catch {
      setPreparationError('Could not save the current draft. Retry before sending again.');
    } finally {
      setPreparing(false);
    }
  };
  if (!attempts.length) return null;
  return (
    <section className="chat-send-status" aria-label="Slack delivery history">
      {preparationError && <p role="alert">{preparationError}</p>}
      {attempts.map((attempt) => (
        <div key={attempt.id} className="chat-send-status__attempt">
          <p role="status">
            <strong>{label(attempt)}</strong>
            {attempt.state === 'rejected' && attempt.error ? ` · ${attempt.error.replace(/[-_]/g, ' ')}` : ''}
          </p>
          {attempt.state === 'rejected' && (
            <Button
              variant="secondary"
              size="compact"
              type="button"
              disabled={busy}
              onClick={() => onRetry(attempt.id)}
            >
              Retry send
            </Button>
          )}
          {attempt.state === 'acknowledged' && !attempt.published && (
            <Button
              variant="secondary"
              size="compact"
              type="button"
              disabled={busy}
              onClick={() => onCheck(attempt.id)}
            >
              Sync sent message
            </Button>
          )}
          {attempt.state === 'uncertain' && (
            <>
              <Button
                variant="secondary"
                size="compact"
                type="button"
                disabled={busy}
                onClick={() => onCheck(attempt.id)}
              >
                Check delivery
              </Button>
              {(draftId === attempt.draftId || resendableAttemptId === attempt.id) && draftRevision !== null && (
                <Button
                  variant="secondary"
                  size="compact"
                  type="button"
                  disabled={busy || preparing}
                  onClick={() => {
                    void prepare(attempt.id);
                  }}
                >
                  Send again
                </Button>
              )}
            </>
          )}
          {(attempt.state === 'prepared' || attempt.state === 'waiting') && (
            <Button
              variant="secondary"
              size="compact"
              type="button"
              disabled={busy}
              onClick={() => onCancel(attempt.id)}
            >
              Cancel before send
            </Button>
          )}
          {confirming?.attemptId === attempt.id && (
            <div className="chat-send-status__risk" role="group" aria-label="Confirm duplicate risk">
              <p>Sending again can create a duplicate. Check delivery first if you are unsure.</p>
              <p>
                Workspace {confirming.preview.teamId} · Conversation {confirming.preview.nativeConversationId}
                {confirming.preview.parentId ? ' · Thread reply' : ''}
              </p>
              <pre>{confirming.preview.body}</pre>
              <label>
                <input
                  type="checkbox"
                  checked={riskAccepted}
                  onChange={(event) => setRiskAccepted(event.target.checked)}
                />
                I understand this may send a duplicate.
              </label>
              <Button
                variant="secondary"
                size="compact"
                type="button"
                disabled={!riskAccepted || busy}
                onClick={() => {
                  onResend(attempt.id, confirming.preview);
                  setConfirming(null);
                  setRiskAccepted(false);
                }}
              >
                Confirm send again
              </Button>
              <Button variant="secondary" size="compact" type="button" onClick={() => setConfirming(null)}>
                Keep checking
              </Button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
