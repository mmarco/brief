import type { BrowserFeature } from '../../../shared/web/browserFeatures';
/**
 * The iCloud Mail compose writer in main (add-browser-session-sources task 10.4). Each write runs in the Apple
 * Account's page under the account's page lease, so it waits while a visible sign-in holds every lease and never runs
 * beside the import (D1, D3). An account whose browser state is not `connected` gets `sign-in-needed` before any page
 * is used.
 */
import type { Page } from '../../../shared/node/browser-session/attach.js';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins.js';
import type { BrowserAccountState } from '../../../shared/web/browserSession.js';
import { systemClock } from '../../../shared/node/browser-session/clock.js';
import { BrowserSignInNeededError } from '../../../shared/node/browser-session/errors.js';
import { createIcloudMailBrowserWriter } from '../../../connectors/apple-mail/browser/writer.js';
import type { IcloudComposeWriter } from '../../emailCompose/icloudMail.js';

/** What the iCloud Mail compose writer uses of main's browser session. */
export interface AppleComposePort {
  /** Runs `run` with the account's page while main holds the account's page lease (D1). */
  withAccountPage<T>(
    accountKey: string,
    run: (page: Page, origins: ProviderOriginSet) => Promise<T>,
    signal: AbortSignal,
    feature: BrowserFeature,
  ): Promise<T>;
  /** The account's browser state, or null for an account with no browser session. */
  state(accountKey: string): BrowserAccountState | null;
}

let registered: AppleComposePort | null = null;

/** Main registers its port once (src/main/runtime.ts); `emailComposeBindings.ts` uses it. */
export function setAppleComposePort(port: AppleComposePort | null): void {
  registered = port;
}

export function appleComposePort(): AppleComposePort | null {
  return registered;
}

/** How long Sent Messages may take to show a send before its outcome is unknown. */
export const ICLOUD_SEND_CONFIRM_MS = 60_000;

/** A failure to get the account's page: nothing changed at iCloud Mail. */
function pageUnavailable(error: unknown): Error | null {
  const name = (error as Error | undefined)?.name;
  if (name === 'AccountNotUsableError' || name === 'BrowserLeaseDeniedError' || name === 'ChromeUnavailableError')
    return error as Error;
  return null;
}

export function icloudBrowserComposeWriter(
  port: AppleComposePort,
  accountKey: string,
  signal: AbortSignal,
): IcloudComposeWriter {
  const run = async <T>(
    write: (writer: IcloudComposeWriter) => Promise<T>,
    feature: BrowserFeature = 'apple-mail.draft',
  ): Promise<T> => {
    if (port.state(accountKey) !== 'connected') throw new BrowserSignInNeededError();
    try {
      return await port.withAccountPage(
        accountKey,
        (page, origins) =>
          write(
            createIcloudMailBrowserWriter(page, {
              origins,
              account: accountKey,
              clock: systemClock,
              signal,
              confirmTimeoutMs: ICLOUD_SEND_CONFIRM_MS,
              sessionState: () => port.state(accountKey) ?? 'sign-in-needed',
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
    from: () => run((w) => w.from()),
    uploadFile: (file) => run((w) => w.uploadFile(file)),
    saveDraft: (fields, opts) => run((w) => w.saveDraft(fields, opts)),
    raw: (uid) => run((w) => w.raw(uid)),
    discard: (uid) => run((w) => w.discard(uid)),
    send: (uid, expected) => run((w) => w.send(uid, expected), 'apple-mail.send'),
    sentUid: (messageId, since) => run((w) => w.sentUid(messageId, since)),
  };
}
