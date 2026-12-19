import type { BrowserFeature } from '../../../shared/web/browserFeatures';
/**
 * The Google sources in main (add-browser-session-sources tasks 4.5, 6.1 to 6.3, 17.2). A Google account connects
 * through the browser sign-in (D3), and its Gmail, Google Calendar, Google Contacts and Google Drive runs read the
 * account's page in the one Brief-owned Chrome (D1, D5). No OAuth consent, no token and no helper is used. The
 * account's browser state (`browser_accounts`) says whether it can run: only a `connected` account gets a run.
 */
import type { Db } from '../../../db/index.js';
import { browserAccountState } from '../../../db/browser/browserAccounts.js';
import type { BrowserAccountKey, BrowserAccountState } from '../../../shared/web/browserSession.js';
import { gmailMailboxKey } from '../../../source/accountKeys.js';
import type { BrowserSignInRequest, BrowserSignInResult } from '../../browser-session/signIn.js';
import type { GoogleSource } from '../../../db/google/googleAccounts.js';
import { safeSyncError } from '../../sourceSyncErrors.js';
import type { BrowserSessionSpec } from '../../workers/backfill-protocol.js';
import type { Page } from '../../../shared/node/browser-session/attach.js';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins.js';
import { systemClock } from '../../../shared/node/browser-session/clock.js';
import { createGmailBrowserWriter } from '../../../connectors/gmail/browser/writer.js';
import { createGmailBrowserClient } from '../../../connectors/gmail/browser/client.js';
import {
  createGmailBrowserStarWriter,
  type GmailStarResult,
  type GmailStarTarget,
} from '../../../connectors/gmail/browser/starWriter.js';
import { accountPacer } from '../../../shared/node/browser-session/pacing.js';
import {
  GmailWriteNotStartedError,
  type GmailDraftFields,
  type GmailDraftWriter,
} from '../../../connectors/gmail/draft-writer.js';

/** What the Google sources use of main's browser session. */
export interface GoogleBrowserPort {
  /** Connect or Reconnect a Google account in the visible window (D3). */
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
  /**
   * A call of the account in main stopped for a lost session or a changed web app (D7): the account's browser state
   * moves, as after a failed run. Opens nothing.
   */
  runFailed?(accountKey: string, error: unknown): void;
}

let registeredPort: GoogleBrowserPort | null = null;

/** Main registers its port once (src/main/runtime.ts); `buildGmailWriter` and `buildGmailStarWriter` use it. */
export function setGoogleBrowserPort(port: GoogleBrowserPort | null): void {
  registeredPort = port;
}

export function googleBrowserPort(): GoogleBrowserPort | null {
  return registeredPort;
}

/** How long the Sent folder may take to show a send before its outcome is unknown. */
export const GMAIL_SEND_CONFIRM_MS = 30_000;

/**
 * The Gmail compose writer of an account on the browser path (task 5.2). Each write runs in the account's page under
 * the account's page lease, so it waits while a visible sign-in holds every lease and never runs beside the import
 * (D1, D3). An account whose browser state is not `connected` gets `reconnect-needed` before any page is used.
 */
export function gmailBrowserDraftWriter(
  port: GoogleBrowserPort,
  accountKey: string,
  signal: AbortSignal,
): GmailDraftWriter {
  const key = gmailMailboxKey(accountKey);
  const run = async <T>(
    write: (writer: GmailDraftWriter) => Promise<T>,
    feature: BrowserFeature = 'gmail.draft',
  ): Promise<T> => {
    if (port.state(key) !== 'connected') throw new GmailWriteNotStartedError('reconnect-needed');
    try {
      return await port.withAccountPage(
        key,
        (page, origins) =>
          write(
            createGmailBrowserWriter(page, {
              origins,
              clock: systemClock,
              confirmTimeoutMs: GMAIL_SEND_CONFIRM_MS,
              account: key,
              sessionState: () => port.state(key) ?? 'sign-in-needed',
              signal,
            }),
          ),
        signal,
        feature,
      );
    } catch (error) {
      // No page for the account: its session is not usable, or Chrome is not available. Nothing changed at Gmail.
      if (
        error instanceof Error &&
        (error.name === 'AccountNotUsableError' || error.name === 'BrowserLeaseDeniedError')
      )
        throw new GmailWriteNotStartedError('reconnect-needed');
      if (error instanceof Error && error.name === 'ChromeUnavailableError')
        throw new GmailWriteNotStartedError('browser-unavailable');
      throw error;
    }
  };
  return {
    readSentMessage: (messageId) => run((w) => w.readSentMessage(messageId)),
    replyDraft: (messageId, fields: GmailDraftFields) => run((w) => w.replyDraft(messageId, fields)),
    forwardDraft: (messageId, fields: GmailDraftFields) => run((w) => w.forwardDraft(messageId, fields)),
    createDraft: (fields: GmailDraftFields) => run((w) => w.createDraft(fields)),
    updateDraft: (draftId, fields: GmailDraftFields) => run((w) => w.updateDraft(draftId, fields)),
    getDraft: (draftId) => run((w) => w.getDraft(draftId)),
    findDraftByMessageId: (messageId) => run((w) => w.findDraftByMessageId(messageId)),
    currentDraftId: (draftId, messageId) => run((w) => w.currentDraftId!(draftId, messageId)),
    sendDraft: (draftId, expected) => run((w) => w.sendDraft(draftId, expected), 'gmail.send'),
    deleteDraft: (draftId) => run((w) => w.deleteDraft(draftId)),
  };
}

