import type { BrowserFeature } from '../../../shared/web/browserFeatures';
/**
 * Outlook Mail through the browser session in main (add-browser-session-sources tasks 7.4 to 7.6, 17.3). Add Microsoft
 * account signs in through the visible browser window (D3), and the account's runs, compose writes and flags use the
 * account's Outlook web app page in the one Brief-owned Chrome (D1, D5, D6). No token and no consent is used. The
 * account's browser state (`browser_accounts`) says whether it can run: only a `connected` account gets a run.
 *
 * A Microsoft account is identified by the address and the tenant that the signed-in page shows
 * (`microsoftAccountKey`). Recorded fallback (owner decision): when the page shows no tenant, the address alone
 * identifies the account.
 */
import type { Db } from '../../../db/index.js';
import { browserAccountState } from '../../../db/browser/browserAccounts.js';
import { upsertMicrosoftAccount, type MicrosoftAccount } from '../../../db/microsoft/microsoftAccounts.js';
import type { BrowserAccountKey, BrowserAccountState } from '../../../shared/web/browserSession.js';
import type { Page } from '../../../shared/node/browser-session/attach.js';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins.js';
import { microsoftAccountType } from '../../../source/accountKeys.js';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn.js';
import type { SignedInIdentity } from '../../browser-session/identity.js';
import type { BrowserSessionSpec } from '../../workers/backfill-protocol.js';
import { systemClock } from '../../../shared/node/browser-session/clock.js';
import { accountPacer } from '../../../shared/node/browser-session/pacing.js';
import { createOutlookBrowserClient } from '../../../connectors/outlook-mail/browser/client.js';
import { createOutlookBrowserWriter } from '../../../connectors/outlook-mail/browser/writer.js';
import { createOutlookBrowserStarWriter } from '../../../connectors/outlook-mail/browser/starWriter.js';
import {
  OutlookWriteNotStartedError,
  type OutlookDraftWriter,
  type OutlookStarResult,
  type OutlookStarTarget,
} from '../../../connectors/outlook-mail/types.js';

/** What the Microsoft sources use of main's browser session. */
export interface MicrosoftBrowserPort {
  /** Connect or Reconnect a Microsoft account in the visible window (D3). */
  signIn(request: BrowserSignInRequest): Promise<BrowserSignInResult>;
  /** The browser part of a run spec for the account. Rejects with `ChromeUnavailableError` while Chrome is missing. */
  spec(accountKey: string): Promise<BrowserSessionSpec>;
  /** Runs `run` with the account's page while main holds the account's page lease (D1). */
  withAccountPage<T>(
    accountKey: string,
    run: (page: Page, origins: ProviderOriginSet) => Promise<T>,
    signal: AbortSignal,
    feature: BrowserFeature,
  ): Promise<T>;
  /** The account's browser state, or null for an account with no browser session. */
  state(accountKey: string): BrowserAccountState | null;
  /** A call of the account in main stopped for a lost session or a changed web app (D7). Opens nothing. */
  runFailed?(accountKey: string, error: unknown): void;
}

let registeredPort: MicrosoftBrowserPort | null = null;

/** Main registers its port once (src/main/runtime.ts); the Outlook writers in `emailComposeBindings.ts` use it. */
export function setMicrosoftBrowserPort(port: MicrosoftBrowserPort | null): void {
  registeredPort = port;
}

export function microsoftBrowserPort(): MicrosoftBrowserPort | null {
  return registeredPort;
}

/** The browser account of a Microsoft account key. */
export function microsoftBrowserAccount(accountKey: string): BrowserAccountKey {
  return { provider: 'microsoft', accountKey };
}

export function outlookBrowserState(db: Db, accountKey: string): BrowserAccountState | null {
  return browserAccountState(db, microsoftBrowserAccount(accountKey));
}

/** The address of a Microsoft account key: `<tenant>:<address>`, or the address alone (the recorded fallback). */
export const microsoftKeyAddress = (accountKey: string): string => accountKey.slice(accountKey.indexOf(':') + 1);

