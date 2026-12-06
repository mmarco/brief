/**
 * Allow star sync (message-stars "Star sync is allowed per account"; complete-uat-ws03-chat-threads-stars D7), opened
 * from a Not synced star whose reason is "Allow star sync in Gmail" or "Allow star sync in Outlook". Modeled on
 * ComposeGrantDialog: it names what the grant is for and offers one primary action, Allow star sync, which runs the
 * message's account's incremental provider consent (`allowStarSync`; Google's `gmail.modify`, Microsoft's
 * `Mail.ReadWrite`). A grant calls `onGranted` (the host then sends the star
 * once); a withheld, cancelled or busy consent is said and nothing is sent. Cancel and Escape call `onClose` and ask
 * the provider nothing. Read and compose grants are untouched by it (main's consent keeps every held grant).
 */
import { useEffect, useRef, useState } from 'react';
import { brief } from '../../lib/brief.js';
import { starSyncNotice } from '../../../../shared/web/messageStars';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import '../compose/MailComposer.css';

export function StarSyncGrantDialog({
  recordId,
  provider,
  onGranted,
  onClose,
}: {
  /** The starred message whose account is asked. */
  recordId: string;
  /** The provider's name in the copy: Gmail or Outlook. */
  provider: string;
  onGranted: () => void;
  onClose: () => void;
}): JSX.Element {
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');
  const allow = useRef<HTMLButtonElement>(null);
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
      const result = await brief().allowStarSync({ recordId });
      if (!live.current) return;
      granted = result.allowed;
      setNotice(starSyncNotice(result) ?? '');
    } catch {
      if (live.current) setNotice(starSyncNotice(null) ?? '');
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
          // The user's own click on the star's reason opened it.
          event.preventDefault();
          allow.current?.focus();
        }}
      >
        <DialogTitle className="mail-composer__prompt-title">Allow star sync</DialogTitle>
        <DialogDescription className="mail-composer__prompt-lede">
          Stars you set in Brief appear in {provider} once you allow it. Brief changes only the star of messages you
          star.
        </DialogDescription>
        {notice !== '' ? (
          <p className="mail-composer__grant-notice" role="status">
            {notice}
          </p>
        ) : null}
        <div className="mail-composer__prompt-actions">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button ref={allow} disabled={asking} onClick={() => void ask()}>
            Allow star sync
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
