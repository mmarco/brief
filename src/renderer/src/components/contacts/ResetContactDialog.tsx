/**
 * Reset details… (complete-uat-ws04-contacts-groups REV-25, contact-management "The user can reset an
 * imported Contact's details"): for a Contact Brief built from records. Before it acts the dialog lists,
 * from the Contact's current details, what Reset clears and what stays. The write carries the
 * Contact's detailsRevision; a refusal (the Contact changed, was merged away or is one the user
 * created) changes nothing, and the dialog says why in the refusal map's words with Review again,
 * which re-reads the Contact so the lists and the revision are current.
 */
import { brief } from '../../lib/brief.js';
import type { ContactDetail } from '../../../../shared/web/types.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.js';
import { PreviewedWriteFooter, userDetailLines, usePreviewedContactWrite } from './previewedContactWrite.js';
import '../../styles/contact-management.css';

/**
 * Reset makes the Contact Unknown again only when the user's name or approval is all that made it
 * known: its official name is the user's and no card of its own names it.
 */
function knownOnlyByUser(contact: ContactDetail): boolean {
  const status = contact.recognition?.status ?? contact.status;
  return status === 'known' && contact.recognition?.officialNameSource === 'user' && !contact.profile?.cardName;
}

/** What resetting clears and keeps, from the Contact's current details. Pure, for tests. */
export function resetCopy(
  contact: ContactDetail,
  attached: number,
): { lede: string; cleared: string[]; kept: string[] } {
  const first = contact.displayName.split(/\s+/)[0] ?? contact.displayName;
  const cleared = userDetailLines(contact, attached);
  const imported = (contact.groups ?? []).filter((g) => g.origin === 'imported');
  return {
    lede: `Brief built ${first} from your records, so the records stay. Reset takes back what you added and lets Brief group, name and prioritize ${first} by its own rules again.${knownOnlyByUser(contact) ? ` Only the name you gave or approved made ${first} known, so ${first} becomes Unknown again.` : ''}`,
    cleared: cleared.length ? cleared : ['Nothing you added; Brief regroups the identities'],
    kept: [
      `All ${contact.contentCount.toLocaleString()} ${contact.contentCount === 1 ? 'record' : 'records'}`,
      'Apple and Google cards, unchanged',
      ...(imported.length
        ? [`Imported ${imported.length === 1 ? 'group' : 'groups'}: ${imported.map((g) => g.name).join(', ')}`]
        : []),
      `Your earlier splits and merges, and whether ${first} is a person or a service`,
      contact.profile?.hidden ? 'Hidden from People' : 'Listed in People',
      ...(contact.favorite ? ['Favorite'] : []),
      'Name suggestions you dismissed',
      'Saved Ask chats that cite this Contact',
    ],
  };
}

export function ResetContactDialog({
  contact,
  attached,
  held,
  open,
  onOpenChange,
  onReset,
  onReviewAgain,
}: {
  contact: ContactDetail;
  /** Identities the user attached or shared on this Contact (from its composition). */
  attached: number;
  /** A Contact decision is in flight or pending: Reset waits for the regrouping, like the page's other corrections. */
  held: boolean;
  open: boolean;
  onOpenChange(open: boolean): void;
  onReset(result: { contactId: string; exists: boolean }): void;
  /** Re-read the Contact after a refusal, so the dialog previews its current details. */
  onReviewAgain(): void;
}): JSX.Element {
  const write = usePreviewedContactWrite({
    send: () => brief().resetContactDetails(contact.id, contact.detailsRevision),
    onDone: onReset,
    onReviewAgain,
    revision: contact.detailsRevision,
    open,
  });
  const copy = resetCopy(contact, attached);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="brief-cm-dialog" role="alertdialog" data-testid="reset-contact-dialog">
        <div className="brief-cm-dialog__body">
          <div>
            <DialogTitle className="brief-cm-dialog__title">Reset {contact.displayName}?</DialogTitle>
            <DialogDescription className="brief-cm-dialog__lede">{copy.lede}</DialogDescription>
          </div>
          <div className="brief-cm-columns">
            <div>
              <h3>Cleared</h3>
              <ul>
                {copy.cleared.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
            <div>
              <h3>Stays</h3>
              <ul>
                {copy.kept.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          </div>
          <PreviewedWriteFooter
            write={write}
            testId="reset-contact"
            confirmLabel="Reset details"
            failurePrefix="Could not reset:"
            disabled={held}
            onCancel={() => onOpenChange(false)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
