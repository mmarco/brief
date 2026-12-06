/**
 * Outlook star sync's consent per Microsoft account (complete-uat-ws03-chat-threads-stars D7; migration 084): what
 * Allow star sync last heard from Microsoft for Mail.ReadWrite. No row is `not-enabled`. A compose grant
 * (microsoft_mail_write_consent) allows star sync too; main combines the two (src/main/microsoft/starWriteConsent.ts).
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import type { StarWriteConsentState } from '../../shared/web/microsoft';

export function starWriteConsent(db: Db, accountKey: string): StarWriteConsentState {
  const row = stmt(db, 'SELECT state FROM microsoft_star_write_consent WHERE account_key=?').get(accountKey) as
    { state: Exclude<StarWriteConsentState, 'not-enabled'> } | undefined;
  return row?.state ?? 'not-enabled';
}

export function setStarWriteConsent(
  db: Db,
  accountKey: string,
  state: Exclude<StarWriteConsentState, 'not-enabled'>,
  now: number,
): void {
  stmt(
    db,
    `INSERT INTO microsoft_star_write_consent(account_key,state,updated_at) VALUES(?,?,?)
    ON CONFLICT(account_key) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at`,
  ).run(accountKey, state, now);
}
