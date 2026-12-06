/**
 * Each Apple Mail account's own address, from the macOS Accounts database
 * (redesign-contact-page; `source-storage`: "Apple Mail knows each account's
 * own address"). Mail keys an account by a UUID only (`imap://<UUID>/INBOX`);
 * the Accounts database row with that identifier describes it:
 *
 *   ZACCOUNT (Mail account, ZIDENTIFIER = the UUID)
 *     ├─ ZACCOUNTPROPERTY IdentityEmailAddress      ← the address, if it has one
 *     └─ ZACCOUNTPROPERTY SendingAccountIdentifier  ← its outgoing (SMTP) account
 *          ZACCOUNT (SMTP) ─ ZACCOUNTPROPERTY IdentityEmailAddress
 *   else ZACCOUNT.ZUSERNAME, when it is an email address.
 *
 * Property values are NSKeyedArchiver binary plists.
 *
 * IRON RULES: the database is opened `readonly: true, fileMustExist: true` and
 * never written. It also holds credential and authorization records: only the
 * ZACCOUNT columns below and exactly the two properties in PROPERTY_KEYS are
 * ever selected. Any failure (missing file, no permission, a changed schema, a
 * value that is not an address) yields no address, never an error.
 */
import Database from 'better-sqlite3';
import { dirname, join } from 'node:path';
import { keyedArchiveStrings } from '../../shared/node/binaryPlist';

/** The only properties Brief reads. Never widen this to credential or token keys. */
export const PROPERTY_KEYS = ['IdentityEmailAddress', 'SendingAccountIdentifier'] as const;
/** The longest address kept (RFC 5321's path limit, with room for a display form). */
const MAX_ADDRESS = 320;
/** An archived address or identifier is a few hundred bytes; anything past this is not one. */
const MAX_VALUE_BYTES = 64 * 1024;
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

/**
 * The Accounts database beside a Mail store: `~/Library/Mail/V10/MailData/Envelope Index`
 * → `~/Library/Accounts/Accounts4.sqlite`. A dev override or fixture index
 * resolves the same way, so it never reaches the real database by accident.
 */
export function mailAccountsDbPath(envelopeIndexPath: string): string {
  return join(dirname(dirname(dirname(dirname(envelopeIndexPath)))), 'Accounts', 'Accounts4.sqlite');
}

interface AccountRow {
  pk: number;
  identifier: string | null;
  username: string | null;
}
interface PropertyRow {
  owner: number;
  key: string;
  value: Buffer | null;
}

function firstAddress(values: readonly string[]): string | null {
  for (const value of values) {
    const address = value.trim().toLowerCase();
    if (address.length <= MAX_ADDRESS && EMAIL.test(address)) return address;
  }
  return null;
}
function archived(value: Buffer | null): string[] {
  if (!value) return [];
  try {
    return keyedArchiveStrings(value);
  } catch {
    return [];
  }
}

/**
 * The own address of each authority (a Mail account UUID) the database
 * describes; authorities it does not describe are absent from the result.
 */
export function readMailAccountAddresses(path: string, authorities: readonly string[]): Map<string, string> {
  const found = new Map<string, string>();
  const wanted = [...new Set(authorities)].filter((a) => a.length > 0 && a.length <= 256);
  if (!wanted.length) return found;
  let db: Database.Database | undefined;
  try {
    db = new Database(path, { readonly: true, fileMustExist: true });
    const inList = (n: number) => Array.from({ length: n }, () => '?').join(',');
    // SQLite hands over only bounded values and rows: an oversized or
    // repeated value never reaches memory, so the plist reader's own limits
    // are not the first line.
    const accountsBy = (identifiers: readonly string[]) =>
      db!
        .prepare(
          `SELECT Z_PK pk, ZIDENTIFIER identifier, CASE WHEN length(ZUSERNAME) <= ${MAX_ADDRESS} THEN ZUSERNAME END username FROM ZACCOUNT
        WHERE ZIDENTIFIER IN (${inList(identifiers.length)}) LIMIT ${identifiers.length * 4}`,
        )
        .all(...identifiers) as AccountRow[];
    const propertiesOf = (owners: readonly number[]) =>
      owners.length
        ? (db!
            .prepare(
              `SELECT ZOWNER owner, ZKEY key, ZVALUE value FROM ZACCOUNTPROPERTY WHERE ZOWNER IN (${inList(owners.length)}) AND ZKEY IN (${inList(PROPERTY_KEYS.length)})
        AND length(ZVALUE) <= ${MAX_VALUE_BYTES} LIMIT ${owners.length * PROPERTY_KEYS.length * 4}`,
            )
            .all(...owners, ...PROPERTY_KEYS) as PropertyRow[])
        : [];

    const mail = accountsBy(wanted);
    const props = propertiesOf(mail.map((a) => a.pk));
    const property = (owner: number, key: string) =>
      props.filter((p) => p.owner === owner && p.key === key).flatMap((p) => archived(p.value));
    const sending = new Map<number, string>();
    for (const account of mail) {
      const id = property(account.pk, 'SendingAccountIdentifier')[0];
      if (id && id.length <= 256) sending.set(account.pk, id);
    }
    const smtp = sending.size ? accountsBy([...new Set(sending.values())]) : [];
    const smtpProps = propertiesOf(smtp.map((a) => a.pk));
    const smtpAddress = (identifier: string | undefined): string | null => {
      const row = smtp.find((a) => a.identifier === identifier);
      return row
        ? firstAddress(
            smtpProps
              .filter((p) => p.owner === row.pk && p.key === 'IdentityEmailAddress')
              .flatMap((p) => archived(p.value)),
          )
        : null;
    };
    for (const account of mail) {
      if (!account.identifier) continue;
      const address =
        firstAddress(property(account.pk, 'IdentityEmailAddress')) ??
        smtpAddress(sending.get(account.pk)) ??
        firstAddress(account.username ? [account.username] : []);
      if (address) found.set(account.identifier, address);
    }
  } catch {
    // Missing, unreadable (no Full Disk Access), locked or a changed schema: no addresses.
    return new Map();
  } finally {
    db?.close();
  }
  return found;
}
