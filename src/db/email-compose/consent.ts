import type { Db } from '../index';
import type { MailWriteConsentState } from '../../shared/web/microsoft';

export function mailWriteConsent(db: Db, accountKey: string): MailWriteConsentState {
  const row = db.prepare('SELECT state FROM microsoft_mail_write_consent WHERE account_key=?').get(accountKey) as
    { state: MailWriteConsentState } | undefined;
  return row?.state ?? 'not-enabled';
}
export function setMailWriteConsent(db: Db, accountKey: string, state: MailWriteConsentState, now: number): void {
  db.prepare(
    `INSERT INTO microsoft_mail_write_consent(account_key,state,updated_at) VALUES(?,?,?)
    ON CONFLICT(account_key) DO UPDATE SET state=excluded.state,updated_at=excluded.updated_at`,
  ).run(accountKey, state, now);
}
