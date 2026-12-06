import type { Db } from '../../db/index';
import { writeWithoutHolding } from '../../db/writeRetry';
import { microsoftAccount } from '../../db/microsoft/microsoftAccounts';
import { mailWriteConsent, setMailWriteConsent } from '../../db/email-compose/consent';
import type { MailWriteConsentState } from '../../shared/web/microsoft';
import type { EnableSendingResult } from '../../shared/web/gmailCompose';
import {
  MicrosoftConnection,
  MicrosoftSignInCancelledError,
  MicrosoftSignInInProgressError,
} from './microsoftConnection';
import { MicrosoftAuthError } from './authPort';
import { consentStateOf, isKnownRefusal } from './consentState';
import { mailWriteApprovalLink } from './approvalLink';

export function createMailWriteConsent(deps: {
  db(): Db;
  connection(): MicrosoftConnection;
  clientId(): string;
  now(): number;
  canWrite?(accountKey: string): boolean;
  changed?(): void;
  accountGeneration?(accountKey: string): number | null;
}) {
  const held = (key: string) => microsoftAccount(deps.db(), key);
  const current = (key: string) => !!held(key) && deps.connection().exists(key) && (deps.canWrite?.(key) ?? true);
  function mailWriteStatus(key: string): MailWriteConsentState {
    if (!held(key)) return 'not-enabled';
    const state = mailWriteConsent(deps.db(), key);
    return state !== 'not-enabled' && !deps.connection().exists(key) ? 'reconnect-needed' : state;
  }
  async function record(key: string, state: MailWriteConsentState, stillCurrent: () => boolean): Promise<void> {
    const db = deps.db();
    await writeWithoutHolding(db, () => {
      if (stillCurrent()) setMailWriteConsent(db, key, state, deps.now());
    });
    deps.changed?.();
  }
  async function ensureMailWrite(
    key: string,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<EnableSendingResult> {
    const account = held(key);
    if (!account || !current(key) || signal.aborted) return { allowed: false };
    const generation = deps.accountGeneration?.(key);
    if (generation === null) return { allowed: false };
    const stillCurrent = () => current(key) && !signal.aborted && deps.accountGeneration?.(key) === generation;
    try {
      await deps.connection().ensureMailWrite(
        account,
        signal,
        (candidate) => candidate === key && stillCurrent(),
        () => {
          if (!stillCurrent()) throw new MicrosoftSignInCancelledError();
        },
      );
      if (!stillCurrent()) return { allowed: false };
      await record(key, 'granted', stillCurrent);
      return { allowed: stillCurrent() && mailWriteStatus(key) === 'granted' };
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
      await record(key, missingConsent ? 'permission-missing' : consentStateOf(error), stillCurrent);
      return { allowed: false };
    }
  }
  return {
    ensureMailWrite,
    mailWriteStatus,
    mailWriteApprovalLink(key: string): string {
      const account = held(key);
      if (!account) throw new Error('email-compose-account-changed');
      return mailWriteApprovalLink(account.tenantId, deps.clientId());
    },
  };
}
