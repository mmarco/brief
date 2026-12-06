/**
 * Outlook's Allow star sync (complete-uat-ws03-chat-threads-stars D7): the incremental Mail.ReadWrite consent for a held
 * Microsoft account, asked only when the user allows star sync (from a Not synced star or Settings), with the account
 * as the sign-in hint, fenced like compose's (mailWriteConsent.ts) on the account's generation and credential. Its
 * answer is recorded per account (src/db/microsoft/microsoftStarConsent.ts, migration 084); reading and compose
 * consents are never changed by it. A compose grant (Mail.ReadWrite with Mail.Send) also allows star sync.
 */
import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { microsoftAccount } from '../../db/microsoft/microsoftAccounts';
import { mailWriteConsent } from '../../db/email-compose/consent';
import { setStarWriteConsent, starWriteConsent } from '../../db/microsoft/microsoftStarConsent';
import type { StarWriteConsentState } from '../../shared/web/microsoft';
import type { StarSyncConsentResult } from '../../shared/web/messageStars';
import {
  MicrosoftConnection,
  MicrosoftSignInCancelledError,
  MicrosoftSignInInProgressError,
} from './microsoftConnection';
import { MicrosoftAuthError } from './authPort';
import { consentStateOf, isKnownRefusal } from './consentState';

export function createStarWriteConsent(deps: {
  db(): Db;
  connection(): MicrosoftConnection;
  now(): number;
  changed?(): void;
  /** The account's Outlook generation while it may be asked (enabled and idle), else null. */
  accountGeneration?(accountKey: string): number | null;
}) {
  const held = (key: string) => microsoftAccount(deps.db(), key);
  const current = (key: string) => !!held(key) && deps.connection().exists(key);
  /** Whether the account allows star sync now: its credential is held and star sync or compose was granted. */
  function starSyncGranted(key: string): boolean {
    if (!current(key)) return false;
    const db = deps.db();
    return starWriteConsent(db, key) === 'granted' || mailWriteConsent(db, key) === 'granted';
  }
  async function record(
    key: string,
    state: Exclude<StarWriteConsentState, 'not-enabled'>,
    stillCurrent: () => boolean,
  ): Promise<void> {
    const db = deps.db();
    await writeWithoutHolding(db, () => {
      if (stillCurrent()) setStarWriteConsent(db, key, state, deps.now());
    });
    deps.changed?.();
  }
  /** Allow star sync: one interactive consent for Mail.ReadWrite; a refusal is recorded, a cancel is not. */
  async function ensureStarWrite(
    key: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<StarSyncConsentResult> {
    const account = held(key);
    if (!account || !current(key) || signal.aborted) return { allowed: false };
    const generation = deps.accountGeneration ? deps.accountGeneration(key) : undefined;
    if (generation === null) return { allowed: false };
    const stillCurrent = () =>
      current(key) && !signal.aborted && (generation === undefined || deps.accountGeneration?.(key) === generation);
    try {
      await deps.connection().ensureStarWrite(
        account,
        signal,
        (candidate) => candidate === key && stillCurrent(),
        () => {
          if (!stillCurrent()) throw new MicrosoftSignInCancelledError();
        },
      );
      if (!stillCurrent()) return { allowed: false };
      await record(key, 'granted', stillCurrent);
      return { allowed: stillCurrent() && starSyncGranted(key) };
    } catch (error) {
      if (error instanceof MicrosoftSignInInProgressError) return { allowed: false, busy: true };
      if (
        error instanceof MicrosoftSignInCancelledError ||
        signal.aborted ||
        (error instanceof MicrosoftAuthError && ['user_cancelled', 'timed_out'].includes(error.error))
      )
        return { allowed: false };
      const missingConsent = error instanceof MicrosoftAuthError && error.code === 'AADSTS65001';
      if (!isKnownRefusal(error) && !missingConsent) throw error;
      const state = missingConsent ? 'permission-missing' : consentStateOf(error);
      const recorded = state === 'admin-approval-needed' ? state : 'permission-missing';
      await record(key, recorded, stillCurrent);
      return recorded === 'admin-approval-needed' ? { allowed: false, needsAdminApproval: true } : { allowed: false };
    }
  }
  return { starSyncGranted, ensureStarWrite };
}
