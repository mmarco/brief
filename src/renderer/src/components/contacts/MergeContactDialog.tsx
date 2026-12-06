/**
 * Merge with…'s confirmation (complete-uat-ws04-contacts-groups D5, contact-consolidation "Merge
 * confirmation"): before anything is recorded it names both Contacts with their identity and item
 * counts and says which one keeps its ID and details, from the reader's `previewContactMerge`. Confirm
 * sends the merge with the preview's digest; main refuses a stale one (`merge-changed`) or a pair that is
 * one Contact already (`merge-same`) with nothing changed. A stale refusal names the Contact that changed
 * (read again to compare each side's revision), hides the old preview and offers Review again, which
 * reads the preview again; `merge-same` cannot change on review, so it offers Close.
 */
import { useEffect, useState } from 'react';
import { brief } from '../../lib/brief.js';
import {
  contactRefusalCode,
  contactRefusalSentence,
  mergeChangedSentence,
  type ContactRefusalCode,
} from '../../lib/contactRefusals.js';
import type { ContactMergePreview, ContactMergeSide } from '../../../../shared/web/types.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { PreviewedWriteFooter, usePreviewedContactWrite } from './previewedContactWrite.js';
import '../../styles/contact-management.css';

const counted = (n: number, one: string, many: string): string => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** One side's line under its name: "3 identities · 12 items". */
export function mergeSideFacts(side: ContactMergeSide): string {
  return `${counted(side.identityCount, 'identity', 'identities')} · ${counted(side.itemCount, 'item', 'items')}`;
}

/** Which Contact keeps its ID and details, in the user's words. */
export function survivorSentence(preview: ContactMergePreview): string {
  const survivor = preview.survivorId === preview.right.id ? preview.right : preview.left;
  return `Brief keeps ${survivor.displayName}'s ID and details; empty fields take the other's.`;
}

/** Refusals reviewing again cannot change: the two are one Contact already, or one no longer exists. */
const FINAL: readonly (ContactRefusalCode | null)[] = ['merge-same', 'contact-not-found'];

/**
 * The Contacts of `shown` that changed by `now`: a side whose resolved ID or identities moved. A side
 * that no longer reads as itself (merged away or deleted, null) keeps the name the confirmation showed.
 */
export function changedSides(
  shown: ContactMergePreview,
  now: { left: ContactMergeSide | null; right: ContactMergeSide | null },
): string[] {
  const moved = (was: ContactMergeSide, is: ContactMergeSide | null): boolean =>
    !is || is.id !== was.id || is.revision !== was.revision;
  return [
    ...(moved(shown.left, now.left) ? [shown.left.displayName] : []),
    ...(moved(shown.right, now.right) ? [shown.right.displayName] : []),
  ];
}

export function MergeContactDialog({
  contactId,
  otherId,
  busy = false,
  onClose,
  onMerged,
}: {
  /** The Contact whose page asked for the merge. */
  contactId: string;
  /** The Contact chosen in Merge with…; null keeps the dialog closed. */
  otherId: string | null;
  /** The page holds its corrections (a decision is pending): Merge waits. */
  busy?: boolean;
  onClose(): void;
  /** The merge was recorded: the regrouping is pending. */
  onMerged(otherId: string, result: { pending: true }): void;
}): JSX.Element {
  const open = otherId !== null;
  const [preview, setPreview] = useState<ContactMergePreview | null>(null);
  const [loadFailure, setLoadFailure] = useState<{ sentence: string; code: ContactRefusalCode | null } | null>(null);
  const [reads, setReads] = useState(0);
  useEffect(() => {
    setPreview(null);
    setLoadFailure(null);
    if (otherId === null) return;
    let live = true;
    brief()
      .previewContactMerge(contactId, otherId)
      .then(
        (value) => {
          if (live) setPreview(value);
        },
        (err: unknown) => {
          if (live)
            setLoadFailure({
              sentence: contactRefusalSentence(err) ?? 'Brief could not read these Contacts. Try again.',
              code: contactRefusalCode(err),
            });
        },
      );
    return () => {
      live = false;
    };
  }, [contactId, otherId, reads]);

  /** Name the Contact that changed: read the pair again, else each side on its own. */
  const describeRefusal = async (code: ContactRefusalCode): Promise<string | null> => {
    if (code !== 'merge-changed' || !preview || otherId === null) return null;
    const fresh = await brief()
      .previewContactMerge(contactId, otherId)
      .catch(() => null);
    if (fresh) return mergeChangedSentence(changedSides(preview, fresh));
    // The pair no longer previews (a side is gone or now one with the other): a side that no longer
    // opens as itself changed.
    const still = async (side: ContactMergeSide): Promise<ContactMergeSide | null> => {
      const now = await brief()
        .getContact(side.id)
        .catch(() => null);
      return now && now.id === side.id ? side : null;
    };
    const [left, right] = await Promise.all([still(preview.left), still(preview.right)]);
    return mergeChangedSentence(changedSides(preview, { left, right }));
  };

  const write = usePreviewedContactWrite({
    send: () => {
      if (!preview || otherId === null) return Promise.reject(new Error('merge-changed'));
      return brief().mergeContacts(contactId, otherId, preview.digest);
    },
    onDone: (result) => {
      if (otherId !== null) onMerged(otherId, result);
    },
    onReviewAgain: () => setReads((n) => n + 1),
    revision: preview?.digest ?? '',
    open,
    describeRefusal,
  });
  // A refused confirmation's preview is no longer the grouping as it is, so it is not shown as current.
  const current = preview && !write.refusal ? preview : null;
  const loadReviewable = !FINAL.includes(loadFailure?.code ?? null);
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className="brief-cm-dialog" role="alertdialog" data-testid="merge-contact-dialog">
        <div className="brief-cm-dialog__body">
          <div>
            <DialogTitle className="brief-cm-dialog__title">
              {current ? `Merge ${current.left.displayName} and ${current.right.displayName}?` : 'Merge Contacts?'}
            </DialogTitle>
            <DialogDescription className="brief-cm-dialog__lede">
              {current
                ? survivorSentence(current)
                : write.refusal || loadFailure
                  ? 'Nothing was merged.'
                  : 'Reading both Contacts…'}
            </DialogDescription>
          </div>
          {current ? (
            <div className="brief-cm-columns" data-testid="merge-contact-sides">
              {[current.left, current.right].map((side) => (
                <div key={side.id}>
                  <h3>{side.displayName}</h3>
                  <p>{mergeSideFacts(side)}</p>
                </div>
              ))}
            </div>
          ) : null}
          {preview ? (
            <PreviewedWriteFooter
              write={write}
              testId="merge-contact"
              confirmLabel="Merge"
              failurePrefix="Could not merge:"
              onCancel={onClose}
              disabled={busy}
              canReviewAgain={(code) => !FINAL.includes(code)}
            />
          ) : (
            <>
              {loadFailure ? (
                <p className="brief-cm-error" role="alert" data-testid="merge-contact-refusal">
                  {loadFailure.sentence}
                </p>
              ) : null}
              <div className="brief-cm-dialog__footer">
                <Button variant="secondary" onClick={onClose}>
                  {loadFailure && !loadReviewable ? 'Close' : 'Cancel'}
                </Button>
                {loadFailure && loadReviewable ? (
                  <Button data-testid="merge-contact-review" onClick={() => setReads((n) => n + 1)}>
                    Review again
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