/**
 * The attachment download of a forward or reply in compose on the browser path (D15, task 5.3): the bytes of the
 * original message's part, from its raw message in the account's page, under the account's page lease. A read only.
 */
export async function gmailBrowserDownload(
  port: GoogleBrowserPort,
  accountKey: string,
  messageId: string,
  attachmentId: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  const key = gmailMailboxKey(accountKey);
  if (port.state(key) !== 'connected') throw new Error('reconnect-needed');
  await port.withAccountPage(
    key,
    (page, origins) =>
      createGmailBrowserClient(page, {
        origins,
        pacer: accountPacer(port, 'google', key),
        signal,
        account: key,
      }).downloadSourceAttachment(messageId, attachmentId, destination, signal),
    signal,
    'gmail.files',
  );
}

/**
 * The star writer of an account on the browser path (task 5.4), built only for the user's Star, Unstar or Retry. The
 * write runs in the account's page under its page lease. An account that needs sign-in gets `consent` (Reconnect) and
 * no page is used.
 */
export function gmailBrowserStarWriter(
  port: GoogleBrowserPort,
  accountKey: string,
  signal: AbortSignal,
): { write(target: GmailStarTarget, starred: boolean, signal: AbortSignal): Promise<GmailStarResult> } {
  const key = gmailMailboxKey(accountKey);
  return {
    async write(target, starred, writeSignal) {
      if (port.state(key) !== 'connected') return { ok: false, failure: 'consent' };
      try {
        return await port.withAccountPage(
          key,
          (page, origins) =>
            createGmailBrowserStarWriter(page, { origins, clock: systemClock, account: key }).write(
              target,
              starred,
              writeSignal,
            ),
          signal,
          'gmail.star',
        );
      } catch (error) {
        if (error instanceof Error && error.name === 'AccountNotUsableError') return { ok: false, failure: 'consent' };
        return { ok: false, failure: 'network' };
      }
    },
  };
}

export const CHROME_NECESSARY = 'Google Chrome is necessary for Gmail. Install Google Chrome, then try again.';

/**
 * The Gmail compose writer of one Google account (task 5.2), built only for a user action. Throws `reconnect-needed`
 * while main has no browser session.
 */
export function buildGmailWriter(key: string, signal: AbortSignal): GmailDraftWriter {
  const port = googleBrowserPort();
  if (!port) throw new Error('reconnect-needed');
  return gmailBrowserDraftWriter(port, key, signal);
}

/**
 * The star writer of one Google account (task 5.4), built only for the user's Star, Unstar or Retry. Throws
 * `reconnect-needed` while main has no browser session.
 */
export function buildGmailStarWriter(key: string, signal: AbortSignal): ReturnType<typeof gmailBrowserStarWriter> {
  const port = googleBrowserPort();
  if (!port) throw new Error('reconnect-needed');
  return gmailBrowserStarWriter(port, key, signal);
}

/**
 * True when a run of `kind` stopped for a lost session or a changed web app (D7), or because the
 * account's session is no longer connected (another app of the account found the lost session first, and this run's
 * page lease was refused). The account's browser state then shows on the row with Reconnect; the row needs no text of
 * its own, and no error shows.
 */
export function browserRunStopped(
  kind: GoogleSource,
  err: unknown,
  stateOf: () => BrowserAccountState | null,
): boolean {
  const category = safeSyncError(err).category;
  const state = category === 'sign-in-needed' || category === 'needs-update' ? null : stateOf();
  if (category !== 'sign-in-needed' && category !== 'needs-update' && (state === null || state === 'connected'))
    return false;
  console.warn(`[${kind}] browser run stopped:`, category, state ?? 'no-session');
  return true;
}

/** The Google browser account of a Gmail account: the same lower-case address. */
export function googleBrowserAccount(accountKey: string): BrowserAccountKey {
  return { provider: 'google', accountKey: gmailMailboxKey(accountKey) };
}

export function gmailBrowserState(db: Db, accountKey: string): BrowserAccountState | null {
  return browserAccountState(db, googleBrowserAccount(accountKey));
}
