/**
 * The user's own addresses (add-multiple-google-accounts, redesign-contact-page):
 * the ONE owner of the rule. Every Google account Brief holds, and the own
 * address of every Apple Mail account Brief holds (read from the macOS Accounts
 * database, migration 050), connected or with its data kept, is the user. An
 * account whose data is being or has been deleted is no longer one: its address
 * becomes an ordinary party again.
 *
 * Every Slack workspace's signed-in user's profile email is the user too
 * (add-slack-source, D117), and so is every verified address of a Microsoft
 * account Brief holds through Outlook Mail (add-microsoft-outlook-mail).
 *
 * Google, Slack and Microsoft addresses also make their non-consumer domain a
 * work domain (a Workspace account, a company workspace, a Microsoft 365
 * tenant); an Apple Mail address
 * does not (an iCloud custom domain is personal), so classification takes the
 * two sets separately (ownWorkAddresses, ownAppleMailAddresses).
 *
 * Read by the backfill worker's drivers (context classification, which takes
 * the set through connector options, since connectors never import `db`) and
 * by the Contact projection (src/db/contacts/contactProjection.ts). Pure over `Db`, no
 * network, no model.
 */
import type { Db } from '../index';
import { stmt } from '../statements';

export function ownGoogleAddresses(db: Db): string[] {
  return (
    stmt(
      db,
      `SELECT DISTINCT a.account_key FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source IN ('gmail','google-calendar','google-contacts') AND c.phase<>'deleting'
      AND (c.enabled=1 OR EXISTS (SELECT 1 FROM source_records r WHERE r.account_id=a.id AND r.state='live'))
    ORDER BY a.account_key`,
    ).all() as Array<{ account_key: string }>
  ).map((row) => row.account_key);
}

/** Own addresses of Apple Mail accounts Brief holds, connected or with data kept (empty before migration 050). */
export function ownAppleMailAddresses(db: Db): string[] {
  if (!stmt(db, 'SELECT 1 FROM schema_migrations WHERE version=50').get()) return [];
  return (
    stmt(
      db,
      `SELECT DISTINCT m.own_address address FROM apple_mail_accounts m JOIN source_connections c ON c.account_id=m.account_id
    WHERE m.own_address IS NOT NULL AND c.phase<>'deleting'
      AND (c.enabled=1 OR EXISTS (SELECT 1 FROM source_records r WHERE r.account_id=m.account_id AND r.state='live'))
    ORDER BY m.own_address`,
    ).all() as Array<{ address: string }>
  ).map((row) => row.address);
}

/** The signed-in user's Slack profile email of every workspace Brief holds, connected or with data kept (empty before migration 055). */
export function ownSlackAddresses(db: Db): string[] {
  if (!stmt(db, 'SELECT 1 FROM schema_migrations WHERE version=55').get()) return [];
  return (
    stmt(
      db,
      `SELECT DISTINCT lower(p.email) address FROM slack_profiles p JOIN source_connections c ON c.account_id=p.account_id
    JOIN source_records r ON r.id=p.record_id
    WHERE p.is_self=1 AND p.email IS NOT NULL AND r.state='live' AND c.phase<>'deleting'
    ORDER BY address`,
    ).all() as Array<{ address: string }>
  ).map((row) => row.address);
}

/** Every verified address of a Microsoft account whose Outlook Mail Brief holds, connected or with data kept (empty before migration 072). */
export function ownMicrosoftAddresses(db: Db): string[] {
  if (!stmt(db, 'SELECT 1 FROM schema_migrations WHERE version=72').get()) return [];
  return (
    stmt(
      db,
      `SELECT DISTINCT lower(x.address) address FROM microsoft_account_addresses x
    JOIN source_accounts a ON a.account_key=x.account_key AND a.source='outlook-mail'
    JOIN source_connections c ON c.account_id=a.id
    WHERE c.phase<>'deleting' AND (c.enabled=1 OR EXISTS (SELECT 1 FROM source_records r WHERE r.account_id=a.id AND r.state='live'))
    ORDER BY address`,
    ).all() as Array<{ address: string }>
  ).map((row) => row.address);
}

/** The own addresses whose non-consumer domain is a work domain: Google's, Slack's and Microsoft's. */
export function ownWorkAddresses(db: Db): string[] {
  return [...new Set([...ownGoogleAddresses(db), ...ownSlackAddresses(db), ...ownMicrosoftAddresses(db)])].sort();
}

/** Every address that is the user: Google, Apple Mail, Slack and Microsoft, each once. Self parties and Contacts read this set. */
export function ownAddresses(db: Db): string[] {
  return [
    ...new Set([
      ...ownGoogleAddresses(db),
      ...ownAppleMailAddresses(db),
      ...ownSlackAddresses(db),
      ...ownMicrosoftAddresses(db),
    ]),
  ].sort();
}
