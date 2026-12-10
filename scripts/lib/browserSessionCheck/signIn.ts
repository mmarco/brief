/**
 * The owner's sign-in session of the real-account check runner (add-browser-session-sources task 12.3, D3, D10, D17).
 * It opens 1 visible Chrome window with 1 tab for each requested account through `BrowserVisibility.open`, each tab on
 * its provider's own sign-in page. The visible Chrome has no DevTools endpoint: Brief types nothing, reads nothing and
 * cannot see the window. The owner signs in in each tab and then closes the window (quits that Chrome).
 *
 * Chrome then starts hidden again. The runner reads the signed-in identities of each provider in a hidden page
 * (`readSignedInIdentities`), before the window opened and after it closed, and reports counts only: for each
 * provider, the accounts that are signed in now (up to the requested count), the new ones, and the ones still needed.
 * It also counts the pages that the hidden start left open: the expected count is 0 (D4).
 *
 * Apple (`apple:1`): 1 tab on `https://www.icloud.com/`, for the 1 Apple Account that the profile holds (D2, D12: 1
 * connection for Mail, Contacts, Calendar and Notes). Its identity comes from the iCloud app's session check
 * (`readSignedInIdentity`).
 */
import type { BrowserSession } from '../../../src/main/browser-session/index';
import { readIdentitiesHidden, signInUrl } from '../../../src/main/browser-session/signIn';
import { newIdentities } from '../../../src/main/browser-session/signedInIdentities';
import type { SignedInIdentity } from '../../../src/main/browser-session/identity';
import type { AttachedBrowser } from '../../../src/shared/node/browser-session/attach';
import type { CheckProvider } from './sources';

export interface SignInRequest {
  provider: CheckProvider;
  count: number;
}

export interface SignInSessionOptions {
  /** How long one identity read of a loaded app page waits. */
  probeTimeoutMs?: number;
  /** Tests play the owner here: called once the window shows, with its count of tabs. */
  onOpen?(window: { tabs: number }): void | Promise<void>;
}

type Identities = Map<CheckProvider, SignedInIdentity[]>;

/** Runs the sign-in session and returns its counts. Numbers only. */
export async function runSignInSession(
  session: Pick<BrowserSession, 'visibility' | 'origins' | 'runtime'>,
  requests: readonly SignInRequest[],
  attachPages: (endpoint: string) => Promise<number>,
  o: SignInSessionOptions = {},
): Promise<Record<string, number>> {
  const urls = requests.flatMap((request) =>
    Array.from({ length: request.count }, () =>
      signInUrl({ provider: request.provider, mode: 'connect' }, session.origins(request.provider)),
    ),
  );
  const readAll = async (browser: AttachedBrowser): Promise<Identities> => {
    const found: Identities = new Map();
    for (const { provider } of requests)
      found.set(
        provider,
        await readIdentitiesHidden(browser, provider, session.origins(provider), {
          ...(o.probeTimeoutMs !== undefined ? { probeTimeoutMs: o.probeTimeoutMs } : {}),
        }),
      );
    return found;
  };
  let opened: Promise<void> = Promise.resolve();
  const shown = await session.visibility.open<Identities, { before: Identities; after: Identities }>({
    urls,
    before: readAll,
    shown: () => void (opened = Promise.resolve(o.onOpen?.({ tabs: urls.length }))),
    after: async (browser, { before }) => ({ before: before ?? new Map(), after: await readAll(browser) }),
  });
  await opened;
  if ('kind' in shown) throw new Error('a visible session is already open');

  // The visible session started Chrome hidden again before it returned.
  const endpoint = session.runtime.endpoint();
  const restored = endpoint ? await attachPages(endpoint) : 0;

  const counts: Record<string, number> = { tabs: urls.length, restored_pages: restored };
  let signedIn = 0;
  let added = 0;
  for (const { provider, count } of requests) {
    const after = shown.after.get(provider) ?? [];
    const fresh = newIdentities(shown.before.get(provider) ?? [], after).length;
    const now = Math.min(count, after.length);
    counts[`${provider}_tabs`] = count;
    counts[`${provider}_signed_in`] = now;
    counts[`${provider}_new`] = fresh;
    counts[`${provider}_still_needed`] = count - now;
    signedIn += now;
    added += fresh;
  }
  counts.signed_in = signedIn;
  counts.new = added;
  counts.still_needed = urls.length - signedIn;
  return counts;
}
