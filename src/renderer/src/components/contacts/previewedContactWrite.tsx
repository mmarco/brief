/**
 * A previewed Contact write (complete-uat-ws04-contacts-groups D3/D4): a dialog shows the Contact as it
 * is, and the write carries the state it showed. Main refuses a stale or wrong write with a code; the
 * dialog then shows the refusal map's sentence and Review again, which re-reads the Contact so the
 * preview is current, in place of the confirm button. Any other failure keeps the dialog's own wording.
 * Reset details… and Delete contact… use it; later previewed writes (the merge confirmation, the
 * Identities page's Change…) reuse it.
 */
import { useEffect, useState } from 'react';
import type { ContactDetail } from '../../../../shared/web/types.js';
import { ATTENTION_LABELS } from '../../../../shared/web/attention.js';
import { contactRefusalCode, contactRefusalSentence, type ContactRefusalCode } from '../../lib/contactRefusals.js';
import { Button } from '../ui/button.js';

/**
 * The details the user set on a Contact, in the user's words: what Reset clears and Delete removes.
 * Imported Group memberships are the source's, so they are not among them.
 */
export function userDetailLines(contact: ContactDetail, attached: number): string[] {
  const localGroups = (contact.groups ?? []).filter((g) => g.origin !== 'imported');
  return [
    ...(contact.profile?.name ? [`The name you gave: “${contact.profile.name}”`] : []),
    ...(contact.relationship ? [`Relationship: ${contact.relationship.toLowerCase()}`] : []),
    ...(localGroups.length ? [`Groups: ${localGroups.map((g) => g.name).join(', ')}`] : []),
    ...(attached ? [`${attached} ${attached === 1 ? 'identity' : 'identities'} you attached or shared`] : []),
    ...(contact.attention?.explicit ? [`Your attention choice: ${ATTENTION_LABELS[contact.attention.level]}`] : []),
  ];
}

export interface PreviewedContactWrite {
  /** The refusal map's sentence for the last refused write (or the surface's own, `describeRefusal`). */
  refusal: string | null;
  /** That refusal's code. */
  refusalCode: ContactRefusalCode | null;
  /** Any other failure's message. */
  error: string | null;
  busy: boolean;
  /** Send the write with the previewed state. */
  run(): void;
  /** Leave the refusal and re-read the Contact. */
  reviewAgain(): void;
}

/**
 * The state of one previewed write. `revision` is the previewed state: a new one (or the dialog opened
 * again) starts without the old refusal.
 */
export function usePreviewedContactWrite<T>({
  send,
  onDone,
  onReviewAgain,
  revision,
  open,
  describeRefusal,
}: {
  send(): Promise<T>;
  onDone(result: T): void;
  onReviewAgain(): void;
  revision: string;
  open: boolean;
  /**
   * A surface's own words for a refusal, when the map's sentence says less than it can (the merge
   * confirmation names the Contact that changed); null keeps the map's sentence.
   */
  describeRefusal?: ((code: ContactRefusalCode) => Promise<string | null>) | undefined;
}): PreviewedContactWrite {
  const [refusal, setRefusal] = useState<string | null>(null);
  const [refusalCode, setRefusalCode] = useState<ContactRefusalCode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setRefusal(null);
    setRefusalCode(null);
    setError(null);
  }, [revision, open]);
  return {
    refusal,
    refusalCode,
    error,
    busy,
    run: () => {
      setBusy(true);
      setError(null);
      send()
        .then(onDone, async (err: unknown) => {
          const code = contactRefusalCode(err);
          if (!code) {
            setError(err instanceof Error ? err.message : String(err));
            return;
          }
          const own = describeRefusal ? await describeRefusal(code).catch(() => null) : null;
          setRefusalCode(code);
          setRefusal(own ?? contactRefusalSentence(err));
        })
        .finally(() => setBusy(false));
    },
    reviewAgain: () => {
      setRefusal(null);
      setRefusalCode(null);
      onReviewAgain();
    },
  };
}

/**
 * The refusal or failure line and the footer of a previewed write's dialog. `testId` prefixes
 * `-confirm`, `-refusal` and `-review`.
 */
export function PreviewedWriteFooter({
  write,
  testId,
  confirmLabel,
  failurePrefix,
  onCancel,
  disabled = false,
  canReviewAgain = () => true,
}: {
  write: PreviewedContactWrite;
  testId: string;
  confirmLabel: string;
  /** Leads a failure that is not a refusal, as in "Could not reset:". */
  failurePrefix: string;
  onCancel(): void;
  /** Hold the confirm button, as while the page's corrections are held. */
  disabled?: boolean;
  /** Whether reviewing again can change a refusal; when not, Close is the only way on. */
  canReviewAgain?: (code: ContactRefusalCode | null) => boolean;
}): JSX.Element {
  const reviewable = canReviewAgain(write.refusalCode);
  return (
    <>
      {write.refusal ? (
        <p className="brief-cm-error" role="alert" data-testid={`${testId}-refusal`}>
          {write.refusal}
        </p>
      ) : write.error ? (
        <p className="brief-cm-error" role="alert">
          {failurePrefix} {write.error}
        </p>
      ) : null}
      <div className="brief-cm-dialog__footer">
        <Button variant="secondary" onClick={onCancel}>
          {write.refusal && !reviewable ? 'Close' : 'Cancel'}
        </Button>
        {write.refusal ? (
          reviewable ? (
            <Button data-testid={`${testId}-review`} onClick={write.reviewAgain}>
              Review again
            </Button>
          ) : null
        ) : (
          <Button disabled={write.busy || disabled} data-testid={`${testId}-confirm`} onClick={write.run}>
            {confirmLabel}
          </Button>
        )}
      </div>
    </>
  );
}
