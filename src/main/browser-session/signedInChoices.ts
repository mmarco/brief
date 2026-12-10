/**
 * The signed-in sessions that a Connect found and did not bind (add-browser-session-sources D3). A Connect that ends
 * with `several-signed-in` (2 or more unconnected sessions from before the window, none new) binds none: Brief does not
 * choose. Exactly 1 such session binds at the Connect (owner decision of 2026-12-08). Settings lists these sessions by
 * their labels, and the user connects 1 of them or all of them (Connect with `chooseSignedIn`, which opens no window),
 * or closes the list.
 *
 * Main keeps them in memory only: the label and the account key that the identity read gave. A bound session, an
 * already connected one and a closed list leave it. Every provider has this choice: a Slack workspace, a WhatsApp number
 * or an Apple Account from before the window is offered too, so it is not stranded (real app re-run 2026-12-07).
 */
import type { BrowserProvider, BrowserSignedInChoice } from '../../shared/web/browserSession';
import type { BrowserSignInResult } from './signIn';

/** The source whose Connect binds a chosen session of each provider that has the choice. */
const CHOICE_SOURCE: Partial<Record<BrowserProvider, string>> = {
  google: 'gmail',
  microsoft: 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  apple: 'apple-mail',
};

export interface SignedInChoices {
  /** Records the result of a sign-in or a choice of `provider`. */
  record(provider: BrowserProvider, result: BrowserSignInResult): void;
  list(): BrowserSignedInChoice[];
  /** Not now: forgets the sessions of `provider`. */
  dismiss(provider: BrowserProvider): void;
}

export function createSignedInChoices(): SignedInChoices {
  const offered = new Map<BrowserProvider, Array<{ accountKey: string; label: string }>>();
  return {
    record(provider, result) {
      if (!CHOICE_SOURCE[provider]) return;
      if (result.kind === 'several-signed-in') {
        offered.set(
          provider,
          result.identities.map((identity) => ({ accountKey: identity.accountKey, label: identity.label })),
        );
        return;
      }
      if (result.kind !== 'signed-in' && result.kind !== 'already-connected') return;
      const left = (offered.get(provider) ?? []).filter((each) => each.accountKey !== result.identity.accountKey);
      if (left.length > 0) offered.set(provider, left);
      else offered.delete(provider);
    },
    list() {
      return [...offered].map(([provider, accounts]) => ({
        provider,
        source: CHOICE_SOURCE[provider]!,
        accounts: [...accounts],
      }));
    },
    dismiss(provider) {
      offered.delete(provider);
    },
  };
}
