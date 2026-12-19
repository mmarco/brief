import { aborted } from 'node:util';
import type { VerificationIdentity, VerificationOutcome } from './connectionVerification';
import type { BrowserSession } from './index';
import { identityUrl, readSignedInIdentity } from './identity';
import { readSignedInIdentities } from './signedInIdentities';
import { createOwaAppSession } from '../../connectors/outlook-mail/browser/app';
import { assertOutlookReadCall } from '../../connectors/outlook-mail/browser/client';
import { createSlackAppSession } from '../../connectors/slack/browser/app';
import { assertSlackReadCall } from '../../connectors/slack/browser/workspaceSource';
import { parseSlackAccountKey } from '../../db/slack/slackAccounts';
import { accountPacer } from '../../shared/node/browser-session/pacing';
import { BrowserSignInNeededError } from '../../shared/node/browser-session/errors';
import type { Page } from 'playwright-core';
import { BackgroundLeaseBusyError } from './leases';

type FirstRead =
  { kind: 'signed-in'; identity: { accountKey: string } } | { kind: 'signed-out' } | { kind: 'needs-update' };

export function classifyVerificationRead(
  accountKey: string,
  first: FirstRead,
  identities: readonly { accountKey: string }[],
): VerificationOutcome {
  if (identities.some((identity) => identity.accountKey === accountKey)) return 'verified';
  if (identities.length > 0) return 'unavailable';
  return first.kind === 'signed-out' ? 'sign-in-needed' : 'unavailable';
}

/** Read provider identity on a leased page. A sibling or slow page is inconclusive. */
export async function verifyBrowserIdentity(
  session: () => Promise<Pick<BrowserSession, 'withAccountPage' | 'origins'>>,
  identity: VerificationIdentity,
  signal: AbortSignal,
): Promise<VerificationOutcome> {
  const yielded = new AbortController();
  const deadline = AbortSignal.any([signal, yielded.signal, AbortSignal.timeout(45_000)]);
  const open = await Promise.race([session(), aborted(deadline, identity).then(() => null)]);
  if (!open || deadline.aborted) return 'unavailable';
  const { provider, accountKey } = identity;
  const pacer = accountPacer(open, provider, accountKey);
  const origins = open.origins(provider);
  async function read(page: Page): Promise<VerificationOutcome> {
    if (provider === 'microsoft') {
      const address = accountKey.slice(accountKey.indexOf(':') + 1);
      await createOwaAppSession(page, {
        origins,
        pacer,
        signal: deadline,
        account: address,
        assertCall: assertOutlookReadCall,
        observeTimeoutMs: 10_000,
        maxAttempts: 1,
      }).open();
    } else if (provider === 'slack') {
      const parsed = parseSlackAccountKey(accountKey);
      if (!parsed) return 'unavailable';
      await createSlackAppSession(page, {
        origins,
        pacer,
        signal: deadline,
        team: parsed.teamId,
        user: parsed.userId,
        assertCall: assertSlackReadCall,
        maxAttempts: 1,
        observeTimeoutMs: 10_000,
        callTimeoutMs: 10_000,
      }).verifyIdentity();
      return 'verified';
    } else {
      // A failed navigation must not turn a recycled sign-out page into current evidence.
      const url = new URL(identityUrl(provider, origins));
      if (provider === 'google') {
        url.pathname = '/mail/u/';
        url.searchParams.set('authuser', accountKey);
      }
      await page.goto(url.href, { waitUntil: 'domcontentloaded' });
    }
    const first = await readSignedInIdentity(page, provider, origins, { navigate: false, timeoutMs: 10_000 });
    if (first.kind === 'signed-in' && first.identity.accountKey === accountKey) return 'verified';
    const identities = first.kind === 'signed-in' ? [first.identity] : [];
    deadline.throwIfAborted();
    if (provider === 'google')
      identities.push(...(await readSignedInIdentities(page, provider, origins, { timeoutMs: 5_000 })));
    return classifyVerificationRead(accountKey, first, identities);
  }

  return open
    .withAccountPage<VerificationOutcome>(
      { provider, accountKey },
      async (page) => {
        deadline.throwIfAborted();
        let closing: Promise<void> | undefined;
        // Closing the exclusively leased page interrupts navigation and in-page reads.
        // The lease owner opens a fresh page when this account next needs one.
        const cancel = () => {
          closing = page.close().catch(() => undefined);
        };
        deadline.addEventListener('abort', cancel, { once: true });
        try {
          const outcome = await read(page);
          return yielded.signal.aborted ? 'busy' : deadline.aborted ? 'unavailable' : outcome;
        } finally {
          deadline.removeEventListener('abort', cancel);
          await closing;
        }
      },
      deadline,
      { purpose: 'check', background: true, onYield: () => yielded.abort() },
    )
    .catch((error: unknown): VerificationOutcome => {
      if (yielded.signal.aborted || error instanceof BackgroundLeaseBusyError) return 'busy';
      return !deadline.aborted && error instanceof BrowserSignInNeededError ? 'sign-in-needed' : 'unavailable';
    });
}
