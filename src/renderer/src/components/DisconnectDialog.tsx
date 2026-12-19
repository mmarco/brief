import { Button, InlineAction } from './ui/button.js';
/**
 * Disconnect for every source kind (RetentionSource = BrandSource): stopping a
 * source and deleting its imported data are separate choices. Each
 * Google account's Gmail, Google Calendar, Google Contacts and Google Drive share its
 * sign-in, so disconnecting any of them names that Google account and all
 * four sources, one deletion choice covers all four, and other Google
 * accounts keep importing (add-multiple-google-accounts). The deletion switch
 * starts off every time the dialog opens (the parent mounts a fresh dialog per
 * opening), so a destructive choice is never remembered.
 */
import { useEffect, useRef, useState } from 'react';
import type { BrandSource } from '../../../shared/web/sourceBrands.js';
import { assertNever } from '../../../shared/web/assertNever.js';
import {
  BROWSER_DISCONNECT_NOTE,
  BROWSER_SOURCE_PROVIDER,
  type BrowserProvider,
} from '../../../shared/web/browserSession.js';

export type RetentionChoice = 'keep' | 'delete';
export const SAVED_CHAT_NOTICE =
  'All retained source versions and Ask source evidence in this scope will be deleted. Saved questions and answers remain; citations will show Deleted from Brief.';

/** Every source kind disconnects through keep-or-delete retention (`MIGRATED_SOURCES` holds all of them). */
export type RetentionSource = BrandSource;
const GOOGLE_GROUP_LABEL = 'Gmail, Google Calendar, Google Contacts and Google Drive';

/**
 * A source on the browser session (add-browser-session-sources D11): Disconnect stops the account's sources and ends
 * nothing at the provider, which can still list Brief's session or linked device.
 */
function browserStop(source: RetentionSource, label: string, who: string, provider: BrowserProvider): string {
  const note = BROWSER_DISCONNECT_NOTE[provider].text;
  if (source === 'gmail' || source === 'google-calendar' || source === 'google-contacts')
    return `This Google account's ${GOOGLE_GROUP_LABEL} stop. Other Google accounts keep importing. ${note}`;
  return `Brief stops importing ${label}${who}. Other accounts keep importing. ${note}`;
}

/** The provider whose browser session the source uses; iMessage and Obsidian use none. */
export function browserProviderOf(source: RetentionSource): BrowserProvider | undefined {
  return BROWSER_SOURCE_PROVIDER[source];
}

/**
 * What each source says: the title, stopping, and what deletion removes. Pure, for tests. A browser-session source
 * says only the browser copy when it stops (D11); iMessage and Obsidian keep their own.
 */
export function disconnectDialogCopy(
  source: RetentionSource,
  label: string,
  mode: 'disconnect' | 'delete' = 'disconnect',
  account?: string,
): { title: string; stop: string; removes: string } {
  const copy = sourceDisconnectCopy(source, label, mode, account);
  const provider = browserProviderOf(source);
  const stop = provider ? browserStop(source, label, account ? ` for ${account}` : '', provider) : (copy.stop ?? '');
  return { title: copy.title, stop, removes: copy.removes };
}

