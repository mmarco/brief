/**
 * The choice of signed-in sessions (add-browser-session-sources D3). A Connect that found several signed-in accounts
 * of a provider that are not connected binds none: Brief does not choose. Settings lists them by their labels, and the
 * user connects 1 of them or all of them, which opens no window, or closes the list with Not now.
 */
import { Button } from '../ui/button.js';
import {
  BROWSER_SIGNED_IN_CHOICE_LINE,
  type BrowserProvider,
  type BrowserSignedInChoice,
} from '../../../../shared/web/browserSession.js';

export interface SignedInChooserProps {
  choice: BrowserSignedInChoice | null;
  /** Connects the chosen accounts, one after the other, through the Connect of `source`. */
  onConnect(source: string, accountKeys: readonly string[]): void;
  onDismiss(provider: BrowserProvider): void;
  /** A Connect runs: the buttons wait. */
  busy?: boolean;
}

export function SignedInChooser({
  choice,
  onConnect,
  onDismiss,
  busy = false,
}: SignedInChooserProps): JSX.Element | null {
  if (!choice || choice.accounts.length === 0) return null;
  const { provider, source, accounts } = choice;
  return (
    <section className="settings-notes" aria-label="Signed-in accounts" data-testid={`signed-in-choice-${provider}`}>
      <p className="settings-note">{BROWSER_SIGNED_IN_CHOICE_LINE}</p>
      <ul className="settings-notes">
        {accounts.map((account) => (
          <li key={account.accountKey} className="settings-note">
            <span>{account.label}</span>
            <Button
              type="button"
              size="compact"
              variant="secondary"
              disabled={busy}
              onClick={() => onConnect(source, [account.accountKey])}
              data-testid={`signed-in-choice-connect-${account.accountKey}`}
            >
              Connect
            </Button>
          </li>
        ))}
      </ul>
      <div className="explainer-modal__actions">
        {accounts.length > 1 ? (
          <Button
            type="button"
            size="compact"
            variant="secondary"
            disabled={busy}
            onClick={() =>
              onConnect(
                source,
                accounts.map((account) => account.accountKey),
              )
            }
            data-testid={`signed-in-choice-connect-all-${provider}`}
          >
            Connect all
          </Button>
        ) : null}
        <Button
          type="button"
          size="compact"
          variant="secondary"
          disabled={busy}
          onClick={() => onDismiss(provider)}
          data-testid={`signed-in-choice-dismiss-${provider}`}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}
