/**
 * The compose-grant dialog (add-gmail-compose, spec "Sending needs the account's compose grant"): a Gmail account whose
 * Google credential lacks `gmail.compose` cannot open a composer, save or send. The dialog names the account and offers
 * one primary action, Enable sending, which runs Google's consent for that account (`enableGmailSending`). A grant
 * calls `onGranted` and the composer continues; a withheld or cancelled consent says sending is not allowed, and a
 * Google sign-in already in progress is said so (R35: nothing was asked), both leaving Enable sending to try again.
 * Cancel and Escape call `onClose` and ask Google nothing.
 *
 * R57: Enable sending takes focus only when the user's own action asked for the grant (`byUser`); a dialog that opened
 * by itself (an autosave refused, a composer reopened without focus) focuses Cancel, so a keystroke meant for the
 * message cannot start Google's consent. Closing it hands focus back through `onReturnFocus`. The account is named by
 * its address. The notice words are `enableSendingNotice`'s, shared with Settings (R64).
 */
import { useEffect, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import { enableSendingNotice } from '../../../../shared/web/emailCompose';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import './MailComposer.css';

export function ComposeGrantDialog({
  accountId,
  address,
  onGranted,
  onClose,
  byUser,
  onReturnFocus,
}: {
  accountId: string;
  /** The account's address (for Gmail its Google account key), never a custom label. */
  address: string;
  onGranted: () => void;
  onClose: () => void;
  /** The user's own action asked for the grant: Enable sending takes focus; otherwise Cancel does. */
  byUser: boolean;
  /** Where focus goes once the dialog closes (the composer's message); Radix's own return otherwise. */
  onReturnFocus?: (() => void) | undefined;
}): JSX.Element {
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');
  const enable = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const ask = async (): Promise<void> => {
    if (asking) return;
    setAsking(true);
    setNotice('');
    let granted = false;
    try {
      const result = await brief().enableMailSending(accountId);
      if (!live.current) return;
      granted = result.allowed;
      setNotice(enableSendingNotice(result, address) ?? '');
    } catch {
      if (live.current) setNotice(enableSendingNotice(null, address) ?? '');
    } finally {
      if (live.current) setAsking(false);
    }
    if (granted) onGranted();
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (byUser ? enable : cancel).current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!onReturnFocus) return;
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogTitle className="mail-composer__prompt-title">Enable sending</DialogTitle>
        <DialogDescription className="mail-composer__prompt-lede">
          Sending from Brief needs permission for {address}.
        </DialogDescription>
        {notice !== '' ? (
          <p className="mail-composer__grant-notice" role="status">
            {notice}
          </p>
        ) : null}
        <div className="mail-composer__prompt-actions">
          <Button ref={cancel} variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button ref={enable} disabled={asking} onClick={() => void ask()}>
            Enable sending
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