function sourceDisconnectCopy(
  source: RetentionSource,
  label: string,
  mode: 'disconnect' | 'delete',
  account: string | undefined,
): { title: string; stop?: string; removes: string } {
  const who = account ? ` for ${account}` : '';
  switch (source) {
    case 'apple-calendar':
      // Each calendar account is its own connection: `account` names the one going.
      return {
        title: mode === 'delete' ? `Delete imported events${who}?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes this account's imported events from Brief.`,
      };
    case 'apple-mail':
    case 'apple-notes':
    case 'apple-contacts': {
      const item =
        source === 'apple-mail' ? 'mail and copied attachments' : source === 'apple-notes' ? 'notes' : 'cards';
      const original = source === 'apple-mail' ? 'Mail' : source === 'apple-notes' ? 'Notes' : 'Contacts';
      return {
        title: mode === 'delete' ? `Delete imported ${label}${who} data?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes imported ${item}${who} from Brief. Your originals in ${original} stay unchanged.`,
      };
    }
    case 'obsidian':
      // Each vault is its own account; neither choice touches the vault (obsidian-vaults spec).
      return {
        title: mode === 'delete' ? `Delete imported ${label} notes${who}?` : `Disconnect ${label}${who}?`,
        stop: `Brief stops reading ${account ?? 'this vault'}. No file in the vault is changed, moved or deleted, and other vaults keep importing.`,
        removes: `Deleting removes Brief's copy of this vault's notes. The vault itself stays exactly as it is.`,
      };
    case 'whatsapp':
      // Each number is its own linked device in the Brief-owned browser.
      return {
        title: mode === 'delete' ? `Delete imported ${label} messages${who}?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes this number's imported messages and downloaded media from Brief.`,
      };
    case 'slack':
      // Each workspace is its own sign-in in the Brief-owned browser.
      return {
        title: mode === 'delete' ? `Delete imported ${label} messages${who}?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes this workspace's imported messages and downloaded files from Brief.`,
      };
    case 'outlook-mail':
      // Each Microsoft account signs in on its own in the Brief-owned browser.
      return {
        title: mode === 'delete' ? `Delete imported ${label} data${who}?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes this account's imported messages and attachment copies from Brief.`,
      };
    case 'teams':
      // Teams of a Microsoft account is its own source account; Outlook Mail of that account stays.
      return {
        title: mode === 'delete' ? `Delete imported ${label} data${who}?` : `Disconnect ${label}${who}?`,
        removes: `Deleting removes this account's imported Teams messages from Brief. Its Outlook Mail stays.`,
      };
    case 'imessage':
      return {
        title: mode === 'delete' ? `Delete imported ${label} data?` : `Disconnect ${label}?`,
        stop: `Brief stops importing ${label}. Messages on this Mac are not changed, and Full Disk Access stays granted.`,
        removes: `Deleting removes the imported messages and attachment copies from Brief.`,
      };
    case 'gmail':
    case 'google-calendar':
    case 'google-drive':
    case 'google-contacts': {
      const whose = account ? `${account}'s` : `${label}'s`;
      if (mode === 'delete') {
        switch (source) {
          case 'gmail':
            return {
              title: `Delete imported ${label} data${who}?`,
              removes: `Deleting removes ${whose} imported Gmail messages and downloaded attachments from Brief. Its Google Calendar events, Google Contacts cards, Google Drive file details and other Google accounts' data stay.`,
            };
          case 'google-calendar':
            return {
              title: `Delete imported ${label} data${who}?`,
              removes: `Deleting removes ${whose} imported Google Calendar events from Brief. Its Gmail messages, Google Contacts cards, Google Drive file details and other Google accounts' data stay.`,
            };
          case 'google-drive':
            return {
              title: `Delete imported ${label} data${who}?`,
              removes: `Deleting removes ${whose} imported Google Drive file names and details from Brief. Its Gmail messages, Google Calendar events, Google Contacts cards and other Google accounts' data stay. Your files at Google are not changed.`,
            };
          case 'google-contacts':
            return {
              title: `Delete imported ${label} data${who}?`,
              removes: `Deleting removes ${whose} Google Contacts source cards from Brief. Its Gmail messages, Google Calendar events, Google Drive file details and other Google accounts' data stay. Your contacts at Google are not changed.`,
            };
          default:
            return assertNever(source);
        }
      }
      // One sign-in per Google account: disconnecting any of its sources disconnects all four, for that account only.
      return {
        title: `Disconnect ${GOOGLE_GROUP_LABEL}${who}?`,
        removes: `Deleting removes ${account ? `${account}'s` : 'the'} imported Gmail messages, downloaded attachments, Google Calendar events, Google Contacts cards and Google Drive file details from Brief.`,
      };
    }
    default:
      return assertNever(source);
  }
}

