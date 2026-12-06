/**
 * Delete contact… (contact-management "The user can delete a Contact they created"): only for a
 * Contact the user created; one Brief built from records is reset or hidden instead
 * (ResetContactDialog). It says before it acts what goes and what stays: the Contact and every detail
 * the user set on it are removed, the identities it held go back to Brief's own rules and their
 * records stay. No source record, card, earlier split or merge, or saved Ask copy is touched. The
 * write carries the Contact's detailsRevision; main refuses it when the Contact changed since
 * (details-changed) or Brief built it (not-created), in the refusal map's words.
 */
import { brief } from '../../lib/brief.js';
import type { ContactDetail } from '../../../../shared/web/types.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.js';
import { PreviewedWriteFooter, userDetailLines, usePreviewedContactWrite } from './previewedContactWrite.js';
import '../../styles/contact-management.css';

/** What deleting a created Contact removes and keeps, in the user's words. Pure, for tests. */
export function deleteCopy(
  contact: ContactDetail,
  attached: number,
): { lede: string; removed: string[]; stays: string[] } {
  const first = contact.displayName.split(/\s+/)[0] ?? contact.displayName;
  const removed = userDetailLines(contact, attached);
  return {
    lede: `You created ${first} in Brief, so ${first} is removed completely. Any address or number you gave goes back to Brief's own grouping.`,
    removed: removed.length ? removed : ['This Contact'],
    stays: ['Every record from those addresses and numbers', 'Saved Ask chats that cite this Contact'],
  };
}

export function DeleteContactDialog({
  contact,
  attached,
  open,
  onOpenChange,
  onDeleted,
  onReviewAgain,
}: {
  contact: ContactDetail;
  /** Identities the user attached or shared on this Contact (from its composition). */
  attached: number;
  open: boolean;
  onOpenChange(open: boolean): void;
  onDeleted(result: { contactId: string; exists: boolean }): void;
  /** Re-read the Contact after a refusal, so the dialog previews its current details. */
  onReviewAgain(): void;
}): JSX.Element {
  const write = usePreviewedContactWrite({
    send: () => brief().deleteContact(contact.id, contact.detailsRevision),
    onDone: onDeleted,
    onReviewAgain,
    revision: contact.detailsRevision,
    open,
  });
  const copy = deleteCopy(contact, attached);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="brief-cm-dialog" role="alertdialog" data-testid="delete-contact-dialog">
        <div className="brief-cm-dialog__body">
          <div>
            <DialogTitle className="brief-cm-dialog__title">Delete {contact.displayName}?</DialogTitle>
            <DialogDescription className="brief-cm-dialog__lede">{copy.lede}</DialogDescription>
          </div>
          <div className="brief-cm-columns">
            <div>
              <h3>Removed</h3>
              <ul>
                {copy.removed.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>Stays</h3>
              <ul>
                {copy.stays.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          </div>
          <PreviewedWriteFooter
            write={write}
            testId="delete-contact"
            confirmLabel="Delete contact"
            failurePrefix="Could not delete:"
            onCancel={() => onOpenChange(false)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