const CONSUMER_DOMAINS = new Set(['outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'passport.com']);

/**
 * The Microsoft account row of a browser sign-in. Its home account field stays empty until the second migration of D9
 * removes it. Without a tenant (the recorded fallback), the address's domain says whether the account is personal.
 */
export function holdBrowserMicrosoftAccount(db: Db, identity: SignedInIdentity, now: number): MicrosoftAccount {
  const address = microsoftKeyAddress(identity.accountKey);
  const domain = address.slice(address.lastIndexOf('@') + 1);
  const type = identity.tenant
    ? microsoftAccountType(identity.tenant)
    : CONSUMER_DOMAINS.has(domain)
      ? 'personal'
      : 'work';
  const account: MicrosoftAccount = {
    key: identity.accountKey,
    address,
    tenantId: identity.tenant ?? '',
    type,
    tenantDomain: type === 'work' ? domain : null,
  };
  upsertMicrosoftAccount(db, account, [], now);
  return account;
}

/** Connect while the Microsoft sign-in slot is held: no sign-in starts, so no progress reports it. */
export const OUTLOOK_SIGN_IN_BUSY = 'A sign-in is already in progress. Finish or close it first.';

/** How long Sent Items may take to show a send before its outcome is unknown. */
export const OUTLOOK_SEND_CONFIRM_MS = 30_000;

/** A failure to get the account's page: nothing changed at Outlook. */
function pageUnavailable(error: unknown): OutlookWriteNotStartedError | null {
  if (error instanceof Error && (error.name === 'AccountNotUsableError' || error.name === 'BrowserLeaseDeniedError'))
    return new OutlookWriteNotStartedError('reconnect-needed');
  if (error instanceof Error && error.name === 'ChromeUnavailableError')
    return new OutlookWriteNotStartedError('browser-unavailable');
  return null;
}

/**
 * The Outlook compose writer of an account on the browser path (task 7.5). Each write runs in the account's page under
 * the account's page lease, so it waits while a visible sign-in holds every lease and never runs beside the import
 * (D1, D3). An account whose browser state is not `connected` gets `reconnect-needed` before any page is used.
 */
export function outlookBrowserDraftWriter(
  port: MicrosoftBrowserPort,
  accountKey: string,
  address: string,
  signal: AbortSignal,
): OutlookDraftWriter {
  const run = async <T>(
    write: (writer: OutlookDraftWriter) => Promise<T>,
    feature: BrowserFeature = 'outlook-mail.draft',
  ): Promise<T> => {
    if (port.state(accountKey) !== 'connected') throw new OutlookWriteNotStartedError('reconnect-needed');
    try {
      return await port.withAccountPage(
        accountKey,
        (page, origins) =>
          write(
            createOutlookBrowserWriter(page, {
              origins,
              clock: systemClock,
              confirmTimeoutMs: OUTLOOK_SEND_CONFIRM_MS,
              account: address,
              sessionState: () => port.state(accountKey) ?? 'sign-in-needed',
              signal,
            }),
          ),
        signal,
        feature,
      );
    } catch (error) {
      throw pageUnavailable(error) ?? error;
    }
  };
  return {
    verifyAccount: () => run((w) => w.verifyAccount()),
    message: (id) => run((w) => w.message(id)),
    attachments: (id) => run((w) => w.attachments(id)),
    create: (fields, parent) => run((w) => w.create(fields, parent)),
    update: (id, fields) => run((w) => w.update(id, fields)),
    addFile: (id, file) => run((w) => w.addFile(id, file)),
    removeAttachment: (id, attachmentId) => run((w) => w.removeAttachment(id, attachmentId)),
    discard: (id) => run((w) => w.discard(id)),
    send: (id, expected) => run((w) => w.send(id, expected), 'outlook-mail.send'),
  };
}

/**
 * The attachment download of a forward or reply in compose on the browser path (D15, task 7.5): the original's bytes
 * from the account's page, under the account's page lease. A read only.
 */
export async function outlookBrowserDownload(
  port: MicrosoftBrowserPort,
  accountKey: string,
  address: string,
  messageId: string,
  attachmentId: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  if (port.state(accountKey) !== 'connected') throw new Error('reconnect-needed');
  await port.withAccountPage(
    accountKey,
    (page, origins) =>
      createOutlookBrowserClient(page, {
        origins,
        pacer: accountPacer(port, 'microsoft', accountKey),
        signal,
        account: address,
      }).downloadAttachment(messageId, attachmentId, 'file', destination, signal),
    signal,
    'outlook-mail.files',
  );
}

/**
 * The star writer of an account on the browser path (task 7.6), built only for the user's Star, Unstar or Retry. The
 * write runs in the account's page under its page lease. An account that needs sign-in gets `consent` (Reconnect) and
 * no page is used.
 */
export function outlookBrowserStarWriter(
  port: MicrosoftBrowserPort,
  accountKey: string,
  address: string,
  signal: AbortSignal,
): { write(target: OutlookStarTarget, starred: boolean, signal: AbortSignal): Promise<OutlookStarResult> } {
  return {
    async write(target, starred, writeSignal) {
      if (port.state(accountKey) !== 'connected') return { ok: false, failure: 'consent' };
      try {
        return await port.withAccountPage(
          accountKey,
          (page, origins) =>
            createOutlookBrowserStarWriter(page, { origins, clock: systemClock, account: address }).write(
              target,
              starred,
              writeSignal,
            ),
          signal,
          'outlook-mail.star',
        );
      } catch (error) {
        if (error instanceof Error && error.name === 'AccountNotUsableError') return { ok: false, failure: 'consent' };
        return { ok: false, failure: 'network' };
      }
    },
  };
}