interface DisconnectDialogProps {
  source: RetentionSource;
  label: string;
  /** The account being disconnected: a Google account's address, an Apple account's name. */
  account?: string | undefined;
  /** 'disconnect' offers the switch; 'delete' deletes data a disconnected source kept. */
  mode: 'disconnect' | 'delete';
  /**
   * Opens the provider's own page where the user removes Brief's browser session or linked device (D11), outside
   * Brief (main's openExternal), never in the window.
   */
  onRevoke?: ((url: string) => void) | undefined;
  pending: boolean;
  onConfirm: (choice: RetentionChoice) => void;
  onCancel: () => void;
}

export function DisconnectDialog({
  source,
  label,
  account,
  mode,
  onRevoke,
  pending,
  onConfirm,
  onCancel,
}: DisconnectDialogProps): JSX.Element {
  const [deleteData, setDeleteData] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const copy = disconnectDialogCopy(source, label, mode, account);
  const provider = browserProviderOf(source);
  const providerPage = provider ? BROWSER_DISCONNECT_NOTE[provider] : null;
  const deleting = mode === 'delete' || deleteData;
  const chatSource = source === 'slack' || source === 'whatsapp' || source === 'imessage';
  // A destructive dialog focuses Cancel; Esc cancels unless a request is running.
  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !pending) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, pending]);
  const title = copy.title;
  const confirm = mode === 'delete' ? 'Delete imported data' : deleteData ? 'Disconnect and delete' : 'Disconnect';
  return (
    <div
      className="explainer-modal__backdrop"
      role="presentation"
      onClick={() => {
        if (!pending) onCancel();
      }}
      data-testid="disconnect-backdrop"
    >
      <div
        className="explainer-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="disconnect-title"
        onClick={(e) => e.stopPropagation()}
        data-testid={`disconnect-dialog-${source}`}
      >
        <h2 id="disconnect-title" className="explainer-modal__title">
          {title}
        </h2>
        {mode === 'disconnect' ? <p className="explainer-modal__body">{copy.stop}</p> : null}
        {mode === 'disconnect' && providerPage && onRevoke ? (
          <p className="explainer-modal__body">
            <InlineAction onClick={() => onRevoke(providerPage.url)} data-testid="browser-provider-page">
              {providerPage.link}
            </InlineAction>
          </p>
        ) : null}
        {mode === 'disconnect' ? (
          <label className="disconnect-dialog__switch">
            <input
              type="checkbox"
              role="switch"
              checked={deleteData}
              disabled={pending}
              onChange={(e) => setDeleteData(e.target.checked)}
              data-testid="delete-imported-data"
            />
            Delete imported data from Brief
          </label>
        ) : null}
        {deleting ? (
          <>
            <p className="explainer-modal__body">
              {copy.removes}
              {chatSource
                ? ' It also removes this account’s local drafts, staged files, followed discussions and conversation favorites. Contact and Search favorites stay.'
                : ''}
            </p>
            <p className="explainer-modal__body disconnect-dialog__notice" data-testid="saved-chat-notice">
              {SAVED_CHAT_NOTICE}
            </p>
          </>
        ) : (
          <p className="explainer-modal__body">
            Imported data stays in Brief and remains available in its source views.
            {chatSource ? ' Local drafts, staged files, followed discussions and conversation favorites stay too.' : ''}
          </p>
        )}
        <div className="explainer-modal__actions">
          <Button
            type="button"
            ref={cancelRef}
            onClick={onCancel}
            disabled={pending}
            variant="secondary"
            className="explainer-modal__secondary"
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => onConfirm(deleting ? 'delete' : 'keep')}
            disabled={pending}
            variant="default"
            className="explainer-modal__primary"
            data-testid="confirm-disconnect"
          >
            {pending ? 'Working…' : confirm}
          </Button>
        </div>
      </div>
    </div>
  );
}
