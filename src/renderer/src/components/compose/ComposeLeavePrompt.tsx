/**
 * The question a composer's last changes could not be saved before leaving (add-gmail-compose, spec "Writing is held
 * as a Gmail draft"): Keep editing, or Leave anyway without them. Keep editing is the primary action and takes focus,
 * so Return never discards text. Used by the composer's own Close and by the app's navigation guard.
 */
import { useRef } from 'react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import './MailComposer.css';

export function ComposeLeavePrompt({
  open,
  onKeepEditing,
  onLeave,
}: {
  open: boolean;
  onKeepEditing: () => void;
  onLeave: () => void;
}): JSX.Element {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onKeepEditing();
      }}
    >
      <DialogContent
        role="alertdialog"
        className="mail-composer__leave"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          keep.current?.focus();
        }}
      >
        <DialogTitle className="mail-composer__leave-title">Your last changes are not saved</DialogTitle>
        <DialogDescription className="mail-composer__leave-lede">
          Brief keeps changes already saved locally on this Mac. The provider keeps its last confirmed draft version;
          recent unsaved edits may be lost if you leave.
        </DialogDescription>
        <div className="mail-composer__leave-actions">
          <Button variant="secondary" onClick={onLeave}>
            Leave anyway
          </Button>
          <Button ref={keep} onClick={onKeepEditing}>
            Keep editing
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
